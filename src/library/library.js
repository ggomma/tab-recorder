// 보관함 — 저장된 녹화 목록/재생/이름변경/다운로드/삭제.
// 날짜별 그룹, 영상 썸네일 자동 생성, 배속 재생을 포함한다.

import * as db from '../lib/db.js';
import { MSG, TARGET } from '../lib/messaging.js';

const $ = (id) => document.getElementById(id);
const groupsEl = $('groups');
const emptyEl = $('empty');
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
const bulkDownloadEl = $('bulkDownload');
const bulkDeleteEl = $('bulkDelete');

let recordings = [];
let filter = 'all';
let searchText = '';
let playingUrl = null;
let playingId = null;
let playSeq = 0;
const selected = new Set();
const thumbTried = new Set(); // 이번 세션에 실패한 썸네일은 재시도하지 않음
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const send = (type, data) =>
  chrome.runtime.sendMessage({ target: TARGET.SW, type, data }).catch(() => null);

// ── 포맷 ──
function fmtSize(b = 0) {
  if (b >= 1e9) return (b / 1e9).toFixed(1) + ' GB';
  if (b >= 1e6) return (b / 1e6).toFixed(0) + ' MB';
  return Math.max(1, Math.round(b / 1e3)) + ' KB';
}
function fmtDur(s = 0) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return (h ? `${h}:` : '') + `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function fmtTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getHours() % 12 || 12}:${p(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}
function fmtDate(ts) {
  const d = new Date(ts);
  return `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}, ${d.getFullYear()} · ${fmtTime(ts)}`;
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
  usageEl.innerHTML = `Storage ${fmtSize(usage)} of ${fmtSize(quota)}
    <div class="bar"><span style="width:${pct}%"></span></div>`;
}

// ── 크래시 복구: 활성 세션이 아닌 'recording' 상태를 정리 ──
async function recoverInterrupted() {
  const { state } = (await send(MSG.GET_STATE)) || {};
  const activeId = state?.recordingId;
  for (const r of recordings) {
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

// ── 렌더 ──
function cardHTML(r) {
  const isVideo = r.kind === 'video';
  const interrupted = r.status === 'interrupted';
  const thumbInner = isVideo
    ? (r.thumb ? `<img src="${r.thumb}" alt="" />` : '<span class="glyph">🎬</span>') +
      `<span class="tag dur">${fmtDur(r.duration)}</span>`
    : `<span class="tc">${fmtDur(r.duration)}</span><span class="tc-sub">AUDIO</span>`;
  return `
    <article class="card${selected.has(r.id) ? ' selected' : ''}" data-id="${r.id}">
      <div class="thumb${isVideo ? '' : ' audio'}" data-play tabindex="0">
        ${thumbInner}
        <div class="badges">
          ${r.hasMic ? '<span class="tag">🎙 Mic</span>' : ''}
          ${interrupted ? '<span class="tag interrupted">Recovered</span>' : ''}
        </div>
        <label class="selbox"><input type="checkbox" data-select ${selected.has(r.id) ? 'checked' : ''} /></label>
        <div class="play"><span>▶</span></div>
      </div>
      <div class="body">
        <h3 class="title" data-title title="Click to rename">${escapeHTML(r.title || 'Meet recording')}</h3>
        <div class="meta">${fmtTime(r.createdAt)} · ${fmtSize(r.size)}</div>
        <div class="row">
          <button class="abtn play-btn" data-play type="button">Play</button>
          <button class="abtn" data-download type="button">Download</button>
          <button class="abtn del" data-delete type="button" aria-label="Delete">Delete</button>
        </div>
      </div>
    </article>`;
}

function escapeHTML(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function currentList() {
  const q = searchText.trim().toLowerCase();
  return recordings.filter(
    (r) =>
      (filter === 'all' || r.kind === filter) &&
      (!q || (r.title || 'Meet recording').toLowerCase().includes(q)),
  );
}

function render() {
  for (const id of [...selected]) {
    if (!recordings.some((r) => r.id === id)) selected.delete(id); // 사라진 선택 정리
  }
  const list = currentList();
  const totalSize = recordings.reduce((a, r) => a + (r.size || 0), 0);
  statsEl.textContent = recordings.length
    ? `${recordings.length} recording${recordings.length === 1 ? '' : 's'} · ${fmtSize(totalSize)}`
    : '';
  emptyEl.hidden = recordings.length > 0;
  bulkbar.hidden = selected.size === 0; // 카드에 마우스를 올려 체크하면 나타난다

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
  selCountEl.textContent = `${n} selected`;
  bulkDownloadEl.disabled = n === 0;
  bulkDeleteEl.disabled = n === 0;
  selectAllEl.checked = list.length > 0 && list.every((r) => selected.has(r.id));
  document.body.classList.toggle('selecting', n > 0);
}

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
  const token = ++playSeq;
  playingId = id;
  modalTitle.textContent = r.title || 'Meet recording';
  modalMeta.textContent = `${fmtDate(r.createdAt)} · ${fmtDur(r.duration)} · ${fmtSize(r.size)}`;
  player.innerHTML = '<div class="loading">Loading…</div>';
  setSpeed(1);
  modal.hidden = false;
  const blob = await db.getRecordingBlob(id);
  if (token !== playSeq || modal.hidden) return; // 로딩 중 닫혔거나 다른 재생으로 대체됨
  if (!blob) {
    player.innerHTML = '<div class="loading">Can\'t play this recording — the file may be damaged.</div>';
    return;
  }
  if (playingUrl) URL.revokeObjectURL(playingUrl);
  playingUrl = URL.createObjectURL(blob);
  player.innerHTML =
    r.kind === 'video'
      ? `<video src="${playingUrl}" controls autoplay></video>`
      : `<audio src="${playingUrl}" controls autoplay></audio>`;
  // 헤더에 Duration 주입이 안 된 파일(구버전/패치 실패)은 길이가 Infinity 로 잡혀
  // 시크바가 동작하지 않는다 — 끝까지 시크했다 돌아와 길이를 확정시키는 표준 우회.
  const el = player.firstElementChild;
  el.addEventListener(
    'loadedmetadata',
    () => {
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

function setSpeed(rate) {
  [...speedEl.children].forEach((b) => b.classList.toggle('active', Number(b.dataset.rate) === rate));
  const media = player.querySelector('video, audio');
  if (media) media.playbackRate = rate;
}

speedEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-rate]');
  if (btn) setSpeed(Number(btn.dataset.rate));
});

modalDownload.addEventListener('click', () => {
  if (playingId) download(playingId);
});

function closeModal() {
  playSeq++; // 진행 중이던 로딩 무효화
  playingId = null;
  modal.hidden = true;
  player.innerHTML = '';
  if (playingUrl) {
    URL.revokeObjectURL(playingUrl);
    playingUrl = null;
  }
}

async function download(id) {
  const r = recordings.find((x) => x.id === id);
  if (!r) return;
  const blob = await db.getRecordingBlob(id);
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName(r.title)}_${fileStamp(r.createdAt)}.webm`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function remove(id) {
  const r = recordings.find((x) => x.id === id);
  if (!r) return;
  if (!confirm(`Delete "${r.title || 'Meet recording'}"? This can't be undone.`)) return;
  await db.deleteRecording(id);
  recordings = recordings.filter((x) => x.id !== id);
  render();
  renderUsage();
}

