// 보관함 — 저장된 녹화 목록/재생/이름변경/다운로드/삭제.
// 날짜별 그룹(그리드/리스트), 영상 썸네일 자동 생성, 배속 재생, 오디오만 내려받기,
// 영상 제거로 용량 줄이기, 실행취소 가능한 삭제, 진행 중인 녹화 제어를 포함한다.

import * as db from '../lib/db.js';
import { MSG, TARGET, elapsedSeconds } from '../lib/messaging.js';
import { extractAudio, isOgg, OGG_MIME } from '../lib/audio-extract.js';
import { openFeedback } from '../lib/feedback.js';

const $ = (id) => document.getElementById(id);
const groupsEl = $('groups');
const emptyEl = $('empty');
const noResultsEl = $('noResults');
const statsEl = $('stats');
const usageEl = $('usage');
const modal = $('modal');
const modalTitle = $('modalTitle');
const modalMeta = $('modalMeta');
const modalDownload = $('modalDownload');
const speedEl = $('speed');
const player = $('player');
const searchEl = $('search');
const bulkbar = $('bulkbar');
const selectAllEl = $('selectAll');
const selCountEl = $('selCount');
const menuEl = $('menu');
const toastsEl = $('toasts');
const liveEl = $('live');

let recordings = []; // 소프트 삭제된 항목은 제외
let filter = 'all';
let searchText = '';
let view = readPref('view', 'grid');
let playbackRate = Number(readPref('rate', '1')) || 1;
let playingUrl = null;
let playingId = null;
let playSeq = 0;
let liveSession = null;
let liveTimer = null;
const selected = new Set();
const busy = new Set(); // 변환 중인 녹화(중복 작업 방지)
const pendingDeletes = new Map(); // id → 실제 삭제 타이머
const thumbTried = new Set(); // 이번 세션에 실패한 썸네일은 재시도하지 않음
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UNDO_MS = 7000;

const send = (type, data) =>
  chrome.runtime.sendMessage({ target: TARGET.SW, type, data }).catch(() => null);

// 브라우저 저장소는 개인 설정(보기 방식/배속)에만 사용 — 실패해도 기본값으로 동작
function readPref(key, fallback) {
  try {
    return localStorage.getItem(`tr.${key}`) ?? fallback;
  } catch {
    return fallback;
  }
}
function writePref(key, value) {
  try {
    localStorage.setItem(`tr.${key}`, String(value));
  } catch {}
}

// ── 아이콘 ──
const ICON = {
  play: '<svg viewBox="0 0 16 16" aria-hidden="true" class="fill"><path d="M5 3.2v9.6L12.6 8z"/></svg>',
  download:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10"/></svg>',
  more: '<svg viewBox="0 0 16 16" aria-hidden="true" class="fill"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>',
  caret: '<svg class="caret" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 4l2.5 2.5L7.5 4"/></svg>',
  mic: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="6" y="2" width="4" height="7.5" rx="2"/><path d="M3.8 8a4.2 4.2 0 008.4 0M8 12.2V14"/></svg>',
};

