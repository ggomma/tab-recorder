// 팝업 — 녹화 제어 UI. 실제 녹화 상태는 서비스 워커가 소유하므로,
// 팝업은 열릴 때 상태를 읽어와 표시하고, 명령만 전달한다.
// 화면: 준비(setup) → 녹화 중(recording) → 저장됨(saved)

import * as db from '../lib/db.js';
import { MSG, TARGET, QUALITY, elapsedSeconds, bytesPerHour } from '../lib/messaging.js';
import { openFeedback } from '../lib/feedback.js';

const $ = (id) => document.getElementById(id);
const els = {
  tabInfo: $('tabInfo'),
  targetIcon: $('targetIcon'),
  targetMark: $('targetMark'),
  targetText: $('targetText'),
  setup: $('setup'),
  recording: $('recording'),
  saved: $('saved'),
  qualityRow: $('qualityRow'),
  qualityList: $('qualityList'),
  audioEstimate: $('audioEstimate'),
  modeSeg: $('modeSeg'),
  micToggle: $('micToggle'),
  micNote: $('micNote'),
  timer: $('timer'),
  recKind: $('recKind'),
  recTitle: $('recTitle'),
  recPreset: $('recPreset'),
  recSize: $('recSize'),
  meter: $('meter'),
  silenceNote: $('silenceNote'),
  msg: $('msg'),
  startBtn: $('startBtn'),
  pauseBtn: $('pauseBtn'),
  stopBtn: $('stopBtn'),
  discardBtn: $('discardBtn'),
  discardConfirm: $('discardConfirm'),
  discardCancel: $('discardCancel'),
  discardYes: $('discardYes'),
  savedTitle: $('savedTitle'),
  savedDur: $('savedDur'),
  savedSize: $('savedSize'),
  savedDone: $('savedDone'),
  savedPlay: $('savedPlay'),
  openLibrary: $('openLibrary'),
  libCount: $('libCount'),
  recent: $('recent'),
  recentList: $('recentList'),
};

const METER_SEGMENTS = 16;
els.meter.innerHTML = '<i></i>'.repeat(METER_SEGMENTS);

let activeTab = null;
let settings = { mode: 'video', includeMic: true, quality: 'medium' };
let ticking = null;
let lastLoudAt = Date.now();
let savedId = null;

const send = (type, data) =>
  chrome.runtime.sendMessage({ target: TARGET.SW, type, data }).catch((e) => ({ ok: false, error: e?.message }));

