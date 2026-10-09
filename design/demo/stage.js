// Demo timeline for the store promo video. Drives the real popup / library / indicator.
// Only the recording itself is simulated (tabCapture can't run under automation):
// the session is written to storage.session and broadcast exactly like the service worker does.

import * as db from '../../src/lib/db.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cursor = $('cursor');
const ripple = $('ripple');
let cx = 760;
let cy = 520;
cursor.style.transform = `translate(${cx}px, ${cy}px)`;
// When recorded (?record), the cursor is not painted here: its moves and clicks are logged and
// scripts/demo-video.py draws it onto every output frame, so dropped capture frames can't make it jump.
const RECORDING = new URLSearchParams(location.search).has('record');
const EASE = [0.45, 0.05, 0.25, 1];
window.__cursorLog = { start: [cx, cy], moves: [], clicks: [], ease: EASE };
if (RECORDING) {
  cursor.style.display = 'none';
  ripple.style.display = 'none';
}

// ── data ──
function callThumb() {
  const c = document.createElement('canvas');
  c.width = 480;
  c.height = 270;
  const g = c.getContext('2d');
  g.fillStyle = '#1d1f22';
  g.fillRect(0, 0, 480, 270);
  g.fillStyle = '#f6f4ef';
  g.beginPath();
  g.roundRect(8, 8, 360, 254, 8);
  g.fill();
  g.fillStyle = '#24211c';
  g.font = '700 20px -apple-system, sans-serif';
  g.fillText('Activation by week', 30, 52);
  const hs = [0.38, 0.46, 0.44, 0.58, 0.63, 0.71, 0.86];
  hs.forEach((h, i) => {
    g.fillStyle = i === 6 ? '#4a7c66' : '#c9c2b3';
    g.fillRect(34 + i * 46, 230 - h * 140, 34, h * 140);
  });
  const tiles = [['#3b4a44', '#5f8f78'], ['#47403a', '#a07454'], ['#3d4150', '#6a78a8']];
  tiles.forEach(([bg, face], i) => {
    g.fillStyle = bg;
    g.beginPath();
    g.roundRect(376, 8 + i * 86, 96, 82, 8);
    g.fill();
    g.fillStyle = face;
    g.beginPath();
    g.arc(424, 49 + i * 86, 16, 0, Math.PI * 2);
    g.fill();
  });
  return c.toDataURL('image/jpeg', 0.85);
}
function gridThumb(seed) {
  const c = document.createElement('canvas');
  c.width = 480;
  c.height = 270;
  const g = c.getContext('2d');
  const tiles = ['#2b2a33', '#33302a', '#29332d', '#30293a'];
  const faces = ['#9b7653', '#4f8a6d', '#6c5a9e', '#4f6f93', '#8f5a6a', '#7b8a4f'];
  for (let i = 0; i < 4; i++) {
    const x = (i % 2) * 241;
    const y = Math.floor(i / 2) * 136;
    g.fillStyle = tiles[(i + seed) % 4];
    g.fillRect(x, y, 239, 134);
    g.fillStyle = faces[(i * 2 + seed) % faces.length];
    g.beginPath();
    g.arc(x + 120, y + 67, 26, 0, Math.PI * 2);
    g.fill();
  }
  return c.toDataURL('image/jpeg', 0.85);
}

async function seed() {
  for (const r of await db.listRecordings()) await db.deleteRecording(r.id);
  const now = new Date();
  now.setHours(10, 30, 0, 0);
  const t = now.getTime();
  const H = 3600e3;
  const D = 86400e3;
  const specs = [
    ['Design review: onboarding v2', t - 1.5 * H, 'audio', 1263, true],
    ['Customer interview with Dana', t - 3 * H, 'video', 1992, true],
    ['Sprint retro', t - D - 2 * H, 'video', 1544, true],
    ['Company all-hands', t - D - 5 * H, 'audio', 3612, false],
    ['Hiring interview: frontend', t - D - 7 * H, 'video', 2711, true],
  ];
  let i = 0;
  for (const [title, createdAt, kind, duration, hasMic] of specs) {
    await db.createRecording({
      id: `rec_demo_${i}`,
      title,
      createdAt,
      duration,
      durationMs: duration * 1000,
      size: Math.round((duration * (kind === 'video' ? 1064000 : 64000)) / 8),
      mimeType: kind === 'video' ? 'video/webm;codecs=vp9,opus' : 'audio/webm;codecs=opus',
      kind,
      status: 'complete',
      hasMic,
      thumb: kind === 'video' ? gridThumb(i) : undefined,
    });
    i++;
  }
  await chrome.storage.session.remove('session');
  await chrome.storage.local.set({ settings: { mode: 'video', includeMic: true, quality: 'medium' }, micGranted: true });
}