// ── 포맷 ──
function fmtSize(b = 0) {
  if (b >= 1e9) return (b / 1e9).toFixed(1) + ' GB';
  if (b >= 1e7) return Math.round(b / 1e6) + ' MB';
  if (b >= 1e6) return (b / 1e6).toFixed(1) + ' MB';
  return Math.max(1, Math.round(b / 1e3)) + ' KB';
}
function fmtDur(s = 0) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return (h ? `${h}:` : '') + `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function fmtTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getHours() % 12 || 12}:${p(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}
function fmtDay(ts) {
  const d = new Date(ts);
  return `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
}
function fmtDate(ts) {
  const d = new Date(ts);
  return `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}, ${d.getFullYear()}, ${fmtTime(ts)}`;
}
function fileStamp(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(
    d.getMinutes(),
  )}`;
}
function safeName(s = '') {
  return (s || 'Meet recording').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80);
}
const titleOf = (r) => r?.title || 'Meet recording';
function escapeHTML(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// 날짜 그룹 라벨 — Today/Yesterday/This week/그 이전(월 단위)
function groupLabel(ts) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86400000;
  if (ts >= today) return 'Today';
  if (ts >= today - day) return 'Yesterday';
  if (ts >= today - day * 6) return 'This week';
  const d = new Date(ts);
  if (d.getFullYear() === now.getFullYear()) return MONTHS[d.getMonth()];
  return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

// ── 사용량 ──
async function renderUsage() {
  const { usage, quota } = await db.getUsage();
  if (!quota) {
    usageEl.textContent = '';
    return;
  }
  const pct = Math.min(100, (usage / quota) * 100);
  usageEl.innerHTML = `<div class="usage-line"><b>${fmtSize(usage)}</b> used <span>${fmtSize(
    Math.max(0, quota - usage),
  )} free</span></div>
    <div class="bar"><span style="width:${Math.max(pct, usage ? 1 : 0)}%"></span></div>`;
}

// ── 크래시 복구: 활성 세션이 아닌 'recording' 상태를 정리 ──
async function recoverInterrupted(all) {
  const activeId = liveSession?.recordingId;
  for (const r of all) {
    if (r.status === 'recording' && r.id !== activeId) {
      const { count, size } = await db.getRecordingStats(r.id);
      if (count > 0) {
        await db.updateRecording(r.id, {
          status: 'interrupted',
          size,
          duration: count * 3,
          durationMs: count * 3000,
        });
      } else {
        await db.deleteRecording(r.id); // 빈 껍데기 제거
      }
    }
  }
}

// 지난번에 실행취소 대기 중이던 삭제를 확정(탭을 닫아 타이머가 못 돈 경우).
// 실행취소 시간이 아직 안 지난 항목은 다른 보관함 탭이 Undo 를 띄우고 있을 수 있어 건드리지 않는다.
async function purgeSoftDeleted(all) {
  for (const r of all) {
    if (r.deletedAt && !pendingDeletes.has(r.id) && Date.now() - r.deletedAt > UNDO_MS + 5000) {
      await db.deleteRecording(r.id).catch(() => {});
    }
  }
}

async function loadRecordings() {
  const all = await db.listRecordings();
  recordings = all.filter((r) => !r.deletedAt && !(r.status === 'recording' && r.id === liveSession?.recordingId));
  return all;
}

// ── 렌더 ──
function badgesHTML(r) {
  return [
    r.hasMic ? `<span class="tag">${ICON.mic}Mic</span>` : '',
    r.status === 'interrupted' ? '<span class="tag interrupted" title="Recovered after the browser closed during recording">Recovered</span>' : '',
    r.compactedAt ? '<span class="tag" title="The video was removed to save space">Video removed</span>' : '',
  ].join('');
}

function cardHTML(r) {
  const isVideo = r.kind === 'video';
  const sel = selected.has(r.id);
  const working = busy.has(r.id);
  const face = isVideo
    ? (r.thumb ? `<img src="${r.thumb}" alt="" />` : '<span class="glyph"></span>') +
      `<span class="tag dur">${fmtDur(r.duration)}</span>`
    : `<span class="tc">${fmtDur(r.duration)}</span><span class="wave" aria-hidden="true"></span>`;
  const singleDownload = isOgg(r);
  return `
    <article class="card${sel ? ' selected' : ''}${working ? ' working' : ''}" data-id="${r.id}">
      <div class="thumb${isVideo ? '' : ' audio'}" data-play tabindex="0" role="button" aria-label="Play ${escapeHTML(titleOf(r))}">
        ${face}
        <div class="badges">${badgesHTML(r)}</div>
        <label class="selbox" title="Select"><input type="checkbox" data-select aria-label="Select ${escapeHTML(titleOf(r))}" ${sel ? 'checked' : ''} /></label>
        <div class="play"><span>${ICON.play}</span></div>
      </div>
      <div class="body">
        <h3 class="title" data-title title="Click to rename">${escapeHTML(titleOf(r))}</h3>
        <div class="meta">
          <span class="m-when">${view === 'list' ? `${fmtDay(r.createdAt)}, ` : ''}${fmtTime(r.createdAt)}</span>
          <span class="m-dur">${fmtDur(r.duration)}</span>
          <span class="m-size">${fmtSize(r.size)}</span>
        </div>
        <div class="actions">
          <button class="abtn primary" data-play type="button">${ICON.play}Play</button>
          <button class="abtn" ${singleDownload ? 'data-download' : 'data-download-menu'} type="button" aria-haspopup="${singleDownload ? 'false' : 'menu'}">
            ${ICON.download}Download${singleDownload ? '' : ICON.caret}
          </button>
          <button class="abtn icon" data-more type="button" aria-haspopup="menu" aria-label="More actions for ${escapeHTML(titleOf(r))}">${ICON.more}</button>
        </div>
        ${working ? '<div class="working-note">Removing video…</div>' : ''}
      </div>
    </article>`;
}

function currentList() {
  const q = searchText.trim().toLowerCase();
  return recordings.filter(
    (r) => (filter === 'all' || r.kind === filter) && (!q || titleOf(r).toLowerCase().includes(q)),
  );
}

function render() {
  for (const id of [...selected]) {
    if (!recordings.some((r) => r.id === id)) selected.delete(id); // 사라진 선택 정리
  }
  const list = currentList();
  const totalSize = recordings.reduce((a, r) => a + (r.size || 0), 0);
  const totalDur = recordings.reduce((a, r) => a + (r.duration || 0), 0);
  statsEl.textContent = recordings.length
    ? `${plural(recordings.length, 'recording')}, ${fmtDur(totalDur)} total, ${fmtSize(totalSize)}`
    : '';
  const counts = { all: recordings.length, video: 0, audio: 0 };
  for (const r of recordings) counts[r.kind === 'video' ? 'video' : 'audio']++;
  document.querySelectorAll('[data-count]').forEach((el) => {
    el.textContent = counts[el.dataset.count] || '';
  });

  emptyEl.hidden = recordings.length > 0 || !!liveSession;
  noResultsEl.hidden = !(recordings.length && !list.length);
  if (!noResultsEl.hidden) {
    $('noResultsText').textContent = searchText.trim()
      ? `No recordings match "${searchText.trim()}".`
      : 'No recordings in this filter.';
  }

  groupsEl.className = `groups ${view}`;
  document.querySelectorAll('.view-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === view);
    b.setAttribute('aria-pressed', String(b.dataset.view === view));
  });

  // 날짜 그룹 순서 유지(목록은 최신순 정렬 상태)
  const groups = [];
  const byLabel = new Map();
  for (const r of list) {
    const label = groupLabel(r.createdAt);
    if (!byLabel.has(label)) {
      byLabel.set(label, []);
      groups.push(label);
    }
    byLabel.get(label).push(r);
  }
  groupsEl.innerHTML = groups
    .map(
      (label) => `
      <section class="group">
        <h2 class="group-label">${label} <small>${byLabel.get(label).length}</small></h2>
        <div class="grid">${byLabel.get(label).map(cardHTML).join('')}</div>
      </section>`,
    )
    .join('');
  updateBulk();
}

function updateBulk() {
  const list = currentList();
  const n = selected.size;
  bulkbar.hidden = n === 0;
  selCountEl.textContent = `${n} selected`;
  const hasVideo = [...selected].some((id) => recordings.find((r) => r.id === id)?.kind === 'video');
  $('bulkShrink').disabled = !hasVideo;
  selectAllEl.checked = list.length > 0 && list.every((r) => selected.has(r.id));
  document.body.classList.toggle('selecting', n > 0);
}

// ── 진행 중인 녹화 ──
function renderLive() {
  clearInterval(liveTimer);
  liveEl.hidden = !liveSession;
  if (!liveSession) return;
  $('liveTitle').textContent = titleOf(liveSession);
  $('liveLabel').textContent = liveSession.paused
    ? 'Paused'
    : liveSession.kind === 'audio'
      ? 'Recording audio now'
      : 'Recording screen now';
  liveEl.classList.toggle('paused', !!liveSession.paused);
  const tick = () => ($('liveTc').textContent = fmtDur(elapsedSeconds(liveSession)));
  tick();
  if (!liveSession.paused) liveTimer = setInterval(tick, 500);
}

$('liveStop').addEventListener('click', async (e) => {
  const btn = e.currentTarget; // await 이후에는 currentTarget 이 null
  btn.disabled = true;
  await send(MSG.STOP);
  btn.disabled = false;
});
$('liveDiscard').addEventListener('click', async () => {
  const ok = await confirmDialog({
    title: 'Discard this recording?',
    body: `Everything recorded so far in "${titleOf(liveSession)}" will be deleted and recording stops. This can't be undone.`,
    confirm: 'Discard recording',
    danger: true,
  });
  if (!ok) return;
  const res = await send(MSG.DISCARD);
  if (res?.ok) toast({ text: 'Recording discarded' });
});