function startRename(el, id) {
  if (el.getAttribute('contenteditable') === 'true') return; // 편집 중 재진입 방지(캐럿/리스너 중복)
  el.setAttribute('contenteditable', 'true');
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
    const next = el.textContent.trim();
    if (commit && next && r && next !== r.title) {
      r.title = next;
      await db.updateRecording(id, { title: next });
    } else {
      el.textContent = r?.title || 'Meet recording';
    }
  };
  const onBlur = () => finish(true);
  const onKey = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      el.blur();
    } else if (e.key === 'Escape') {
      finish(false);
    }
  };
  el.addEventListener('blur', onBlur);
  el.addEventListener('keydown', onKey);
}

// ── 이벤트 위임 ──
groupsEl.addEventListener('click', (e) => {
  if (e.target.closest('.selbox')) return; // 선택 체크박스는 change 핸들러가 처리
  const card = e.target.closest('.card');
  if (!card) return;
  const id = card.dataset.id;
  if (e.target.closest('[data-title]')) {
    startRename(e.target.closest('[data-title]'), id);
  } else if (e.target.closest('[data-play]')) {
    play(id);
  } else if (e.target.closest('[data-download]')) {
    download(id);
  } else if (e.target.closest('[data-delete]')) {
    remove(id);
  }
});

groupsEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('.thumb')) {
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

searchEl.addEventListener('input', () => {
  searchText = searchEl.value;
  render();
});

groupsEl.addEventListener('change', (e) => {
  const cb = e.target.closest('[data-select]');
  const card = e.target.closest('.card');
  if (!cb || !card) return;
  const id = card.dataset.id;
  if (cb.checked) selected.add(id);
  else selected.delete(id);
  card.classList.toggle('selected', cb.checked);
  bulkbar.hidden = selected.size === 0;
  updateBulk();
});

selectAllEl.addEventListener('change', () => {
  const list = currentList();
  if (selectAllEl.checked) list.forEach((r) => selected.add(r.id));
  else list.forEach((r) => selected.delete(r.id));
  render();
});

bulkDeleteEl.addEventListener('click', async () => {
  if (!selected.size) return;
  if (!confirm(`Delete ${selected.size} recording${selected.size === 1 ? '' : 's'}? This can't be undone.`)) return;
  for (const id of [...selected]) await db.deleteRecording(id);
  recordings = recordings.filter((r) => !selected.has(r.id));
  selected.clear();
  render();
  renderUsage();
});

bulkDownloadEl.addEventListener('click', async () => {
  bulkDownloadEl.disabled = true;
  for (const id of [...selected]) {
    await download(id);
    await sleep(500); // 브라우저가 다중 다운로드를 안정적으로 처리하도록 간격
  }
  updateBulk();
});

modal.addEventListener('click', (e) => {
  if (e.target.hasAttribute('data-close')) closeModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !modal.hidden) closeModal();
});

// 다른 탭에서 녹화가 끝나면 목록 갱신
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === MSG.STATE_CHANGED && !msg.data) refresh();
});

// ── 초기화 ──
async function refresh() {
  recordings = await db.listRecordings();
  render();
  ensureThumbs();
}

(async () => {
  recordings = await db.listRecordings();
  await recoverInterrupted();
  recordings = await db.listRecordings();
  render();
  renderUsage();
  ensureThumbs();
  if (navigator.storage?.persist) navigator.storage.persisted().then((p) => p || navigator.storage.persist());
})();
