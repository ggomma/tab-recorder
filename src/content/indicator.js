// 녹화 대상 탭에 떠 있는 녹화 인디케이터.
// 녹화 시작 시 서비스 워커가 scripting.executeScript 로 주입한다(사이트 무관).
// 상태는 서비스 워커가 소유하므로 여기서는 조회/표시와 정지 버튼만 담당한다.
// (콘텐츠 스크립트는 ES 모듈 import를 쓸 수 없어 상수를 인라인한다.)

(function () {
  // 녹화를 재시작하면 executeScript 가 다시 실행되므로 중복 주입을 막는다.
  if (window.__tabRecorderIndicator) return;
  window.__tabRecorderIndicator = true;

  const SW = 'service-worker';
  const T = { STATE_CHANGED: 'STATE_CHANGED', GET_STATE: 'GET_STATE', STOP: 'STOP', PAUSE: 'PAUSE', RESUME: 'RESUME', DISCARD: 'DISCARD' };

  let host = null;
  let shadow = null;
  let timerEl = null;
  let stateEl = null;
  let pauseBtn = null;
  let iv = null;
  let session = null;

  function elapsed(s) {
    if (!s || !s.startedAt) return 0;
    const end = s.paused && s.pausedAt ? s.pausedAt : Date.now();
    return Math.max(0, Math.floor((end - s.startedAt - (s.pausedAccum || 0)) / 1000));
  }
  function fmt(sec) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return (h ? `${h}:` : '') + `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function ensureUI() {
    if (host) return;
    host = document.createElement('div');
    // all:initial 을 먼저 두어 Meet 페이지 스타일 상속을 차단한 뒤 위치 지정.
    host.style.cssText =
      'all:initial;position:fixed;right:20px;bottom:20px;z-index:2147483647;';
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        .pill{display:flex;align-items:center;gap:9px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Apple SD Gothic Neo","Malgun Gothic",sans-serif;
          background:rgba(255,255,255,.96);color:#211e19;border:1px solid #ddd9d0;border-radius:999px;
          padding:8px 9px 8px 14px;box-shadow:0 10px 28px rgba(33,30,25,.28);
          cursor:grab;user-select:none;backdrop-filter:blur(6px);}
        .pill:active{cursor:grabbing;}
        .dot{width:9px;height:9px;border-radius:50%;background:#e03e43;box-shadow:0 0 7px rgba(224,62,67,.6);animation:p 1.6s ease-in-out infinite;}
        .dot.paused{animation:none;background:#c08a13;box-shadow:none;}
        @keyframes p{50%{opacity:.35}}
        @media (prefers-reduced-motion: reduce){.dot{animation:none}}
        .t{font-family:"SF Mono",ui-monospace,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums;font-weight:600;font-size:13px;min-width:46px;}
        .lbl{font-size:10px;font-weight:800;letter-spacing:.12em;color:#9b9488;margin-left:-3px;}
        button{border:none;cursor:pointer;font-weight:700;border-radius:999px;font-size:11.5px;padding:6px 11px;font-family:inherit;}
        .pause{background:#f4f3ef;color:#211e19;border:1px solid #ddd9d0;}
        .stop{background:#211e19;color:#fff;}
        button:hover{filter:brightness(1.05);}
        .stop:hover{filter:brightness(1.25);}
        .discard{background:none;color:#9b9488;padding:6px 8px;display:inline-flex;align-items:center;gap:5px;}
        .discard svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;}
        .discard:hover{color:#a3282d;background:rgba(224,62,67,.08);}
        .discard.arm{background:#e03e43;color:#fff;}
        .discard.arm:hover{background:#c93338;color:#fff;}
        .discard .dl{display:none;}
        .discard.arm .dl{display:inline;}
      </style>
      <div class="pill">
        <span class="dot" id="dot"></span>
        <span class="t" id="t">00:00</span>
        <span class="lbl" id="lbl">REC</span>
        <button class="pause" id="pause">Pause</button>
        <button class="stop" id="stop">Save</button>
        <button class="discard" id="discard" title="Discard this recording" aria-label="Discard this recording">
          <svg viewBox="0 0 16 16"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/></svg><span class="dl">Discard?</span>
        </button>
      </div>`;
    (document.body || document.documentElement).appendChild(host);
    timerEl = shadow.getElementById('t');
    stateEl = shadow.getElementById('lbl');
    pauseBtn = shadow.getElementById('pause');
    const dot = shadow.getElementById('dot');

    pauseBtn.addEventListener('click', () => {
      chrome.runtime.sendMessage({ target: SW, type: session?.paused ? T.RESUME : T.PAUSE }).catch(() => {});
    });
    shadow.getElementById('stop').addEventListener('click', () => {
      chrome.runtime.sendMessage({ target: SW, type: T.STOP }).catch(() => {});
    });
    // 폐기는 두 번 눌러야 실행 — 첫 클릭은 버튼을 "Discard?"로 바꾸고 3초 뒤 원래대로
    const discardBtn = shadow.getElementById('discard');
    let armTimer = null;
    discardBtn.addEventListener('click', () => {
      if (!discardBtn.classList.contains('arm')) {
        discardBtn.classList.add('arm');
        clearTimeout(armTimer);
        armTimer = setTimeout(() => discardBtn.classList.remove('arm'), 3000);
        return;
      }
      clearTimeout(armTimer);
      discardBtn.classList.remove('arm');
      chrome.runtime.sendMessage({ target: SW, type: T.DISCARD }).catch(() => {});
    });
    // 인디케이터가 숨겨질 때(녹화 종료) 무장 상태를 풀어, 다음 녹화를 한 번에 폐기하지 않게
    ensureUI._disarm = () => {
      clearTimeout(armTimer);
      discardBtn.classList.remove('arm');
    };
    enableDrag(shadow.querySelector('.pill'));
    restorePosition();
    ensureUI._dot = dot;
  }

  function restorePosition() {
    chrome.storage.local.get('indicatorPos').then(({ indicatorPos }) => {
      if (!indicatorPos || !host) return;
      // 더 작은 화면으로 옮겨온 경우에도 화면 안에 들어오도록 클램프
      const w = host.offsetWidth || 200;
      const h = host.offsetHeight || 44;
      host.style.left = Math.max(0, Math.min(window.innerWidth - w, indicatorPos.left)) + 'px';
      host.style.top = Math.max(0, Math.min(window.innerHeight - h, indicatorPos.top)) + 'px';
      host.style.right = 'auto';
      host.style.bottom = 'auto';
    });
  }

  function enableDrag(pill) {
    let dragging = false;
    let sx = 0;
    let sy = 0;
    let ox = 0;
    let oy = 0;
    pill.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return; // 버튼(아이콘 포함) 클릭은 드래그로 취급하지 않음
      const rect = host.getBoundingClientRect();
      ox = rect.left;
      oy = rect.top;
      host.style.left = ox + 'px';
      host.style.top = oy + 'px';
      host.style.right = 'auto';
      host.style.bottom = 'auto';
      sx = e.clientX;
      sy = e.clientY;
      dragging = true;
      try {
        pill.setPointerCapture(e.pointerId);
      } catch {}
      e.preventDefault();
    });
    pill.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const w = host.offsetWidth;
      const h = host.offsetHeight;
      host.style.left = Math.max(0, Math.min(window.innerWidth - w, ox + e.clientX - sx)) + 'px';
      host.style.top = Math.max(0, Math.min(window.innerHeight - h, oy + e.clientY - sy)) + 'px';
    });
    const end = (e) => {
      if (!dragging) return;
      dragging = false;
      try {
        pill.releasePointerCapture(e.pointerId);
      } catch {}
      chrome.storage.local.set({
        indicatorPos: { left: parseInt(host.style.left, 10) || 0, top: parseInt(host.style.top, 10) || 0 },
      });
    };
    pill.addEventListener('pointerup', end);
    pill.addEventListener('pointercancel', end);
  }

  function tick() {
    if (!session) return;
    timerEl.textContent = fmt(elapsed(session));
  }

  function render() {
    if (session && session.recordingId) {
      ensureUI();
      host.style.display = '';
      const dot = ensureUI._dot;
      dot.classList.toggle('paused', !!session.paused);
      stateEl.textContent = session.paused ? 'PAUSE' : 'REC';
      pauseBtn.textContent = session.paused ? 'Resume' : 'Pause';
      tick();
      clearInterval(iv);
      if (!session.paused) iv = setInterval(tick, 500);
    } else {
      clearInterval(iv);
      ensureUI._disarm?.();
      if (host) host.style.display = 'none';
    }
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === T.STATE_CHANGED) {
      session = msg.data;
      render();
    }
  });

  chrome.runtime
    .sendMessage({ target: SW, type: T.GET_STATE })
    .then((r) => {
      session = r?.state || null;
      render();
    })
    .catch(() => {});
})();