// ── 썸네일: 첫 청크 몇 개로 포스터 프레임을 뽑아 메타에 캐시 ──
async function ensureThumbs() {
  for (const r of recordings) {
    if (r.kind !== 'video' || r.thumb || r.status === 'recording' || thumbTried.has(r.id)) continue;
    thumbTried.add(r.id);
    try {
      const blobs = await db.getFirstChunks(r.id, 2);
      if (!blobs.length) continue;
      const url = URL.createObjectURL(new Blob(blobs, { type: r.mimeType || 'video/webm' }));
      const thumb = await captureFrame(url);
      URL.revokeObjectURL(url);
      if (!thumb) continue;
      r.thumb = thumb;
      await db.updateRecording(r.id, { thumb });
      // 전체 재렌더 대신 해당 카드만 갱신(편집/선택 상태 보존)
      const holder = groupsEl.querySelector(`.card[data-id="${r.id}"] .thumb`);
      if (holder && !holder.querySelector('img')) {
        holder.querySelector('.glyph')?.remove();
        holder.insertAdjacentHTML('afterbegin', `<img src="${thumb}" alt="" />`);
      }
    } catch {
      /* 썸네일은 장식 — 실패해도 카드 동작에는 영향 없음 */
    }
  }
}

function captureFrame(url) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.src = url;
    let settled = false;
    const done = (img) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      v.removeAttribute('src');
      resolve(img);
    };
    const draw = () => {
      try {
        if (!v.videoWidth) return done(null);
        const c = document.createElement('canvas');
        c.width = 480;
        c.height = Math.round((480 * v.videoHeight) / v.videoWidth);
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        done(c.toDataURL('image/jpeg', 0.72));
      } catch {
        done(null);
      }
    };
    const timer = setTimeout(draw, 4000); // 시크 이벤트가 안 오면 현재 프레임이라도
    v.addEventListener(
      'loadeddata',
      () => {
        try {
          v.currentTime = 0.5; // 인코더 초반 검은 프레임 회피
        } catch {
          draw();
        }
      },
      { once: true },
    );
    v.addEventListener('seeked', draw, { once: true });
    v.addEventListener('error', () => done(null), { once: true });
  });
}

