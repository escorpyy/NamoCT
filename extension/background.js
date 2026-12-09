// Fretboard Capture - background service worker
// Flow: pick area (optional) -> scroll + capture frames -> stitch -> send to app tab.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === 'start') run(msg.mode).catch((e) => notify('Capture failed: ' + e.message));
});

function notify(text) {
  chrome.action.setBadgeText({ text: text.length < 5 ? text : '!' });
  console.log('[Fretboard Capture]', text);
  setTimeout(() => chrome.action.setBadgeText({ text: '' }), 4000);
}

async function run(mode) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('no active tab');
  const { appUrl } = await chrome.storage.sync.get('appUrl');
  if (!appUrl) { chrome.runtime.openOptionsPage(); return; }

  // 1. Choose the region (null = whole viewport) and mark the scroller.
  let pick = null;
  if (mode === 'area') {
    const r = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pageSelectArea });
    pick = r[0].result;
    if (!pick) return; // user pressed Esc
  }
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pagePrepare, args: [pick] });

  // 2. Scroll and capture.
  const frames = [];
  let guard = 0;
  while (guard++ < 60) {
    await sleep(650); // captureVisibleTab is rate limited to about 2 calls per second
    const m = (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pageMetrics })).at(0).result;
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    frames.push({ dataUrl, m });
    if (frames.length === 1 && !pick) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pageHideFixed });
    }
    const next = (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pageScrollNext })).at(0).result;
    if (!next.moved) break;
  }
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pageRestore });

  // 3. Stitch and send.
  const img = await stitch(frames);
  await sendToApp(appUrl, img, tab.title || '');
  notify('Sent');
}

async function stitch(frames) {
  const dpr = frames[0].m.dpr;
  const top0 = frames[0].m.scrollTop;
  const bitmaps = [];
  for (const f of frames) {
    const blob = await (await fetch(f.dataUrl)).blob();
    bitmaps.push(await createImageBitmap(blob));
  }
  const c = frames[0].m.crop; // css px, same for every frame
  const cw = Math.round(c.w * dpr), ch = Math.round(c.h * dpr);
  const lastTop = frames[frames.length - 1].m.scrollTop;
  const totalH = Math.round((lastTop - top0) * dpr) + ch;
  const canvas = new OffscreenCanvas(cw, totalH);
  const ctx = canvas.getContext('2d');
  frames.forEach((f, i) => {
    const y = Math.round((f.m.scrollTop - top0) * dpr);
    // later frames overdraw earlier ones; overlapping pixels are identical
    ctx.drawImage(bitmaps[i], Math.round(c.x * dpr), Math.round(c.y * dpr), cw, ch, 0, y, cw, ch);
  });
  const out = await canvas.convertToBlob({ type: 'image/png' });
  return await new Promise((res) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result);
    fr.readAsDataURL(out);
  });
}

async function sendToApp(appUrl, img, title) {
  const origin = new URL(appUrl).origin;
  const tab = await chrome.tabs.create({ url: appUrl });
  await new Promise((res) => {
    const l = (id, info) => { if (id === tab.id && info.status === 'complete') { chrome.tabs.onUpdated.removeListener(l); res(); } };
    chrome.tabs.onUpdated.addListener(l);
  });
  for (let i = 0; i < 2; i++) { // second post is a safety net; the app ignores duplicates
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      func: (img, title, origin) => window.postMessage({ fretboard: 'shot', img, t: title }, origin),
      args: [img, title, origin],
    });
    await sleep(1500);
  }
}

// ---------- functions below run inside the web page ----------

function pageSelectArea() {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;background:rgba(0,0,0,.25)';
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;border:2px solid #fb923c;background:rgba(251,146,60,.15);display:none';
    const tip = document.createElement('div');
    tip.textContent = 'Drag over the chords and lyrics. Esc to cancel.';
    tip.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);background:#222;color:#fff;padding:6px 12px;border-radius:8px;font:14px system-ui';
    ov.append(box, tip);
    document.documentElement.append(ov);
    let sx = 0, sy = 0, drag = false;
    const done = (v) => { ov.remove(); document.removeEventListener('keydown', key, true); resolve(v); };
    const key = (e) => { if (e.key === 'Escape') done(null); };
    document.addEventListener('keydown', key, true);
    ov.onmousedown = (e) => { drag = true; sx = e.clientX; sy = e.clientY; box.style.display = 'block'; };
    ov.onmousemove = (e) => {
      if (!drag) return;
      box.style.left = Math.min(sx, e.clientX) + 'px'; box.style.top = Math.min(sy, e.clientY) + 'px';
      box.style.width = Math.abs(e.clientX - sx) + 'px'; box.style.height = Math.abs(e.clientY - sy) + 'px';
    };
    ov.onmouseup = (e) => {
      const r = { x: Math.min(sx, e.clientX), y: Math.min(sy, e.clientY), w: Math.abs(e.clientX - sx), h: Math.abs(e.clientY - sy) };
      done(r.w > 20 && r.h > 20 ? r : null);
    };
  });
}

function pagePrepare(pick) {
  const root = document.scrollingElement || document.documentElement;
  let sc = root;
  if (pick) {
    // find a scrollable ancestor under the middle of the chosen area
    let el = document.elementFromPoint(pick.x + pick.w / 2, pick.y + pick.h / 2);
    while (el && el !== document.body && el !== document.documentElement) {
      const cs = getComputedStyle(el);
      if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 4) { sc = el; break; }
      el = el.parentElement;
    }
  }
  document.querySelectorAll('[data-fb-scroller]').forEach((n) => n.removeAttribute('data-fb-scroller'));
  sc.setAttribute('data-fb-scroller', '1');
  window.__fb = { sc, root, pick, startTop: sc.scrollTop, hidden: [], isRoot: sc === root };
  if (!pick) sc.scrollTop = 0; // area mode starts exactly where the user dragged
  return true;
}

function pageMetrics() {
  const f = window.__fb, sc = f.sc;
  let crop;
  if (f.isRoot) {
    crop = f.pick ? f.pick : { x: 0, y: 0, w: innerWidth, h: innerHeight };
  } else {
    const r = sc.getBoundingClientRect();
    const p = f.pick;
    const x = Math.max(r.left, p.x), y = Math.max(r.top, p.y);
    crop = { x, y, w: Math.min(r.right, p.x + p.w) - x, h: Math.min(r.bottom, p.y + p.h) - y };
  }
  return { scrollTop: sc.scrollTop, scrollHeight: sc.scrollHeight, clientHeight: sc.clientHeight, dpr: devicePixelRatio, crop };
}

function pageHideFixed() {
  const f = window.__fb;
  document.querySelectorAll('*').forEach((el) => {
    const p = getComputedStyle(el).position;
    if (p === 'fixed' || p === 'sticky') { f.hidden.push([el, el.style.visibility]); el.style.visibility = 'hidden'; }
  });
}

function pageScrollNext() {
  const f = window.__fb, sc = f.sc;
  const before = sc.scrollTop;
  const view = f.pick ? Math.min(f.pick.h, sc.clientHeight) : sc.clientHeight;
  sc.scrollTop = before + Math.max(80, view - 60); // keep 60px overlap
  return new Promise((res) => setTimeout(() => res({ moved: sc.scrollTop > before + 1 }), 120));
}

function pageRestore() {
  const f = window.__fb;
  if (!f) return;
  f.hidden.forEach(([el, v]) => { el.style.visibility = v; });
  f.sc.scrollTop = f.startTop;
  f.sc.removeAttribute('data-fb-scroller');
  delete window.__fb;
}
