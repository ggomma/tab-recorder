// 오프스크린 문서 — 실제 녹화 실행 컨텍스트.
// MV3 서비스 워커에는 DOM/미디어 API가 없으므로 getUserMedia·MediaRecorder를 여기서 돌린다.
//
// 흐름: 탭 스트림 획득 → (선택)마이크 → Web Audio로 오디오 믹싱(+스피커 재연결)
//       → MediaRecorder(타임슬라이스) → 청크를 IndexedDB로 스트리밍 저장.

import * as db from '../lib/db.js';
import { MSG, TARGET, QUALITY, AUDIO_ONLY_BPS } from '../lib/messaging.js';

let session = null;
// 진행 중(또는 방금 끝난) 저장 — 자동 종료 직후 들어온 폐기 요청이 저장을 기다렸다가 지우도록.
let stopping = null; // { recordingId, promise }

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== TARGET.OFFSCREEN) return;
  (async () => {
    try {
      switch (msg.type) {
        case MSG.OFFSCREEN_START:
          await start(msg.data);
          sendResponse({ ok: true });
          break;
        case MSG.OFFSCREEN_STOP:
          sendResponse({ ok: true, meta: await stop() });
          break;
        case MSG.OFFSCREEN_DISCARD:
          await discard(); // 실패하면 throw → 아래 catch 가 ok:false 로 응답
          sendResponse({ ok: true });
          break;
        case MSG.OFFSCREEN_PAUSE:
          if (session?.recorder?.state === 'recording') {
            session.recorder.pause();
            session.pausedAt = Date.now();
          }
          sendResponse({ ok: true });
          break;
        case MSG.OFFSCREEN_RESUME:
          if (session?.recorder?.state === 'paused') {
            session.recorder.resume();
            if (session.pausedAt) {
              session.pausedAccum += Date.now() - session.pausedAt;
              session.pausedAt = null;
            }
          }
          sendResponse({ ok: true });
          break;
        default:
          sendResponse({ ok: false, error: 'unknown' });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e?.message || String(e) });
    }
  })();
  return true; // 비동기 응답
});

function pickMime(candidates) {
  for (const m of candidates) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return '';
}