// ── 재생 ──
async function play(id) {
  const r = recordings.find((x) => x.id === id);
  if (!r) return;
  closeMenu();
  const token = ++playSeq;
  playingId = id;
  modalTitle.textContent = titleOf(r);
  modalMeta.textContent = `${fmtDate(r.createdAt)}, ${fmtDur(r.duration)}, ${fmtSize(r.size)}`;
  player.innerHTML = '<div class="loading">Loading…</div>';
  player.classList.toggle('is-audio', r.kind !== 'video');
  modal.hidden = false;
  document.body.classList.add('modal-open');
  const blob = await db.getRecordingBlob(id);
  if (token !== playSeq || modal.hidden) return; // 로딩 중 닫혔거나 다른 재생으로 대체됨
  if (!blob) {
    player.innerHTML = '<div class="loading">This recording can\'t be played. Its data may be damaged — try downloading it instead. <button class="loading-report" type="button">Report this problem</button></div>';
    player.querySelector('.loading-report').addEventListener('click', () => openFeedback(`Playback failed for a ${r.kind} recording (${fmtSize(r.size)}, ${r.status})`));
    return;
  }
  if (playingUrl) URL.revokeObjectURL(playingUrl);
  playingUrl = URL.createObjectURL(blob);
  player.innerHTML =
    r.kind === 'video'
      ? `<video src="${playingUrl}" controls autoplay></video>`
      : `<div class="audio-face"><span class="audio-title"></span><span class="audio-tc" id="audioTc">00:00</span></div>
         <audio src="${playingUrl}" controls autoplay></audio>`;
  const titleEl = player.querySelector('.audio-title');
  if (titleEl) titleEl.textContent = titleOf(r);
  const el = player.querySelector('video, audio');
  el.playbackRate = playbackRate;
  el.addEventListener('ratechange', () => syncSpeed(el.playbackRate));
  const tc = player.querySelector('#audioTc');
  if (tc) el.addEventListener('timeupdate', () => (tc.textContent = fmtDur(el.currentTime)));
  syncSpeed(playbackRate);
  // 헤더에 Duration 주입이 안 된 파일(구버전/패치 실패)은 길이가 Infinity 로 잡혀
  // 시크바가 동작하지 않는다 — 끝까지 시크했다 돌아와 길이를 확정시키는 표준 우회.
  el.addEventListener(
    'loadedmetadata',
    () => {
      el.playbackRate = playbackRate;
      if (el.duration !== Infinity) return;
      el.currentTime = 1e9;
      el.addEventListener(
        'seeked',
        () => {
          el.currentTime = 0;
          el.play().catch(() => {});
        },
        { once: true },
      );
    },
    { once: true },
  );
}

const media = () => player.querySelector('video, audio');

function syncSpeed(rate) {
  [...speedEl.children].forEach((b) => b.classList.toggle('active', Number(b.dataset.rate) === rate));
}
function setSpeed(rate) {
  playbackRate = rate;
  writePref('rate', rate);
  const m = media();
  if (m) m.playbackRate = rate;
  syncSpeed(rate);
}
function skip(sec) {
  const m = media();
  if (!m || !Number.isFinite(m.duration)) return;
  m.currentTime = Math.max(0, Math.min(m.duration, m.currentTime + sec));
}

speedEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-rate]');
  if (btn) setSpeed(Number(btn.dataset.rate));
});
document.querySelector('.skips').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-skip]');
  if (btn) skip(Number(btn.dataset.skip));
});

modalDownload.addEventListener('click', () => {
  const r = recordings.find((x) => x.id === playingId);
  if (!r) return;
  const opts = downloadOptions(r);
  if (opts.length === 1) opts[0].run();
  else openMenu(modalDownload, opts);
});

function closeModal() {
  playSeq++; // 진행 중이던 로딩 무효화
  playingId = null;
  modal.hidden = true;
  document.body.classList.remove('modal-open');
  player.innerHTML = '';
  if (playingUrl) {
    URL.revokeObjectURL(playingUrl);
    playingUrl = null;
  }
}

// ── 다운로드 ──
function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
const extOf = (r) => (isOgg(r) ? 'ogg' : 'webm');

async function download(id) {
  const r = recordings.find((x) => x.id === id);
  if (!r || busy.has(id)) return;
  const blob = await db.getRecordingBlob(id);
  if (!blob) return toast({ text: `Couldn't read "${titleOf(r)}".`, kind: 'error' });
  saveBlob(blob, `${safeName(r.title)}_${fileStamp(r.createdAt)}.${extOf(r)}`);
}

async function downloadAudio(id) {
  const r = recordings.find((x) => x.id === id);
  if (!r || busy.has(id)) return; // 영상 제거 중에는 청크가 바뀌는 중이라 읽지 않는다
  const t = toast({ text: `Preparing audio for "${titleOf(r)}"`, progress: 0, sticky: true });
  try {
    const blob = await extractAudio(r, { onProgress: (p) => t.update({ progress: p }) });
    saveBlob(blob, `${safeName(r.title)}_${fileStamp(r.createdAt)}.ogg`);
    t.update({ text: `Audio saved, ${fmtSize(blob.size)}`, progress: null });
    t.close(3500);
  } catch (e) {
    t.update({ text: `Couldn't extract audio: ${e?.message || e}`, progress: null, kind: 'error' });
    t.close(6000);
  }
}

function downloadOptions(r) {
  if (isOgg(r)) return [{ label: 'Audio', hint: `Ogg, ${fmtSize(r.size)}`, run: () => download(r.id) }];
  if (r.kind === 'video') {
    return [
      { label: 'Video with audio', hint: `WebM, ${fmtSize(r.size)}`, icon: ICON.download, run: () => download(r.id) },
      { label: 'Audio only', hint: 'Ogg, much smaller, opens in most players', icon: ICON.download, run: () => downloadAudio(r.id) },
    ];
  }
  return [
    { label: 'Audio, WebM', hint: `Original file, ${fmtSize(r.size)}`, icon: ICON.download, run: () => download(r.id) },
    { label: 'Audio, Ogg', hint: 'Same audio, opens in more players', icon: ICON.download, run: () => downloadAudio(r.id) },
  ];
}

// ── 영상 제거(오디오만 보관) ──
async function shrinkToAudio(ids) {
  const targets = ids
    .map((id) => recordings.find((r) => r.id === id))
    .filter((r) => r && r.kind === 'video' && !busy.has(r.id));
  if (!targets.length) return;
  const before = targets.reduce((a, r) => a + (r.size || 0), 0);
  const ok = await confirmDialog({
    title: targets.length === 1 ? 'Keep only the audio?' : `Keep only the audio of ${plural(targets.length, 'recording')}?`,
    body:
      (targets.length === 1 ? `The video in "${titleOf(targets[0])}" will be removed` : 'The video in these recordings will be removed') +
      ` and the sound kept at full quality. This frees most of ${fmtSize(before)} and can't be undone.`,
    confirm: 'Remove video',
    danger: true,
  });
  if (!ok) return;
  let freed = 0;
  let done = 0;
  let changed = 0;
  let lastError = '';
  const t = toast({ text: 'Removing video…', progress: 0, sticky: true });
  for (const r of targets) {
    busy.add(r.id);
    render();
    try {
      const blob = await extractAudio(r, {
        onProgress: (p) => t.update({ progress: (done + p) / targets.length }),
      });
      const next = await db.replaceMedia(r.id, blob, {
        kind: 'audio',
        mimeType: OGG_MIME,
        size: blob.size,
        thumb: undefined,
        compactedAt: Date.now(),
      });
      if (next) {
        freed += (r.size || 0) - blob.size;
        changed++;
      }
    } catch (e) {
      lastError = `Couldn't remove video from "${titleOf(r)}": ${e?.message || e}`;
      t.update({ text: lastError, kind: 'error' });
      await sleep(2500);
    } finally {
      busy.delete(r.id);
      done++;
    }
  }
  // 작업 중 목록이 새로 고쳐졌을 수 있으므로(다른 녹화 종료 등) DB에서 다시 읽는다
  await loadRecordings();
  render();
  renderUsage();
  const failed = targets.length - changed;
  if (!changed) {
    t.update({ text: lastError || "Couldn't remove the video.", progress: null, kind: 'error' });
  } else {
    t.update({
      text: `Video removed. Freed ${fmtSize(Math.max(0, freed))}.${failed ? ` ${failed} couldn't be changed.` : ''}`,
      progress: null,
      kind: failed ? 'error' : '',
    });
  }
  t.close(failed ? 7000 : 4500);
}

