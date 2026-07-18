// 팝업 — 녹화 제어 UI. 실제 녹화 상태는 서비스 워커가 소유하므로,
// 팝업은 열릴 때 상태를 읽어와 표시하고, 명령만 전달한다.

import { MSG, TARGET, elapsedSeconds } from '../lib/messaging.js';

const $ = (id) => document.getElementById(id);
const els = {
  tabInfo: $('tabInfo'),
  targetMark: $('targetMark'),
  targetText: $('targetText'),
  setup: $('setup'),
  recording: $('recording'),
  qualityRow: $('qualityRow'),
  modeSeg: $('modeSeg'),
  micToggle: $('micToggle'),
  micNote: $('micNote'),
  quality: $('quality'),
  timer: $('timer'),
  recKind: $('recKind'),
  recTitle: $('recTitle'),
  meter: $('meter'),
  silenceNote: $('silenceNote'),
  msg: $('msg'),
  startBtn: $('startBtn'),
  pauseBtn: $('pauseBtn'),
  stopBtn: $('stopBtn'),
  openLibrary: $('openLibrary'),
};

const METER_SEGMENTS = 16;
els.meter.innerHTML = '<i></i>'.repeat(METER_SEGMENTS);

let activeTab = null;
let settings = { mode: 'video', includeMic: true, quality: 'medium' };
let ticking = null;
let lastLoudAt = Date.now();

const send = (type, data) =>
  chrome.runtime.sendMessage({ target: TARGET.SW, type, data }).catch((e) => ({ ok: false, error: e?.message }));

function cleanTitle(t = '') {
  let s = t.replace(/\s*[-–—]\s*Google Chrome\s*$/i, '').trim();
  s = s.replace(/^Meet\s*[-–—]\s*/i, '').trim();
  if (/^google meet$/i.test(s) || !s) return 'Meet recording';
  return s;
}

function showMsg(text, kind = 'error') {
  els.msg.textContent = text;
  els.msg.className = `msg ${kind}`;
  els.msg.hidden = false;
}
function clearMsg() {
  els.msg.hidden = true;
}

function fmt(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return (h ? `${h}:` : '') + `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// ── 설정 저장/복원 ──
async function loadSettings() {
  const stored = await chrome.storage.local.get(['settings', 'micGranted']);
  if (stored.settings) settings = { ...settings, ...stored.settings };
  [...els.modeSeg.children].forEach((b) =>
    b.classList.toggle('active', b.dataset.mode === settings.mode),
  );
  els.micToggle.checked = settings.includeMic;
  els.quality.value = settings.quality;
  els.qualityRow.hidden = settings.mode !== 'video';
  els.micNote.hidden = !settings.includeMic || !!stored.micGranted;
}
function saveSettings() {
  chrome.storage.local.set({ settings });
}

// ── 렌더 ──
function renderIdle() {
  stopTicking();
  document.body.classList.remove('is-recording', 'is-paused');
  els.setup.hidden = false;
  els.recording.hidden = true;
}

function renderRecording(session) {
  document.body.classList.add('is-recording');
  document.body.classList.toggle('is-paused', !!session.paused);
  els.setup.hidden = true;
  els.recording.hidden = false;
  els.recKind.textContent = session.paused
    ? 'Paused'
    : session.kind === 'audio'
      ? 'Recording audio'
      : 'Recording screen';
  els.recTitle.textContent = session.title || '';
  els.pauseBtn.textContent = session.paused ? 'Resume' : 'Pause';
  tick(session);
  startTicking(session);
}

function tick(session) {
  els.timer.textContent = fmt(elapsedSeconds(session));
}
function startTicking(session) {
  stopTicking();
  if (session.paused) return;
  ticking = setInterval(() => tick(session), 500);
}
function stopTicking() {
  if (ticking) clearInterval(ticking);
  ticking = null;
}

function applyState(state) {
  if (state && state.recordingId) renderRecording(state);
  else renderIdle();
}

// 레벨 미터 — 오프스크린이 보내는 실제 녹음 신호(0~1)
function renderLevel(v) {
  const lit = Math.round(v * METER_SEGMENTS);
  [...els.meter.children].forEach((seg, i) => seg.classList.toggle('on', i < lit));
  if (v > 0.06) lastLoudAt = Date.now();
  els.silenceNote.hidden =
    document.body.classList.contains('is-paused') || Date.now() - lastLoudAt < 5000;
}

// ── 이벤트 ──
els.modeSeg.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn) return;
  settings.mode = btn.dataset.mode;
  [...els.modeSeg.children].forEach((b) => b.classList.toggle('active', b === btn));
  els.qualityRow.hidden = settings.mode !== 'video';
  saveSettings();
});

els.micToggle.addEventListener('change', async () => {
  settings.includeMic = els.micToggle.checked;
  saveSettings();
  const { micGranted } = await chrome.storage.local.get('micGranted');
  els.micNote.hidden = !settings.includeMic || !!micGranted;
});
els.quality.addEventListener('change', () => {
  settings.quality = els.quality.value;
  saveSettings();
});

els.startBtn.addEventListener('click', async () => {
  clearMsg();
  els.startBtn.disabled = true;
  const title = cleanTitle(activeTab?.title || '');
  const res = await send(MSG.START, {
    tabId: activeTab?.id,
    title,
    mode: settings.mode,
    includeMic: settings.includeMic,
    quality: settings.quality,
  });
  els.startBtn.disabled = false;
  if (!res?.ok) {
    if (res?.error === 'mic-permission') {
      showMsg('Microphone access needed. Click "Allow" in the tab that just opened, then start again.', 'info');
    } else {
      showMsg(res?.error || "Couldn't start recording.");
    }
    return;
  }
  lastLoudAt = Date.now();
  applyState(res.state);
});

els.stopBtn.addEventListener('click', async () => {
  els.stopBtn.disabled = true;
  await send(MSG.STOP);
  els.stopBtn.disabled = false;
  renderIdle();
});

els.pauseBtn.addEventListener('click', async () => {
  const { state } = (await send(MSG.GET_STATE)) || {};
  const res = await send(state?.paused ? MSG.RESUME : MSG.PAUSE);
  if (res?.ok) applyState(res.state);
});

els.openLibrary.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/library/library.html') });
});

// 서비스 워커의 상태 브로드캐스트(예: 자동 종료) + 오프스크린의 레벨 신호
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === MSG.STATE_CHANGED) applyState(msg.data);
  else if (msg?.type === MSG.LEVEL) renderLevel(msg.data?.v || 0);
});

// ── 초기화 ──
(async () => {
  await loadSettings();

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab;
  // 일반 웹페이지는 모두 녹화 가능. chrome:// 나 웹스토어 같은 보호 페이지만 예외.
  const recordable = /^(https?|file):/.test(tab?.url || '');
  if (recordable) {
    els.tabInfo.classList.add('ok');
    els.targetMark.textContent = '✓';
    els.targetText.textContent = cleanTitle(tab.title);
  } else {
    els.tabInfo.classList.add('warn');
    els.targetMark.textContent = '!';
    els.targetText.textContent = "This page can't be recorded — open a website tab";
    els.startBtn.disabled = true;
  }

  const { state } = (await send(MSG.GET_STATE)) || {};
  applyState(state);
})();