async function start({ streamId, recordingId, title, mode, includeMic, quality }) {
  if (session) throw new Error('Already recording.');
  stopping = null;
  const wantVideo = mode === 'video';
  const q = QUALITY[quality] || QUALITY.medium;

  // 1) 탭 스트림 (오디오는 항상, 영상은 화면 모드일 때만)
  const tabStream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: wantVideo
      ? {
          mandatory: {
            chromeMediaSource: 'tab',
            chromeMediaSourceId: streamId,
            maxWidth: q.width,
            maxHeight: q.height,
            maxFrameRate: q.fps,
          },
        }
      : false,
  });

  // 2) 마이크 (선택 · best-effort). 권한 없으면 탭 소리만으로 진행.
  let micStream = null;
  let micFailed = false;
  if (includeMic) {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      micFailed = true;
    }
  }

  // 3) 오디오 라우팅
  //    · 탭 소리는 <audio> 요소로 스피커에 패스스루(캡처하면 탭이 음소거되므로).
  //      Web Audio(destination) 패스스루는 히든 문서에서 버퍼 언더런으로
  //      "두두두" 끊김이 생겨 미디어 요소 재생으로 분리한다.
  //    · 마이크가 있을 때만 AudioContext로 탭+마이크를 믹스해 녹음하고,
  //      없으면 탭 원본 트랙을 그대로 녹음(재인코딩 경로 최소화)
  const tabAudio = tabStream.getAudioTracks();
  let monitor = null;
  if (tabAudio.length) {
    monitor = new Audio();
    monitor.srcObject = new MediaStream(tabAudio);
    monitor.play().catch(() => {});
  }
  let audioCtx = null;
  let recordedAudio = tabAudio;
  if (micStream) {
    // 캡처 스트림(48kHz)과 컨텍스트 샘플레이트가 어긋나면 믹스 과정의 리샘플링에서
    // 주기적인 클릭 노이즈가 생길 수 있어 48kHz로 고정한다.
    audioCtx = new AudioContext({ sampleRate: 48000 });
    try {
      await audioCtx.resume(); // 정책상 suspended 로 시작할 수 있으므로 명시적으로 재개
    } catch {}
    const dest = audioCtx.createMediaStreamDestination();
    if (tabAudio.length) {
      audioCtx.createMediaStreamSource(new MediaStream(tabAudio)).connect(dest);
    }
    audioCtx.createMediaStreamSource(micStream).connect(dest); // 마이크는 스피커로 내보내지 않음(하울링 방지)
    recordedAudio = dest.stream.getAudioTracks();
  }

  // 4) 합성 스트림 구성
  const tracks = [...recordedAudio];
  let mimeType;
  if (wantVideo) {
    const video = tabStream.getVideoTracks();
    // 회의 화면(슬라이드·텍스트)은 프레임보다 선명도가 중요 — 인코더에 디테일 우선 힌트
    video.forEach((t) => {
      try {
        t.contentHint = 'detail';
      } catch {}
    });
    tracks.push(...video);
    mimeType = pickMime(['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']);
  } else {
    mimeType = pickMime(['audio/webm;codecs=opus', 'audio/webm']);
  }
  const combined = new MediaStream(tracks);

  // 5) 메타 선저장 (status: recording)
  await db.createRecording({
    id: recordingId,
    title,
    createdAt: Date.now(),
    duration: 0,
    size: 0,
    mimeType,
    kind: wantVideo ? 'video' : 'audio',
    status: 'recording',
    hasMic: !!micStream,
  });

  // 6) 레코더
  const recorder = new MediaRecorder(combined, {
    mimeType,
    audioBitsPerSecond: wantVideo ? q.audioBps : AUDIO_ONLY_BPS,
    ...(wantVideo ? { videoBitsPerSecond: q.videoBps } : {}),
  });

  const s = (session = {
    recordingId,
    title,
    recorder,
    tabStream,
    micStream,
    audioCtx,
    monitor,
    pendingWrites: [],
    size: 0,
    seq: 0,
    startedAt: Date.now(),
    pausedAt: null,
    pausedAccum: 0,
    finalized: false,
    discarded: false,
  });

  startMeter(s, recordedAudio);

  // 핸들러는 전역 session 대신 이 녹화의 s 를 잡는다 — 정지/폐기 후 늦게 오는 이벤트가
  // 다음 녹화나 null 세션을 건드리지 않도록.
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0 && !s.discarded) {
      s.size += e.data.size;
      s.pendingWrites.push(db.appendChunk(recordingId, s.seq++, e.data));
    }
  };
  recorder.onerror = async (e) => {
    chrome.runtime.sendMessage({
      target: TARGET.SW,
      type: MSG.RECORDING_ERROR,
      data: { message: e?.error?.message || 'Recorder error' },
    });
    // 오류 시 세션을 확정·정리하고 SW가 상태(배지/세션/오프스크린)를 회수하도록 알린다.
    if (session === s && !s.finalized) {
      const meta = await stop();
      chrome.runtime.sendMessage({ target: TARGET.SW, type: MSG.AUTO_STOPPED, data: { meta } });
    }
  };

  // 탭이 닫히거나 캡처가 해제되면 자동 종료·저장
  const guard = wantVideo ? tabStream.getVideoTracks()[0] : tabStream.getAudioTracks()[0];
  guard?.addEventListener('ended', async () => {
    if (session === s && !s.finalized) {
      const meta = await stop();
      chrome.runtime.sendMessage({ target: TARGET.SW, type: MSG.AUTO_STOPPED, data: { meta } });
    }
  });

  recorder.start(3000); // 3초 타임슬라이스 → 청크를 즉시 저장(대용량/크래시 대비)

  if (micFailed) {
    chrome.runtime.sendMessage({
      target: TARGET.SW,
      type: MSG.RECORDING_ERROR,
      data: { code: 'mic', message: 'No microphone access — recording tab audio only.' },
    });
  }
}