// ── 삭제(실행취소 가능) ──
// 바로 지우지 않고 deletedAt 으로 숨긴 뒤, 실행취소 시간이 지나면 실제로 지운다.
async function softDelete(ids) {
  const rs = ids.map((id) => recordings.find((r) => r.id === id)).filter((r) => r && !busy.has(r.id));
  if (!rs.length) return;
  for (const r of rs) {
    await db.updateRecording(r.id, { deletedAt: Date.now() });
    selected.delete(r.id);
    if (playingId === r.id) closeModal();
  }
  recordings = recordings.filter((r) => !rs.includes(r));
  render();
  const commit = () => {
    for (const r of rs) {
      pendingDeletes.delete(r.id);
      db.deleteRecording(r.id).then(renderUsage, () => {});
    }
  };
  const timer = setTimeout(commit, UNDO_MS);
  rs.forEach((r) => pendingDeletes.set(r.id, timer));
  toast({
    text: rs.length === 1 ? `Deleted "${titleOf(rs[0])}"` : `Deleted ${plural(rs.length, 'recording')}`,
    duration: UNDO_MS - 300, // 실제 삭제보다 먼저 닫혀, 지워진 뒤 Undo 를 누를 수 없게
    action: {
      label: 'Undo',
      run: async () => {
        clearTimeout(timer);
        const restored = [];
        for (const r of rs) {
          pendingDeletes.delete(r.id);
          const next = await db.updateRecording(r.id, { deletedAt: null }).catch(() => null);
          if (next) restored.push(next); // 이미 지워졌다면(다른 탭 등) 되살리지 않는다
        }
        recordings = [...recordings, ...restored].sort((a, b) => b.createdAt - a.createdAt);
        render();
        if (restored.length < rs.length) {
          toast({ text: "Some recordings were already deleted and couldn't be restored.", kind: 'error' });
        }
      },
    },
  });
}

// 페이지를 떠날 때 남은 삭제는 다음 로드 때 purgeSoftDeleted 가 마무리한다.

// ── 이름 변경 ──
function startRename(el, id) {
  if (el.hasAttribute('contenteditable')) return; // 편집 중 재진입 방지(캐럿/리스너 중복)
  el.setAttribute('contenteditable', 'plaintext-only');
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);

  const finish = async (commit) => {
    el.removeAttribute('contenteditable');
    el.removeEventListener('blur', onBlur);
    el.removeEventListener('keydown', onKey);
    const r = recordings.find((x) => x.id === id);
    const next = el.textContent.trim().replace(/\s+/g, ' ');
    if (commit && next && r && next !== r.title) {
      r.title = next;
      el.textContent = next;
      await db.updateRecording(id, { title: next });
    } else {
      el.textContent = titleOf(r);
    }
  };
  const onBlur = () => finish(true);
  const onKey = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      el.blur();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      finish(false);
    }
  };
  el.addEventListener('blur', onBlur);
  el.addEventListener('keydown', onKey);
}