// ── cursor ──
function rectOf(el) {
  let r = el.getBoundingClientRect();
  let x = r.left;
  let y = r.top;
  let win = el.ownerDocument.defaultView;
  while (win.frameElement) {
    const fr = win.frameElement.getBoundingClientRect();
    x += fr.left;
    y += fr.top;
    win = win.parent;
  }
  return { x, y, w: r.width, h: r.height };
}
async function moveTo(el, { dx = 0.5, dy = 0.5, ms } = {}) {
  const r = rectOf(el);
  const tx = r.x + r.w * dx - 5;
  const ty = r.y + r.h * dy - 3;
  const dist = Math.hypot(tx - cx, ty - cy);
  const dur = ms ?? Math.min(1100, 380 + dist * 0.9);
  window.__cursorLog.moves.push({ t: Date.now(), dur, from: [cx, cy], to: [tx, ty] });
  if (RECORDING) await sleep(dur);
  else
    await cursor.animate(
      [{ transform: `translate(${cx}px, ${cy}px)` }, { transform: `translate(${tx}px, ${ty}px)` }],
      { duration: dur, easing: `cubic-bezier(${EASE})`, fill: 'forwards' },
    ).finished;
  cx = tx;
  cy = ty;
}
async function click() {
  window.__cursorLog.clicks.push({ t: Date.now(), at: [cx, cy] });
  if (RECORDING) return sleep(180);
  ripple.style.left = `${cx + 5}px`;
  ripple.style.top = `${cy + 3}px`;
  ripple.animate(
    [
      { opacity: 0.9, transform: 'scale(.4)' },
      { opacity: 0, transform: 'scale(1.3)' },
    ],
    { duration: 420, easing: 'ease-out' },
  );
  await cursor.animate([{ scale: 1 }, { scale: 0.86 }, { scale: 1 }], { duration: 180, composite: 'add' }).finished.catch(() => {});
}

// ── caption / cards ──
async function caption(text) {
  const el = $('captionText');
  if (el.textContent) {
    el.classList.add('out');
    await sleep(250);
  }
  el.textContent = text;
  el.classList.remove('out');
}

// ── popup ──
const popup = $('popup');
const popupFrame = $('popupFrame');
const pdoc = () => popupFrame.contentDocument;
async function openPopup() {
  $('extIcon').classList.add('pressed');
  popupFrame.style.height = '0px';
  popupFrame.src = '../../src/popup/popup.html?' + Date.now();
  await new Promise((r) => (popupFrame.onload = r));
  await sleep(350); // popup.js reads state and recent recordings
  // The stage itself isn't a recordable tab, so present the call tab as the target.
  const d = pdoc();
  const info = d.getElementById('tabInfo');
  if (info) {
    info.className = 'target ok';
    d.getElementById('targetMark').hidden = true;
    const icon = d.getElementById('targetIcon');
    icon.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="#4a7c66"/><rect x="4" y="4" width="8" height="8" rx="2" fill="#e8f1ec"/></svg>');
    icon.hidden = false;
    d.getElementById('targetText').textContent = 'Weekly product sync';
    d.getElementById('startBtn').disabled = false;
  }
  popup.hidden = false; // measure only once laid out
  const main = pdoc().querySelector('main');
  new ResizeObserver(fitPopup).observe(main);
  fitPopup();
}
// Like Chrome, cap the bubble at the space available and let the page scroll inside it.
function fitPopup() {
  const max = $('window').getBoundingClientRect().bottom - popup.getBoundingClientRect().top - 10;
  popupFrame.style.height = Math.min(max, pdoc().querySelector('main').scrollHeight) + 'px';
}
function closePopup() {
  popup.hidden = true;
  $('extIcon').classList.remove('pressed');
}

// ── simulated recording ──
let session = null;
let levelTimer = null;
const broadcast = (data) => chrome.runtime.sendMessage({ target: 'ui', type: 'STATE_CHANGED', data }).catch(() => {});
async function startRecording() {
  session = {
    recordingId: 'rec_demo_live',
    tabId: 1,
    title: 'Weekly product sync',
    mode: 'video',
    includeMic: true,
    quality: 'medium',
    kind: 'video',
    startedAt: Date.now() - 2000,
    paused: false,
    pausedAt: null,
    pausedAccum: 0,
  };
  await chrome.storage.session.set({ session });
  broadcast(session);
  $('badge').hidden = false;
  let size = 260_000;
  let phase = 0;
  levelTimer = setInterval(() => {
    phase += 0.35;
    const speech = 0.55 + 0.25 * Math.sin(phase) + 0.18 * Math.sin(phase * 2.7 + 1) + (Math.random() - 0.5) * 0.12;
    size += 133_000 * 0.2 * (1 + Math.random() * 0.2); // ≈ Standard 720p
    chrome.runtime
      .sendMessage({ target: 'ui', type: 'LEVEL', data: { v: Math.max(0.05, Math.min(0.95, speech)), size } })
      .catch(() => {});
  }, 200);
}
async function stopRecording() {
  clearInterval(levelTimer);
  const meta = { id: 'rec_demo_new', title: session.title, duration: Math.round((Date.now() - session.startedAt) / 1000) };
  await db.createRecording({
    ...meta,
    createdAt: new Date().setHours(10, 42, 0, 0), // matches the clock on the call
    durationMs: meta.duration * 1000,
    size: Math.round(2843 * 1064000 / 8),
    duration: 2843, // the library shows the full meeting it stands for
    mimeType: 'video/webm;codecs=vp9,opus',
    kind: 'video',
    status: 'complete',
    hasMic: true,
    thumb: callThumb(),
  });
  session = null;
  await chrome.storage.session.remove('session');
  broadcast(null);
  $('badge').hidden = true;
  // Show the popup's saved state for this recording (what renderSaved displays).
  await sleep(60);
  const d = pdoc();
  d.getElementById('setup').hidden = true;
  d.getElementById('recording').hidden = true;
  d.getElementById('saved').hidden = false;
  d.getElementById('savedTitle').textContent = 'Weekly product sync';
  d.getElementById('savedDur').textContent = '47:23';
  d.getElementById('savedSize').textContent = '378 MB';
  fitPopup();
}

