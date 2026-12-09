const u = document.getElementById('u'), m = document.getElementById('m');
chrome.storage.sync.get('appUrl', (r) => { if (r.appUrl) u.value = r.appUrl; });
document.getElementById('save').onclick = async () => {
  let url;
  try { url = new URL(u.value.trim()); } catch (e) { m.textContent = 'That is not a valid address.'; return; }
  const ok = await chrome.permissions.request({ origins: [url.origin + '/*'] });
  if (!ok) { m.textContent = 'Permission was not granted, so the extension cannot send images to the app.'; return; }
  await chrome.storage.sync.set({ appUrl: url.origin + url.pathname });
  m.textContent = 'Saved.';
};
