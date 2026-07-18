// 마이크 권한 페이지. 오프스크린 문서는 권한 프롬프트를 띄울 수 없으므로,
// 보이는 확장 페이지에서 최초 1회 getUserMedia로 권한을 확보한다.

const btn = document.getElementById('grant');
const status = document.getElementById('status');

btn.addEventListener('click', async () => {
  status.textContent = '';
  status.className = 'status';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop()); // 권한만 확보하고 즉시 해제
    await chrome.storage.local.set({ micGranted: true });
    status.textContent = 'Allowed. This tab will close in a moment — start recording again from the popup.';
    status.className = 'status ok';
    setTimeout(() => window.close(), 1800);
  } catch (e) {
    await chrome.storage.local.set({ micGranted: false });
    status.textContent =
      'Permission was denied. Click the icon left of the address bar → Site settings, allow Microphone, then try again.';
    status.className = 'status err';
  }
});