// ── library ──
const lib = $('library');
const ldoc = () => lib.contentDocument;
async function showLibrary() {
  lib.src = '../../src/library/library.html';
  await new Promise((r) => (lib.onload = r));
  await sleep(600);
  ldoc().getElementById('usage').style.visibility = 'hidden'; // real usage ≠ demo sizes
  $('tabCall').classList.remove('active');
  $('tabLib').hidden = false;
  $('tabLib').classList.add('active');
  $('url').textContent = 'chrome-extension://tab-recorder/library.html';
  $('call').hidden = true;
  lib.hidden = false;
}
function libToast(text) {
  const t = ldoc().createElement('div');
  t.className = 'toast';
  t.innerHTML = '<span class="toast-text"></span>';
  t.firstChild.textContent = text;
  ldoc().getElementById('toasts').appendChild(t);
  return t;
}

// ── timeline ──
async function run() {
  await seed();
  const card = $('card');
  await sleep(2600);
  card.classList.add('out');
  await sleep(500);

  await caption('Open the call you want to record');
  await sleep(700);
  await moveTo($('extIcon'));
  await click();
  await openPopup();
  await sleep(700);

  await caption('Each quality shows how much space an hour takes');
  const opts = pdoc().querySelectorAll('.qopt');
  await moveTo(opts[0], { dx: 0.3 });
  await sleep(500);
  await moveTo(opts[2], { dx: 0.3 });
  await sleep(500);
  await moveTo(opts[1], { dx: 0.3 });
  await click();
  opts[1].click();
  await sleep(500);

  await caption('Start recording in one click');
  await moveTo(pdoc().getElementById('startBtn'));
  await click();
  await startRecording();
  await sleep(450);
  closePopup();

  await caption('A small timer stays on the call');
  const host = $('call').contentDocument.body.lastElementChild;
  await sleep(400);
  await moveTo(host, { dx: 0.35, ms: 900 });
  await sleep(2200);

  await caption('See the sound being captured');
  await moveTo($('extIcon'));
  await click();
  await openPopup();
  await sleep(2600);

  await caption('Changed your mind? Discard it and nothing is kept');
  await moveTo(pdoc().getElementById('discardBtn'));
  await sleep(1800);

  await caption('Or stop, and it is saved to your library');
  await moveTo(pdoc().getElementById('stopBtn'));
  await click();
  await stopRecording();
  await sleep(1400);
  await moveTo(pdoc().getElementById('savedPlay'));
  await click();
  await sleep(200);
  closePopup();
  await showLibrary();

  await caption('Every recording, grouped by day');
  await sleep(1600);
  const first = ldoc().querySelector('.card');
  await moveTo(first.querySelector('[data-download-menu]'));
  await click();
  first.querySelector('[data-download-menu]').click();
  await sleep(300);

  await caption('Download just the audio, a small file for notes');
  const items = ldoc().querySelectorAll('#menu .menu-item');
  await moveTo(items[0], { dx: 0.3 });
  await sleep(500);
  await moveTo(items[1], { dx: 0.3 });
  await sleep(700);
  await click();
  ldoc().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const toast = libToast('Audio saved, 22 MB');
  await sleep(2200);
  toast.remove();

  await caption('Free up space by keeping only the audio');
  const more = first.querySelector('[data-more]');
  await moveTo(more);
  await click();
  more.click();
  await sleep(300);
  const keep = [...ldoc().querySelectorAll('#menu .menu-item')].find((b) => b.textContent.includes('Keep audio only'));
  await moveTo(keep, { dx: 0.3 });
  await sleep(1900);
  ldoc().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

  await caption('Switch to a compact list');
  const listBtn = ldoc().querySelector('[data-view="list"]');
  await moveTo(listBtn);
  await click();
  listBtn.click();
  await sleep(2200);

  $('cardLine').textContent = 'Every recording stays on your computer. Nothing is uploaded.';
  card.classList.remove('out');
  await sleep(3200);
  window.__done = true;
}

window.__start = run;
