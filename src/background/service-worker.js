// 백그라운드 서비스 워커 — 녹화 세션의 오케스트레이터.
//  · 팝업/콘텐츠 스크립트의 명령을 받아 처리
//  · tabCapture로 스트림 ID 발급
//  · 오프스크린 문서(실제 녹화) 생성/종료
//  · 녹화 상태를 chrome.storage.session에 보관(서비스 워커가 잠들어도 유지)
//  · 배지 / 알림 / 상태 브로드캐스트

import { MSG, TARGET } from '../lib/messaging.js';

const OFFSCREEN_PATH = 'src/offscreen/offscreen.html';

// 녹화 제어(START/STOP/PAUSE/RESUME/자동종료)를 직렬화하는 뮤텍스.
// 팝업 클릭과 단축키가 동시에 들어와도 세션이 꼬이지 않도록 한 번에 하나씩 실행한다.
let controlChain = Promise.resolve();
function withLock(fn) {
  const result = controlChain.then(fn, fn);
  controlChain = result.then(
    () => {},
    () => {},
  );
  return result;
}

// ───────────────────────── 상태 (session storage) ─────────────────────────
async function getSession() {
  const { session } = await chrome.storage.session.get('session');
  return session || null;
}
async function setSession(session) {
  await chrome.storage.session.set({ session });
  broadcast(session);
}
async function clearSession() {
  const prev = await getSession(); // 종료 알림을 보낼 탭 id 확보 후 제거
  await chrome.storage.session.remove('session');
  broadcast(null, prev?.tabId);
}

// session 이 null 이어도 tabIdHint 로 해당 탭 콘텐츠 스크립트에 종료를 알린다(인디케이터 정리).
function broadcast(session, tabIdHint) {
  chrome.runtime
    .sendMessage({ target: TARGET.UI, type: MSG.STATE_CHANGED, data: session })
    .catch(() => {});
  const tabId = session?.tabId ?? tabIdHint;
  if (tabId != null) {
    chrome.tabs.sendMessage(tabId, { type: MSG.STATE_CHANGED, data: session }).catch(() => {});
  }
}

// ───────────────────────── 오프스크린 문서 수명주기 ─────────────────────────
async function hasOffscreen() {
  if (chrome.offscreen?.hasDocument) return chrome.offscreen.hasDocument();
  const ctxs = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return ctxs.length > 0;
}
let creatingOffscreen = null;
async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_PATH,
        reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK'], // 캡처 + 탭 소리 패스스루 재생
        justification: 'Records the audio/video of the tab the user chose to record.',
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
}
async function closeOffscreen() {
  if (await hasOffscreen()) {
    try {
      await chrome.offscreen.closeDocument();
    } catch {
      /* 이미 닫힘 */
    }
  }
}

// ───────────────────────── 메시지 라우팅 ─────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== TARGET.SW) return;
  handleSW(msg)
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
  return true; // 비동기 응답
});

async function handleSW(msg) {
  switch (msg.type) {
    case MSG.GET_STATE:
      return { ok: true, state: await getSession() };
    case MSG.START:
      return withLock(() => startRecording(msg.data));
    case MSG.STOP:
      return withLock(() => stopRecording());
    case MSG.PAUSE:
      return withLock(() => pauseResume(true));
    case MSG.RESUME:
      return withLock(() => pauseResume(false));
    case MSG.DISCARD:
      return withLock(() => discardRecording());
    case MSG.AUTO_STOPPED:
      await withLock(async () => {
        // 자동 종료 통지가 락을 기다리는 사이 사용자가 폐기했다면 "저장됨" 알림을 띄우지 않는다.
        if (!(await getSession())) return;
        await onFinished(msg.data?.meta, true);
      });
      return { ok: true };
    case MSG.RECORDING_ERROR:
      handleError(msg.data);
      return { ok: true };
    default:
      return { ok: false, error: 'unknown message' };
  }
}

// ───────────────────────── 녹화 제어 ─────────────────────────
async function startRecording({ tabId, title, mode, includeMic, quality }) {
  if (await getSession()) return { ok: false, error: 'Already recording.' };
  if (tabId == null) return { ok: false, error: "Couldn't find a tab to record." };

  // 마이크는 오프스크린에서 권한 프롬프트를 띄울 수 없으므로, 최초 1회 권한 페이지에서 허용받는다.
  if (includeMic) {
    const { micGranted } = await chrome.storage.local.get('micGranted');
    if (!micGranted) {
      chrome.tabs.create({ url: chrome.runtime.getURL('src/permission/permission.html') });
      return { ok: false, error: 'mic-permission' };
    }
  }

  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  } catch {
    return { ok: false, error: "Couldn't capture this tab. Open the extension on the tab you want to record and try again." };
  }

  const recordingId = 'rec_' + crypto.randomUUID();
  await ensureOffscreen();

  const res = await chrome.runtime.sendMessage({
    target: TARGET.OFFSCREEN,
    type: MSG.OFFSCREEN_START,
    data: { streamId, recordingId, title, mode, includeMic, quality },
  });
  if (!res?.ok) {
    await closeOffscreen();
    return { ok: false, error: res?.error || "Couldn't start recording." };
  }

  const session = {
    recordingId,
    tabId,
    title,
    mode,
    includeMic,
    quality,
    kind: mode === 'video' ? 'video' : 'audio',
    startedAt: Date.now(),
    paused: false,
    pausedAt: null,
    pausedAccum: 0,
  };
  await setSession(session);
  await setBadge(true);
  // 녹화 중 표시(인디케이터)를 대상 탭에 주입. activeTab 권한은 사용자가 확장을
  // 실행한 순간 그 탭에 부여되므로 어떤 사이트에서든 동작한다.
  // chrome:// 등 주입 불가 페이지는 조용히 건너뛴다(녹화 자체에는 영향 없음).
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content/indicator.js'] });
  } catch {}
  return { ok: true, state: session };
}