// ── 팝오버 메뉴 ──
let menuItems = [];
let menuAnchor = null;
function openMenu(anchor, items) {
  if (menuAnchor === anchor && !menuEl.hidden) return closeMenu();
  menuItems = items;
  menuAnchor = anchor;
  menuEl.innerHTML = items
    .map(
      (it, i) =>
        it.divider
          ? '<div class="menu-sep" role="separator"></div>'
          : `<button type="button" role="menuitem" class="menu-item${it.danger ? ' danger' : ''}" data-i="${i}" ${it.disabled ? 'disabled' : ''}>
              <span class="mi-label">${escapeHTML(it.label)}</span>
              ${it.hint ? `<span class="mi-hint">${escapeHTML(it.hint)}</span>` : ''}
            </button>`,
    )
    .join('');
  menuEl.hidden = false;
  anchor.setAttribute('aria-expanded', 'true');
  const a = anchor.getBoundingClientRect();
  const m = menuEl.getBoundingClientRect();
  let left = a.right - m.width;
  if (left < 8) left = Math.min(a.left, innerWidth - m.width - 8);
  let top = a.bottom + 6;
  if (top + m.height > innerHeight - 8) top = Math.max(8, a.top - m.height - 6);
  menuEl.style.left = `${left + scrollX}px`;
  menuEl.style.top = `${top + scrollY}px`;
  menuEl.querySelector('.menu-item:not(:disabled)')?.focus();
}
function closeMenu() {
  if (menuEl.hidden) return;
  menuEl.hidden = true;
  menuAnchor?.setAttribute('aria-expanded', 'false');
  menuAnchor = null;
}
menuEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.menu-item');
  if (!btn) return;
  const it = menuItems[Number(btn.dataset.i)];
  const anchor = menuAnchor;
  closeMenu();
  it?.run(anchor);
});
menuEl.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const items = [...menuEl.querySelectorAll('.menu-item:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
});
document.addEventListener('pointerdown', (e) => {
  if (!menuEl.hidden && !menuEl.contains(e.target) && !menuAnchor?.contains(e.target)) closeMenu();
});
window.addEventListener('resize', closeMenu);

function moreOptions(r, card) {
  return [
    { label: 'Rename', run: () => startRename(card.querySelector('[data-title]'), r.id) },
    ...(r.kind === 'video'
      ? [{ label: 'Keep audio only', hint: `Remove the video to free space`, run: () => shrinkToAudio([r.id]) }]
      : []),
    { divider: true },
    { label: 'Delete', danger: true, run: () => softDelete([r.id]) },
  ];
}

// ── 확인 대화상자 ──
function confirmDialog({ title, body, confirm, danger }) {
  const dlg = $('confirm');
  $('confirmTitle').textContent = title;
  $('confirmBody').textContent = body;
  const ok = $('confirmOk');
  ok.textContent = confirm;
  ok.classList.toggle('danger', !!danger);
  dlg.returnValue = '';
  dlg.showModal();
  ok.focus();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
  });
}

// ── 토스트 ──
function toast({ text, action, duration = 3500, progress, sticky, kind = '' }) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `<span class="toast-text"></span><span class="toast-bar" hidden><i></i></span>`;
  const textEl = el.querySelector('.toast-text');
  const bar = el.querySelector('.toast-bar');
  textEl.textContent = text;
  const setAction = (a) => {
    el.querySelector('.toast-action')?.remove();
    if (!a) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = a.label;
    b.addEventListener('click', () => {
      a.run();
      close(0);
    });
    el.appendChild(b);
  };
  // 오류 토스트에는 기본으로 "Report" — 오류 문구가 담긴 신고 메일을 연다
  const reportAction = (msg) => ({ label: 'Report', run: () => openFeedback(msg) });
  setAction(action || (kind === 'error' ? reportAction(text) : null));
  toastsEl.appendChild(el);
  let timer = null;
  const close = (ms = 0) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      el.querySelector('.toast-action')?.setAttribute('disabled', '');
      el.classList.add('out');
      setTimeout(() => el.remove(), 200);
    }, ms);
  };
  const update = (o) => {
    if (o.text != null) textEl.textContent = o.text;
    if (o.kind != null) {
      el.className = `toast ${o.kind}`;
      setAction(o.kind === 'error' ? reportAction(textEl.textContent) : null);
    }
    if (o.progress === null) bar.hidden = true;
    else if (o.progress != null) {
      bar.hidden = false;
      bar.firstChild.style.width = `${Math.round(o.progress * 100)}%`;
    }
  };
  if (progress != null) update({ progress });
  if (!sticky) close(kind === 'error' ? Math.max(duration, 8000) : duration);
  return { update, close };
}

// ── 이벤트 위임 ──
groupsEl.addEventListener('click', (e) => {
  if (e.target.closest('.selbox')) return; // 선택 체크박스는 change 핸들러가 처리
  const card = e.target.closest('.card');
  if (!card) return;
  const id = card.dataset.id;
  const r = recordings.find((x) => x.id === id);
  if (!r || busy.has(id)) return;
  if (e.target.closest('[data-title]')) {
    startRename(e.target.closest('[data-title]'), id);
  } else if (e.target.closest('[data-play]')) {
    play(id);
  } else if (e.target.closest('[data-download]')) {
    download(id);
  } else if (e.target.closest('[data-download-menu]')) {
    openMenu(e.target.closest('[data-download-menu]'), downloadOptions(r));
  } else if (e.target.closest('[data-more]')) {
    openMenu(e.target.closest('[data-more]'), moreOptions(r, card));
  }
});

