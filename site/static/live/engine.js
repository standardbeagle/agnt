// The page's side of a live demo: starts the engine, joins the service worker
// and the sample pages to it, and drives the library crawl.
const BASE = new URL('./', import.meta.url).pathname;
// The build's version, ?v=…, for the files this one loads (scripts/live-version.mjs).
const V = new URL(import.meta.url).search;
export const sid = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => (b % 36).toString(36)).join('');
export const runURL = (path) => BASE + 'run/' + sid + path;
export const replayURL = (path) => BASE + 'replay/' + sid + path;

let worker;
const waiting = new Map();
let lastID = 0;
const listeners = new Set();
export const onEngine = (fn) => listeners.add(fn);

function send(message, transfer) {
  return new Promise((resolve, reject) => {
    const id = ++lastID;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, ...message }, transfer || []);
  });
}
export const call = (name, ...args) => send({ call: name, args });

export async function start(app, uses, onProgress) {
  if (!('serviceWorker' in navigator) || !('DecompressionStream' in window)) {
    throw new Error('This browser cannot run the live demo here. Private windows in some browsers switch off the part it needs, so a normal window may work.');
  }
  navigator.serviceWorker.addEventListener('message', (ev) => {
    const port = ev.ports[0], m = ev.data;
    if (m.whose) port.postMessage(m.whose === sid);
    else if (m.request) worker.postMessage({ call: 'request', args: [m.request], port }, [port, ...(m.request.body ? [m.request.body] : [])]);
  });
  navigator.serviceWorker.startMessages();
  const [reg, info, shim] = await Promise.all([
    navigator.serviceWorker.register(BASE + 'sw.js' + V, { scope: BASE }),
    fetch(BASE + 'engine.json' + V, { cache: 'no-cache' }).then((r) => {
      if (!r.ok) throw new Error('The engine is missing from this copy of the site.');
      return r.json();
    }),
    fetch(BASE + 'shim.js' + V).then((r) => r.text()),
  ]);
  worker = new Worker(BASE + 'worker.js' + V);
  worker.onmessage = (ev) => {
    const m = ev.data;
    if (m.progress !== undefined) { onProgress(m.progress); return; }
    if (m.id === undefined) { listeners.forEach((fn) => fn(m)); return; }
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result);
  };
  await Promise.all([
    send({ start: { base: BASE, sid, app, uses, shim: shim.replace(/^\s*\/\/.*$/gm, ''), engine: BASE + info.file, size: info.size } }),
    active(reg),
  ]);
}

function active(reg) {
  // The newest first: an earlier visit's worker may still be the active one.
  const sw = reg.installing || reg.waiting || reg.active;
  if (sw.state === 'activated') return null;
  return new Promise((resolve, reject) => sw.addEventListener('statechange', () => {
    if (sw.state === 'activated') resolve();
    if (sw.state === 'redundant') reject(new Error('The browser refused to start the demo. Reload the page to try again.'));
  }));
}

window.__agntLive = { socket: (port) => worker.postMessage({ socket: port, origin: location.origin }, [port]) };

// ---- The library crawl ----
// agnt reads an app's pages in a headless Chrome. Here the same reader runs in
// frames kept off screen at the same width.

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function crawlFrame() {
  const f = document.createElement('iframe');
  f.className = 'crawl-frame';
  f.title = 'Page the library is reading';
  f.tabIndex = -1;
  f.setAttribute('aria-hidden', 'true');
  document.body.append(f);
  return f;
}

async function load(frame, path) {
  const loaded = new Promise((r) => frame.addEventListener('load', r, { once: true }));
  frame.src = BASE + 'crawl/' + sid + path;
  await loaded;
  const w = frame.contentWindow;
  for (let i = 0; !w.__devtool_designlib; i++) {
    if (i > 100) throw new Error(path + ' did not load as a page agnt can read');
    await pause(50);
  }
  const d = w.document, s = d.createElement('style');
  s.setAttribute('data-devtool-ui', '');
  s.textContent = '#__devtool-root,[data-agnt-ui],[id^="__devtool"]{display:none!important}';
  d.head.append(s);
  return w;
}

// pool runs work over a list that may grow, a few at a time.
async function pool(list, frames, work) {
  let next = 0, busy = 0;
  await Promise.all(frames.map(async (f) => {
    for (;;) {
      if (next < list.length) {
        const it = list[next++];
        busy++;
        try { await work(f, it); } finally { busy--; }
      } else if (busy) await pause(20);
      else return;
    }
  }));
}

const SETTLE = { quietMs: 150, maxMs: 5000 };

export async function buildLibrary(onStep) {
  const frames = [crawlFrame(), crawlFrame(), crawlFrame()];
  try {
    await call('libBegin');
    const pages = ['/'], seen = new Set(pages), shots = [], taken = new Set();
    let read = 0;
    await pool(pages, frames, async (f, path) => {
      const w = await load(f, path);
      const obs = await w.__devtool_designlib.settleAndExtract({ ...SETTLE, openMenus: true });
      const got = await call('libPage', typeof obs === 'string' ? obs : JSON.stringify(obs), location.origin);
      for (const l of got.links) if (!seen.has(l)) { seen.add(l); pages.push(l); }
      onStep({ reading: path, read: ++read, found: pages.length });
      await inlineStyles(w);
      await w.__devtool_ensureHtml2canvas();
      for (const { fp, sel } of got.shots) {
        if (taken.has(fp)) continue;
        taken.add(fp);
        const png = await picture(w, sel);
        if (png) shots.push([fp, png]);
      }
    });
    const wanted = await call('libSnaps');
    onStep({ copying: true, read });
    await pool(Object.entries(wanted), frames, async (f, [path, list]) => {
      const w = await load(f, path);
      await w.__devtool_designlib.settle(SETTLE);
      for (const { fp, sel } of list) {
        const sn = w.__devtool_designlib.snapshot(sel);
        if (sn) await call('libSnaps', fp, JSON.stringify(sn), location.origin);
      }
    });
    return await call('libEnd', shots);
  } finally {
    frames.forEach((f) => f.remove());
  }
}

// html2canvas draws from a copy of the page that asks the network for its
// stylesheets, and the sample site's are not there.
async function inlineStyles(w) {
  for (const l of w.document.querySelectorAll('link[rel=stylesheet]')) {
    const s = w.document.createElement('style');
    s.textContent = await (await w.fetch(l.href)).text();
    l.replaceWith(s);
  }
}

async function picture(w, sel) {
  const el = w.document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4 || r.width * r.height > 1280 * 900) return null;
  const clear = /^rgba\(0, 0, 0, 0\)$|^transparent$/;
  let bg = 'transparent';
  for (let n = el; n && clear.test(bg); n = n.parentElement) bg = w.getComputedStyle(n).backgroundColor;
  try {
    const c = await w.html2canvas(el, { scale: 2, logging: false, backgroundColor: bg });
    const blob = await new Promise((done) => c.toBlob(done, 'image/png'));
    return blob && new Uint8Array(await blob.arrayBuffer());
  } catch (e) {
    console.warn('no picture of ' + sel, e);
    return null;
  }
}