const libraryUrl = (hash = '') => chrome.runtime.getURL('src/library/library.html') + hash;
const openLibrary = (hash) => chrome.tabs.create({ url: libraryUrl(hash) });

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
  if (kind === 'error') {
    // 오류에는 바로 신고할 수 있는 링크 — 오류 문구가 메일 초안에 들어간다
    const report = document.createElement('button');
    report.type = 'button';
    report.className = 'msg-report';
    report.textContent = 'Report this problem';
    report.addEventListener('click', () => openFeedback(text));
    els.msg.append(document.createElement('br'), report);
  }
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
function fmtSize(b = 0) {
  if (b >= 1e9) return (b / 1e9).toFixed(1) + ' GB';
  if (b >= 1e7) return Math.round(b / 1e6) + ' MB';
  if (b >= 1e6) return (b / 1e6).toFixed(1) + ' MB';
  return Math.max(1, Math.round(b / 1e3)) + ' KB';
}
function fmtPerHour(bytes) {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e7) * 10} MB`;
}
function fmtWhen(ts) {
  const d = new Date(ts);
  const now = new Date();
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ts >= startOfToday) return `Today, ${time}`;
  if (ts >= startOfToday - 86400000) return `Yesterday, ${time}`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// ── 화질 목록(예상 용량 포함) ──
function renderQualityList() {
  els.qualityList.innerHTML = Object.entries(QUALITY)
    .map(
      ([key, q]) => `
      <button type="button" class="qopt${settings.quality === key ? ' active' : ''}" data-quality="${key}"
        role="radio" aria-checked="${settings.quality === key}">
        <span class="qradio"></span>
        <span class="qname">${q.label}</span>
        <span class="qdetail">${q.detail}</span>
        <span class="qsize">${fmtPerHour(bytesPerHour('video', key))}/hr</span>
      </button>`,
    )
    .join('');
}

function applyModeUI() {
  [...els.modeSeg.children].forEach((b) => {
    const on = b.dataset.mode === settings.mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  const video = settings.mode === 'video';
  els.qualityRow.hidden = !video;
  els.audioEstimate.hidden = video;
  els.audioEstimate.textContent = `Voice-quality audio, about ${fmtPerHour(bytesPerHour('audio'))} per hour`;
}

// ── 설정 저장/복원 ──
async function loadSettings() {
  const stored = await chrome.storage.local.get(['settings', 'micGranted']);
  if (stored.settings) settings = { ...settings, ...stored.settings };
  if (!QUALITY[settings.quality]) settings.quality = 'medium';
  els.micToggle.checked = settings.includeMic;
  els.micNote.hidden = !settings.includeMic || !!stored.micGranted;
  renderQualityList();
  applyModeUI();
}
function saveSettings() {
  chrome.storage.local.set({ settings });
}

// ── 렌더 ──
function show(view) {
  els.setup.hidden = view !== 'setup';
  els.recording.hidden = view !== 'recording';
  els.saved.hidden = view !== 'saved';
}

function renderIdle() {
  stopTicking();
  document.body.classList.remove('is-recording', 'is-paused');
  closeDiscard();
  show(savedId ? 'saved' : 'setup');
}

function renderRecording(session) {
  savedId = null;
  document.body.classList.add('is-recording');
  document.body.classList.toggle('is-paused', !!session.paused);
  show('recording');
  els.recKind.textContent = session.paused
    ? 'Paused'
    : session.kind === 'audio'
      ? 'Recording audio'
      : 'Recording screen';
  els.recTitle.textContent = session.title || '';
  els.recPreset.textContent =
    session.kind === 'audio' ? 'Audio only' : `${QUALITY[session.quality]?.label || ''} ${QUALITY[session.quality]?.detail || ''}`.trim();
  els.pauseBtn.textContent = session.paused ? 'Resume' : 'Pause';
  tick(session);
  startTicking(session);
}

function renderSaved(meta) {
  savedId = meta.id;
  els.savedTitle.textContent = meta.title || 'Meet recording';
  els.savedDur.textContent = fmt(meta.duration || 0);
  els.savedSize.textContent = fmtSize(meta.size || 0);
  renderIdle();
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

// 레벨 미터 — 오프스크린이 보내는 실제 녹음 신호(0~1)와 지금까지 기록된 크기
function renderLevel({ v = 0, size }) {
  const lit = Math.round(v * METER_SEGMENTS);
  [...els.meter.children].forEach((seg, i) => seg.classList.toggle('on', i < lit));
  if (v > 0.06) lastLoudAt = Date.now();
  els.silenceNote.hidden =
    document.body.classList.contains('is-paused') || Date.now() - lastLoudAt < 5000;
  if (size != null) els.recSize.textContent = fmtSize(size);
}

// ── 최근 녹화 ──
async function renderRecent() {
  let list = [];
  try {
    list = (await db.listRecordings()).filter((r) => !r.deletedAt && r.status !== 'recording');
  } catch {
    return;
  }
  els.libCount.hidden = !list.length;
  els.libCount.textContent = list.length;
  const recent = list.slice(0, 2); // 크롬 팝업 최대 높이(600px) 안에 들어오도록 2개만
  els.recent.hidden = !recent.length;
  els.recentList.innerHTML = recent
    .map(
      (r) => `
      <li><button type="button" class="recent-item" data-id="${r.id}">
        <span class="recent-kind ${r.kind === 'video' ? 'video' : 'audio'}" aria-hidden="true"></span>
        <span class="recent-text">
          <span class="recent-title"></span>
          <span class="recent-when">${fmtWhen(r.createdAt)}</span>
        </span>
        <span class="recent-dur">${fmt(r.duration || 0)}</span>
      </button></li>`,
    )
    .join('');
  // 제목은 textContent 로 — 탭 제목이 그대로 들어오므로 HTML 로 해석하지 않는다
  [...els.recentList.querySelectorAll('.recent-title')].forEach((el, i) => {
    el.textContent = recent[i].title || 'Meet recording';
  });
}

// ── 폐기 확인 ──
function openDiscard() {
  els.discardBtn.hidden = true;
  els.discardConfirm.hidden = false;
  els.discardCancel.focus();
}
function closeDiscard() {
  els.discardBtn.hidden = false;
  els.discardConfirm.hidden = true;
}

// ── 이벤트 ──
els.modeSeg.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn) return;
  settings.mode = btn.dataset.mode;
  applyModeUI();
  saveSettings();
});

els.qualityList.addEventListener('click', (e) => {
  const opt = e.target.closest('.qopt');
  if (!opt) return;
  settings.quality = opt.dataset.quality;
  renderQualityList();
  saveSettings();
});

els.micToggle.addEventListener('change', async () => {
  settings.includeMic = els.micToggle.checked;
  saveSettings();
  const { micGranted } = await chrome.storage.local.get('micGranted');
  els.micNote.hidden = !settings.includeMic || !!micGranted;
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
  els.recSize.textContent = '0 KB';
  applyState(res.state);
});

els.stopBtn.addEventListener('click', async () => {
  els.stopBtn.disabled = true;
  const res = await send(MSG.STOP);
  els.stopBtn.disabled = false;
  if (res?.meta?.id) renderSaved(res.meta);
  else renderIdle();
  renderRecent();
});

els.pauseBtn.addEventListener('click', async () => {
  const { state } = (await send(MSG.GET_STATE)) || {};
  const res = await send(state?.paused ? MSG.RESUME : MSG.PAUSE);
  if (res?.ok) applyState(res.state);
});

els.discardBtn.addEventListener('click', openDiscard);
els.discardCancel.addEventListener('click', closeDiscard);
els.discardYes.addEventListener('click', async () => {
  els.discardYes.disabled = true;
  const res = await send(MSG.DISCARD);
  els.discardYes.disabled = false;
  savedId = null;
  renderIdle();
  if (res?.ok) showMsg('Recording discarded. Nothing was saved.', 'info');
  else showMsg(res?.error || "Couldn't discard the recording.");
  renderRecent();
});

els.savedDone.addEventListener('click', () => {
  savedId = null;
  renderIdle();
});
els.savedPlay.addEventListener('click', () => {
  if (savedId) openLibrary(`#play=${savedId}`);
});

