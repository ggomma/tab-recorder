// 확장 내부 메시지 프로토콜 상수.
// 메시지 형태: { target, type, data }
//   target: 어느 컨텍스트가 처리할지 (아래 TARGET)
//   type:   동작 (아래 MSG)
//   data:   payload

export const TARGET = {
  SW: 'service-worker',   // 백그라운드 서비스 워커
  OFFSCREEN: 'offscreen', // 오프스크린 문서(실제 녹화)
  UI: 'ui',               // 팝업 등 UI 브로드캐스트
};

export const MSG = {
  // 팝업/콘텐츠 → 서비스 워커
  GET_STATE: 'GET_STATE',
  START: 'START',
  STOP: 'STOP',
  PAUSE: 'PAUSE',
  RESUME: 'RESUME',
  DISCARD: 'DISCARD', // 녹화 중단 + 지금까지의 데이터 삭제(저장하지 않음)

  // 서비스 워커 → UI/콘텐츠 브로드캐스트
  STATE_CHANGED: 'STATE_CHANGED',

  // 오프스크린 → UI 브로드캐스트 (녹음 오디오 레벨 v: 0~1, 지금까지 기록된 크기 size: bytes)
  LEVEL: 'LEVEL',

  // 서비스 워커 → 오프스크린
  OFFSCREEN_START: 'OFFSCREEN_START',
  OFFSCREEN_STOP: 'OFFSCREEN_STOP',
  OFFSCREEN_PAUSE: 'OFFSCREEN_PAUSE',
  OFFSCREEN_RESUME: 'OFFSCREEN_RESUME',
  OFFSCREEN_DISCARD: 'OFFSCREEN_DISCARD',

  // 오프스크린 → 서비스 워커
  AUTO_STOPPED: 'AUTO_STOPPED',
  RECORDING_ERROR: 'RECORDING_ERROR',
};

// 녹화 경과 시간(초). 일시정지 누적 시간을 제외하고 계산한다.
export function elapsedSeconds(session, now = Date.now()) {
  if (!session || !session.startedAt) return 0;
  const end = session.paused && session.pausedAt ? session.pausedAt : now;
  const ms = end - session.startedAt - (session.pausedAccum || 0);
  return Math.max(0, Math.floor(ms / 1000));
}

// 화질 프리셋 — 오프스크린(인코더 설정)과 팝업(예상 용량 표시)이 공유한다.
// 회의 화면은 움직임이 적어 VP9가 낮은 비트레이트에서도 선명하다. 음성은 Opus 64kbps면 충분.
export const QUALITY = {
  high: { label: 'High', detail: '1080p', width: 1920, height: 1080, fps: 30, videoBps: 2_500_000, audioBps: 96_000 },
  medium: { label: 'Standard', detail: '720p', width: 1280, height: 720, fps: 30, videoBps: 1_000_000, audioBps: 64_000 },
  low: { label: 'Compact', detail: '720p · 15 fps', width: 1280, height: 720, fps: 15, videoBps: 450_000, audioBps: 48_000 },
};
export const AUDIO_ONLY_BPS = 64_000;

// 한 시간 녹화 시 예상 용량(bytes)
export function bytesPerHour(mode, quality) {
  const q = QUALITY[quality] || QUALITY.medium;
  const bps = mode === 'video' ? q.videoBps + q.audioBps : AUDIO_ONLY_BPS;
  return (bps / 8) * 3600;
}
