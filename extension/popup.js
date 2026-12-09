const s = document.getElementById('s');
function go(mode) {
  chrome.runtime.sendMessage({ type: 'start', mode });
  s.textContent = mode === 'area' ? 'Drag over the song on the page...' : 'Capturing...';
  setTimeout(() => window.close(), 400);
}
document.getElementById('area').onclick = () => go('area');
document.getElementById('full').onclick = () => go('full');
document.getElementById('opt').onclick = (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); };
