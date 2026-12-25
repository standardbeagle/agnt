// Shared helpers for the demos that drive Orbit Arcade through agnt's
// responsive mode (demos/drag-resize, demos/resize-components).
//
// prepareLive() copies the showcase into a per-demo live dir (out/live/...),
// reset to the 00-meh beat, so the scripted AI's source edits never touch the
// showcase. The page gets the small style hot-reload client a dev server
// injects (Vite does the same with /@vite/client): when styles.css changes on
// disk the <link> is re-requested, with no page reload. agnt does not see
// that as a new page, so the workbench keeps its last measurement until
// Recheck measures again.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const showcase = path.dirname(fileURLToPath(import.meta.url));

const HMR = `
  <!-- dev server: style hot reload (what a Vite dev server injects) -->
  <script>
  (function () {
    var last = null;
    function poll() {
      fetch('styles.css', {cache: 'no-store'}).then(function (r) { return r.text(); }).then(function (t) {
        if (last !== null && t !== last) {
          var l = document.querySelector('link[rel="stylesheet"]');
          if (l) l.href = 'styles.css?t=' + Date.now();
        }
        last = t;
      }).catch(function () {}).then(function () { setTimeout(poll, 400); });
    }
    poll();
  })();
  </script>
</body>`;

export function prepareLive(liveDir) {
  fs.rmSync(liveDir, {recursive: true, force: true});
  fs.mkdirSync(path.join(liveDir, 'app'), {recursive: true});
  fs.copyFileSync(path.join(showcase, 'upstream.mjs'), path.join(liveDir, 'upstream.mjs'));
  const meh = path.join(showcase, 'stages', '00-meh');
  for (const f of fs.readdirSync(meh)) fs.copyFileSync(path.join(meh, f), path.join(liveDir, 'app', f));
  const index = path.join(liveDir, 'app', 'index.html');
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('</body>', HMR));
  return liveDir;
}

export const liveDirFor = (demoDir) => path.join(demoDir, 'out', 'live', 'orbit-arcade');
export const stylesPath = (demoDir) => path.join(liveDirFor(demoDir), 'app', 'styles.css');

// The scripted AI's edit: the responsive beat measured in STORY.md (beat 1)
// plus the invite chip that pokes 26px out of the party rail.
export const PHONE_FIX = `
/* ---------- responsive ---------- */
@media (max-width: 900px) {
  .layout { flex-direction: column; align-items: stretch; }
  .rail { position: static; flex: none; width: auto; height: auto; border-left: 0; border-top: 1px solid #5f45d6; }
  .chat { max-height: 280px; }
  .hero { flex-direction: column; align-items: flex-start; justify-content: flex-end; min-height: 460px; }
  .hero-art { flex: none; width: 100%; height: 300px; border-radius: 17px 17px 0 0; }
  .hero-art img { object-position: 78% center; }
  .hero-art::after { background: linear-gradient(0deg, #1b0b5c 4%, rgba(27, 11, 92, 0.7) 34%, rgba(27, 11, 92, 0) 62%); }
}
@media (max-width: 600px) {
  .topbar { gap: 16px; padding: 0 16px; }
  .nav, .coins { display: none; }
  .main { padding: 16px; }
  .hero { padding: 16px; }
  .hero h1 { font-size: 46px; }
  .board th:nth-child(3), .board td:nth-child(3), .board th:nth-child(4), .board td:nth-child(4) { display: none; }
  .board th, .board td { padding: 9px 8px; }
  .board td:nth-child(2) { white-space: normal; }
}
`;