groupsEl.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.thumb')) {
    e.preventDefault();
    play(e.target.closest('.card')?.dataset.id);
  }
});

$('filters').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  filter = chip.dataset.filter;
  [...e.currentTarget.children].forEach((c) => c.classList.toggle('active', c === chip));
  render();
});

$('views').addEventListener('click', (e) => {
  const btn = e.target.closest('.view-btn');
  if (!btn || btn.dataset.view === view) return;
  view = btn.dataset.view;
  writePref('view', view);
  render();
});

searchEl.addEventListener('input', () => {
  searchText = searchEl.value;
  render();
});
$('feedbackLink').addEventListener('click', (e) => {
  e.preventDefault(); // 버전·환경 정보가 담긴 초안으로 연다(href 는 주소 복사용)
  openFeedback();
});

$('clearSearch').addEventListener('click', () => {
  searchEl.value = '';
  searchText = '';
  filter = 'all';
  document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c.dataset.filter === 'all'));
  render();
  searchEl.focus();
});

groupsEl.addEventListener('change', (e) => {
  const cb = e.target.closest('[data-select]');
  const card = e.target.closest('.card');
  if (!cb || !card) return;
  const id = card.dataset.id;
  if (cb.checked) selected.add(id);
  else selected.delete(id);
  card.classList.toggle('selected', cb.checked);
  updateBulk();
});

selectAllEl.addEventListener('change', () => {
  const list = currentList();
  if (selectAllEl.checked) list.forEach((r) => selected.add(r.id));
  else list.forEach((r) => selected.delete(r.id));
  render();
});

$('bulkDelete').addEventListener('click', () => softDelete([...selected]));
$('bulkShrink').addEventListener('click', () => shrinkToAudio([...selected]));
$('bulkClear').addEventListener('click', () => {
  selected.clear();
  render();
});
$('bulkDownload').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  for (const id of [...selected]) {
    await download(id);
    await sleep(500); // 브라우저가 다중 다운로드를 안정적으로 처리하도록 간격
  }
  btn.disabled = false;
});

modal.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) closeModal();
});

// 키보드: / 검색, Esc 닫기, 재생 중 Space·←→·J/L
document.addEventListener('keydown', (e) => {
  const typing = e.target.closest?.('input, textarea, [contenteditable]');
  if (e.key === 'Escape') {
    if (!menuEl.hidden) {
      const a = menuAnchor;
      closeMenu();
      a?.focus();
    } else if (!modal.hidden && !$('confirm').open) closeModal();
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (modal.hidden) {
    if (e.key === '/') {
      e.preventDefault();
      searchEl.focus();
    }
    return;
  }
  const m = media();
  if (!m) return;
  const onMedia = e.target === m; // 포커스된 미디어 요소는 Space/화살표를 자체 처리
  if ((e.key === ' ' || e.key === 'k') && !onMedia) {
    if (e.key === ' ' && e.target.closest?.('button')) return; // 버튼 위의 Space 는 그 버튼 클릭
    e.preventDefault();
    m.paused ? m.play() : m.pause();
  } else if (e.key === 'ArrowLeft' && !onMedia) skip(-5);
  else if (e.key === 'ArrowRight' && !onMedia) skip(5);
  else if (e.key === 'j') skip(-10);
  else if (e.key === 'l') skip(10);
});

// 다른 탭에서 녹화 상태가 바뀌면 진행 카드/목록 갱신
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== MSG.STATE_CHANGED) return;
  const wasLive = !!liveSession;
  liveSession = msg.data || null;
  renderLive();
  if (wasLive && !liveSession) refresh();
});

// ── 초기화 ──
async function refresh() {
  await loadRecordings();
  render();
  renderUsage();
  ensureThumbs();
}

(async () => {
  const { state } = (await send(MSG.GET_STATE)) || {};
  liveSession = state?.recordingId ? state : null;
  renderLive();
  const all = await loadRecordings();
  await recoverInterrupted(all);
  await purgeSoftDeleted(all);
  await loadRecordings();
  render();
  renderUsage();
  ensureThumbs();
  if (navigator.storage?.persist) navigator.storage.persisted().then((p) => p || navigator.storage.persist());

  // 팝업의 "Play recording"/최근 목록에서 넘어온 경우 바로 재생
  const m = location.hash.match(/^#play=(.+)$/);
  if (m) {
    history.replaceState(null, '', location.pathname);
    play(decodeURIComponent(m[1]));
  }
})();
