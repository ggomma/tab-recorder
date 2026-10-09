// 피드백 메일 — 사용자의 메일 앱에 초안을 연다. 확장은 아무것도 보내지 않고,
// 사용자가 직접 확인하고 보낼 때만 전송된다(개인정보 처리방침의 "전송 없음"과 일치).

export const FEEDBACK_EMAIL = 'ggomma@gmail.com';

// 버전·브라우저·OS 정도만 — 녹화 제목이나 내용은 넣지 않는다.
function environment() {
  const version = chrome.runtime.getManifest().version;
  const ua = navigator.userAgent;
  const chromeVer = ua.match(/Chrome\/(\d+)/)?.[1];
  const os = /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : 'Unknown OS';
  return `Tab Recorder ${version}, Chrome ${chromeVer || '?'}, ${os}`;
}

// problem: 오류 메시지가 있으면 문제 신고 메일, 없으면 일반 피드백 메일
export function feedbackUrl(problem) {
  const subject = problem ? 'Tab Recorder: problem report' : 'Tab Recorder feedback';
  const body = problem
    ? `What were you doing when this happened?\n\n\n---\nError: ${problem}\n${environment()}`
    : `\n\n---\n${environment()}`;
  return `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

// 확장 페이지(팝업 포함)에서 mailto 를 여는 가장 확실한 방법은 새 탭으로 넘기는 것 —
// 크롬이 등록된 메일 핸들러(메일 앱 또는 Gmail)로 보내고 빈 탭은 스스로 닫힌다.
export function openFeedback(problem) {
  chrome.tabs.create({ url: feedbackUrl(problem) });
}
