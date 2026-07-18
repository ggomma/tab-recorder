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

  // 서비스 워커 → UI/콘텐츠 브로드캐스트
  STATE_CHANGED: 'STATE_CHANGED',

  // 오프스크린 → UI 브로드캐스트 (녹음 오디오 레벨, 0~1)
  LEVEL: 'LEVEL',

  // 서비스 워커 → 오프스크린
  OFFSCREEN_START: 'OFFSCREEN_START',
  OFFSCREEN_STOP: 'OFFSCREEN_STOP',
  OFFSCREEN_PAUSE: 'OFFSCREEN_PAUSE',
  OFFSCREEN_RESUME: 'OFFSCREEN_RESUME',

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