// Apply the edit the way an editor saves it: the three rule changes in place,
// the breakpoints appended. Returns the diff lines for the lane.
export function applyPhoneFix(file) {
  let css = fs.readFileSync(file, 'utf8');
  const swaps = [
    [/(\.main\s*\{)/, '$1\n  min-width: 0;'],
    ['repeat(3, minmax(260px, 1fr))', 'repeat(auto-fill, minmax(240px, 1fr))'],
    ['min-width: 720px; ', ''],
    [/(\.party-code\s*\{[^}]*?)right:\s*-26px/, '$1right: 16px'],
  ];
  for (const [a, b] of swaps) {
    const next = css.replace(a, b);
    if (next === css) throw new Error(`applyPhoneFix: ${a} not found in styles.css`);
    css = next;
  }
  fs.writeFileSync(file, css + PHONE_FIX);
}

// --- workbench state --------------------------------------------------------

export const state = (d) => d.page.evaluate(() => window.__devtool_responsive.getState());

// Wait until the workbench has settled causes for the current width.
export async function settle(d, {timeout = 8000} = {}) {
  const t0 = Date.now();
  for (;;) {
    const s = await state(d);
    if (!s.measuring && s.analysisWidth === s.width && s.live && s.live.width === s.width) return s;
    if (Date.now() - t0 > timeout) throw new Error('responsive workbench never settled at ' + s.width + 'px');
    await d.sleep(80);
  }
}

// Camera for the workbench. The engine camera transforms <body>, but the
// workbench lives in a shadow root on <html> and positions the framed page
// itself, so this camera moves <html> as a whole: page, workbench, spill and
// cause cards together, crisp (it is CSS, not video). rect is in viewport px
// at camera 1; null pulls back. Keep the cursor and the lane at camera 1.
export async function wcam(d, rect, {s, ms = 900, pad = 40} = {}) {
  const {width: W, height: H} = d.viewport;
  let cam = {s: 1, tx: 0, ty: 0};
  if (rect) {
    const k = s || Math.min(2.2, (W - 2 * pad) / rect.width, (H - 2 * pad) / rect.height);
    const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    cam = {s: k, tx: clamp(W / 2 - k * cx, W - k * W, 0), ty: clamp(H / 2 - k * cy, H - k * H, 0)};
  }
  await d.page.evaluate(([c, t, z]) => {
    const h = document.documentElement;
    h.style.transformOrigin = '0 0';
    h.style.transition = t ? `transform ${t}ms cubic-bezier(.65,0,.35,1)` : 'none';
    h.style.transform = c.s === 1 && !c.tx && !c.ty ? '' : `translate(${c.tx / z}px, ${c.ty / z}px) scale(${c.s})`;
  }, [cam, ms, d.uiZoom]);
  d._wcam = cam;
  if (ms) await d.sleep(ms + 120);   // let the transition finish before anything measures
  return cam;
}

// A chrome-frame element's box in viewport px at camera 1.
export async function chromeBox(d, selector, {timeout = 5000} = {}) {
  const b = await d.page.locator(selector).first().boundingBox({timeout});
  if (!b) throw new Error(`chromeBox: ${selector} is not visible`);
  const c = d._wcam || {s: 1, tx: 0, ty: 0};
  return {x: (b.x - c.tx) / c.s, y: (b.y - c.ty) / c.s, width: b.width / c.s, height: b.height / c.s};
}

export const union = (...rs) => {
  const x = Math.min(...rs.map((r) => r.x)), y = Math.min(...rs.map((r) => r.y));
  const r = Math.max(...rs.map((q) => q.x + q.width)), b = Math.max(...rs.map((q) => q.y + q.height));
  return {x, y, width: r - x, height: b - y};
};

// --- the drag ---------------------------------------------------------------

// One continuous press on the frame's right-edge handle, gliding through
// `widths` and resting on each so the workbench settles. The workbench maps
// pointer travel linearly from where the press started (both edges move about
// the centre: 1 viewport px = 2 / (zoom * scale-at-press) CSS px of width,
// see dragWidthFor in responsive-mode.js) and snaps onto presets within 4px,
// so each stop is one smooth glide. onStop(state) runs at each stop.
export async function dragThrough(d, widths, {pause = 300, onStop, glideMs = 520} = {}) {
  const st0 = await state(d);
  const hb = await d.box('[title="Drag to resize width"]', {frame: 'chrome'});
  const x0 = hb.x + hb.width / 2;
  const y = hb.y + Math.min(hb.height / 2, 180);
  const k = (st0.frame.zoom || 1) * (st0.frame.scale || 1) / 2;   // viewport px per CSS px of width
  await d.moveTo(x0, y, {ms: 450});
  await d.page.mouse.down();
  let st = st0;
  let x = x0;
  for (const w of widths) {
    // Own glide at ~30 steps a second: the workbench re-measures the page on
    // every pointer move, so the engine's 60-step glide runs at half speed.
    const to = x0 + (w - st0.width) * k, steps = Math.max(4, Math.round(glideMs / 33));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const px = x + (to - x) * e;
      await d.page.mouse.move(px, y);
      await d.page.evaluate(([a, b]) => window.__agntStage.move(a, b), [px, y]);
    }
    x = to;
    d.pointer = {x, y};
    await d.sleep(pause);
    st = await state(d);
    if (onStop) await onStop(st);
  }
  await d.page.mouse.up();
  await d.sleep(60);
  st = await state(d);
  const want = widths[widths.length - 1];
  if (Math.abs(st.width - want) > 2) throw new Error(`dragThrough: wanted ${want}px, the workbench is at ${st.width}px`);
  return st;
}

// --- the AI's side: the daemon calls an MCP tool makes ----------------------