async function stopRecording() {
  const session = await getSession();
  if (!session) return { ok: false, error: 'No recording in progress.' };
  let meta = null;
  try {
    const res = await chrome.runtime.sendMessage({ target: TARGET.OFFSCREEN, type: MSG.OFFSCREEN_STOP });
    meta = res?.meta || null;
  } catch {
    /* 오프스크린이 이미 사라짐 — 세션만 정리 */
  }
  await onFinished(meta, false);
  return { ok: true, meta };
}

// 녹화 폐기 — 저장하지 않고 지금까지의 데이터를 지운다. 저장 알림은 띄우지 않는다.
async function discardRecording() {
  const session = await getSession();
  if (!session) return { ok: false, error: 'No recording in progress.' };
  let res = null;
  try {
    res = await chrome.runtime.sendMessage({ target: TARGET.OFFSCREEN, type: MSG.OFFSCREEN_DISCARD });
  } catch {
    /* 오프스크린이 이미 사라짐 */
  }
  await clearSession();
  await setBadge(false);
  await closeOffscreen();
  if (!res?.ok) {
    return { ok: false, error: "Recording stopped, but it couldn't be deleted. Delete it from the library." };
  }
  return { ok: true, discarded: session.recordingId };
}

async function pauseResume(pause) {
  const session = await getSession();
  if (!session) return { ok: false, error: 'No recording in progress.' };
  await chrome.runtime.sendMessage({
    target: TARGET.OFFSCREEN,
    type: pause ? MSG.OFFSCREEN_PAUSE : MSG.OFFSCREEN_RESUME,
  });
  if (pause) {
    session.pausedAt = Date.now();
  } else if (session.pausedAt) {
    session.pausedAccum = (session.pausedAccum || 0) + (Date.now() - session.pausedAt);
    session.pausedAt = null;
  }
  session.paused = pause;
  await setSession(session);
  return { ok: true, state: session };
}

async function onFinished(meta, auto) {
  await clearSession();
  await setBadge(false);
  await closeOffscreen();
  if (meta) {
    notify(
      auto ? 'Recording saved automatically' : 'Recording saved',
      `${meta.title || 'Meet recording'} · ${fmtDur(meta.duration)} · ${fmtSize(meta.size)}`,
    );
  }
}

function handleError(data) {
  if (data?.code === 'mic') {
    chrome.storage.local.set({ micGranted: false });
    notify('Microphone unavailable', data.message || 'Microphone permission is required.');
  } else {
    notify('Recording error', data?.message || 'An unknown error occurred.');
  }
}

// ───────────────────────── 유틸 ─────────────────────────
async function setBadge(on) {
  await chrome.action.setBadgeText({ text: on ? 'REC' : '' });
  if (on) {
    await chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
    await chrome.action.setBadgeTextColor?.({ color: '#ffffff' });
  }
}

function notify(title, message) {
  chrome.notifications.create({
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
    title,
    message,
  });
}

function fmtDur(s = 0) {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, '0')}`;
}
function fmtSize(b = 0) {
  if (b >= 1e9) return (b / 1e9).toFixed(1) + ' GB';
  if (b >= 1e6) return (b / 1e6).toFixed(0) + ' MB';
  return Math.max(1, Math.round(b / 1e3)) + ' KB';
}

function cleanTitle(t = '') {
  let s = (t || '').replace(/\s*[-–—]\s*Google Chrome\s*$/i, '').trim();
  s = s.replace(/^Meet\s*[-–—]\s*/i, '').trim();
  if (/^google meet$/i.test(s) || !s) return 'Meet recording';
  return s;
}

// 키보드 단축키(Alt+Shift+R): 녹화 토글. 활성 탭 + 마지막 설정으로 시작.
let lastCommandAt = 0;
chrome.commands.onCommand.addListener((command) => {
  if (command !== 'toggle-recording') return;
  const now = Date.now();
  if (now - lastCommandAt < 1000) return; // 빠른 중복 입력 무시(시작→즉시정지 방지)
  lastCommandAt = now;
  withLock(async () => {
    if (await getSession()) {
      await stopRecording();
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    const { settings } = await chrome.storage.local.get('settings');
    const s = settings || { mode: 'video', includeMic: true, quality: 'medium' };
    const res = await startRecording({
      tabId: tab.id,
      title: cleanTitle(tab.title),
      mode: s.mode,
      includeMic: s.includeMic,
      quality: s.quality,
    });
    if (res?.error === 'mic-permission') {
      notify('Microphone access needed', 'Click Allow in the tab that opened, then press the shortcut again.');
    } else if (!res?.ok) {
      notify("Couldn't start recording", res?.error || '');
    }
  });
});

// 설치 시 보관함(사용법) 페이지 안내
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/library/library.html') });
  }
});