els.recentList.addEventListener('click', (e) => {
  const item = e.target.closest('.recent-item');
  if (item) openLibrary(`#play=${item.dataset.id}`);
});

els.openLibrary.addEventListener('click', () => openLibrary());
$('feedbackBtn').addEventListener('click', () => openFeedback());

// 서비스 워커의 상태 브로드캐스트(예: 자동 종료) + 오프스크린의 레벨 신호
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === MSG.STATE_CHANGED) {
    applyState(msg.data);
    if (!msg.data) renderRecent();
  } else if (msg?.type === MSG.LEVEL) renderLevel(msg.data || {});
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
    els.targetText.textContent = cleanTitle(tab.title);
    if (tab.favIconUrl && /^(https?|data):/.test(tab.favIconUrl)) {
      els.targetIcon.src = tab.favIconUrl;
      els.targetIcon.hidden = false;
      els.targetIcon.addEventListener('error', () => {
        els.targetIcon.hidden = true;
        els.targetMark.hidden = false;
      });
      els.targetMark.hidden = true;
    }
    els.targetMark.textContent = '✓';
  } else {
    els.tabInfo.classList.add('warn');
    els.targetMark.textContent = '!';
    els.targetText.textContent = "This page can't be recorded. Open a website tab first.";
    els.startBtn.disabled = true;
  }

  const { state } = (await send(MSG.GET_STATE)) || {};
  applyState(state);
  renderRecent();
})();