const frame = (line, data) => {
  let out = line;
  if (data !== undefined) {
    const b64 = Buffer.from(JSON.stringify(data)).toString('base64');
    out += ` -- ${b64.length}\n${b64}`;
  }
  return out + ';;\n';
};
const request = (line, data, socketPath, timeoutMs = 10000) => new Promise((resolve, reject) => {
  const conn = net.createConnection(socketPath);
  let buf = '';
  const timer = setTimeout(() => { conn.destroy(); reject(new Error('daemon request timed out')); }, timeoutMs);
  conn.on('connect', () => conn.write(frame(line, data)));
  conn.on('data', (c) => {
    buf += c.toString();
    if (buf.includes(';;')) { clearTimeout(timer); conn.end(); resolve(buf.split(';;')[0].trim()); }
  });
  conn.on('error', (e) => { clearTimeout(timer); reject(e); });
});

// proxylog {types:[...]} → entries (newest last): the MCP proxylog path.
export async function proxylog(d, filter) {
  const sock = d.env.AGNT_SOCKET || process.env.AGNT_SOCKET || `/tmp/devtool-mcp-${process.getuid()}/devtool-mcp.sock`;
  const res = await request(`PROXYLOG QUERY ${d.env.PROXY_ID}`, filter, sock);
  if (res.startsWith('ERR')) throw new Error('PROXYLOG QUERY: ' + res);
  return JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString()).entries || [];
}

// Short, stable name for a cause in the lane ("#game-grid", ".layout").
export const causeName = (c) => (c.name && !/^html|^body|>/.test(c.name) ? c.name : (c.selector || '').split(' > ').pop());

// Put the live stylesheet back to the 00-meh beat (a re-recorded segment
// must start broken even when the upstream kept running).
export function resetStyles(demoDir) {
  fs.copyFileSync(path.join(showcase, 'stages', '00-meh', 'styles.css'), stylesPath(demoDir));
}

// Click a chrome-frame element while the workbench camera (wcam) is pushed
// in: the real mouse goes to the element's on-screen centre, and the visible
// cursor (which hangs off <html> and so rides the camera) is placed in
// camera-1 coordinates so it lands on the same spot.
export async function zclick(d, selector, {ms = 520, after = 300} = {}) {
  const b = await d.page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`zclick: ${selector} is not visible`);
  const c = d._wcam || {s: 1, tx: 0, ty: 0};
  const to = {x: b.x + b.width / 2, y: b.y + b.height / 2};
  const from = d._zptr || {x: to.x + 160, y: to.y + 120};
  const steps = Math.max(1, Math.round(ms / 16));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const x = from.x + (to.x - from.x) * e, y = from.y + (to.y - from.y) * e;
    await d.page.mouse.move(x, y);
    await d.page.evaluate(([a, bb]) => window.__agntStage.move(a, bb), [(x - c.tx) / c.s, (y - c.ty) / c.s]);
    await d.sleep(ms / steps / 2);
  }
  d._zptr = to;
  // The card may have re-laid out under the pointer (hover focus): aim again.
  const b2 = await d.page.locator(selector).first().boundingBox({timeout: 800}).catch(() => null);
  if (b2 && (Math.abs(b2.x + b2.width / 2 - to.x) > 3 || Math.abs(b2.y + b2.height / 2 - to.y) > 3)) {
    const t2 = {x: b2.x + b2.width / 2, y: b2.y + b2.height / 2};
    await d.page.mouse.move(t2.x, t2.y);
    await d.page.evaluate(([a, bb]) => window.__agntStage.move(a, bb), [(t2.x - c.tx) / c.s, (t2.y - c.ty) / c.s]);
    d._zptr = t2;
    await d.sleep(60);
  }
  await d.page.evaluate(() => window.__agntStage.press());
  d.sfx('click');
  await d.page.mouse.down(); await d.sleep(70); await d.page.mouse.up();
  await d.sleep(after);
}

// Show or hide agnt's floating indicator (it sits over the sweep results in
// the workbench's bottom-left corner; the workbench header is agnt here).
export const indicator = (d, show) => d.page.evaluate((s) => {
  const root = (typeof window.__devtoolGetMountRoot === 'function' && window.__devtoolGetMountRoot()) || document;
  const e = (root.getElementById && root.getElementById('__devtool-indicator')) || document.getElementById('__devtool-indicator');
  if (e) e.style.visibility = s ? '' : 'hidden';
}, show);

// Reload the framed page through the real PROXY EXEC path and wait for the
// bundle to reconnect.
export async function reloadPage(d) {
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(500);
  await d.cf().waitForFunction(() => !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000});
  await d.sleep(700);
}