// 녹음되는 오디오의 레벨(0~1)을 주기적으로 UI에 브로드캐스트.
// 팝업의 레벨 미터용 — 분석 전용 그래프라 녹음 경로에는 영향이 없다.
function startMeter(s, tracks) {
  if (!tracks.length) return;
  try {
    const ctx = s.audioCtx || (s.meterCtx = new AudioContext({ sampleRate: 48000 }));
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(new MediaStream(tracks)).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    s.meterTimer = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      // -60dB(0)~0dB(1) 로그 스케일 — 사람이 느끼는 크기와 맞춘다
      const v = Math.max(0, Math.min(1, (20 * Math.log10(rms || 1e-6) + 60) / 60));
      chrome.runtime
        .sendMessage({ target: TARGET.UI, type: MSG.LEVEL, data: { v, size: s.size } })
        .catch(() => {}); // 수신자(팝업) 없으면 무시
    }, 200);
  } catch {}
}

// 레코더를 멈추고 마지막 청크 이벤트까지 기다린다.
function haltRecorder(s) {
  return new Promise((resolve) => {
    if (s.recorder.state === 'inactive') return resolve();
    let timer;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(finish, 5000); // 안전장치: stop 이벤트가 안 와도 진행
    s.recorder.addEventListener('stop', finish, { once: true });
    try {
      s.recorder.stop();
    } catch {
      finish();
    }
  });
}

function stop() {
  if (!session || session.finalized) return stopping?.promise ?? Promise.resolve(null);
  const s = session;
  s.finalized = true;
  const promise = finalize(s);
  stopping = { recordingId: s.recordingId, promise };
  return promise;
}

async function finalize(s) {
  if (s.pausedAt) {
    s.pausedAccum += Date.now() - s.pausedAt; // 정지 상태에서 종료 시 마지막 구간 반영
    s.pausedAt = null;
  }

  await haltRecorder(s);
  await Promise.allSettled(s.pendingWrites); // 마지막 청크까지 저장 완료 보장

  const durationMs = Math.max(1000, Date.now() - s.startedAt - s.pausedAccum);
  const meta = await db.updateRecording(s.recordingId, {
    status: 'complete',
    duration: Math.round(durationMs / 1000),
    durationMs, // WebM 헤더 Duration 주입용(시크바 정상화)
    size: s.size,
  });

  cleanup(s);
  session = null;
  return meta;
}

// 녹화 폐기 — 레코더를 멈추고, 이미 진행 중인 청크 쓰기가 끝난 뒤 메타와 청크를 모두 지운다.
// (쓰기가 끝나기 전에 지우면 늦게 도착한 청크가 고아로 남는다.)
async function discard() {
  if (!session || session.finalized) {
    // 탭이 닫혀 자동 저장이 이미 시작된 경우 — 저장이 끝나길 기다렸다가 그 녹화를 지운다.
    if (stopping) {
      await stopping.promise.catch(() => {});
      await db.deleteRecording(stopping.recordingId);
    }
    return;
  }
  const s = session;
  s.finalized = true;
  await haltRecorder(s);
  s.discarded = true;
  await Promise.allSettled(s.pendingWrites);
  cleanup(s);
  session = null;
  await db.deleteRecording(s.recordingId);
}

function cleanup(s) {
  try {
    clearInterval(s.meterTimer);
  } catch {}
  try {
    s.meterCtx?.close();
  } catch {}
  try {
    if (s.monitor) {
      s.monitor.pause();
      s.monitor.srcObject = null;
    }
  } catch {}
  try {
    s.tabStream?.getTracks().forEach((t) => t.stop());
  } catch {}
  try {
    s.micStream?.getTracks().forEach((t) => t.stop());
  } catch {}
  try {
    s.audioCtx?.close();
  } catch {}
}
