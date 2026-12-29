// The scripted AI's real tools for the hero films: PROXY EXEC (what MCP
// `proxy {action:"exec"}` sends), PROXYLOG QUERY (MCP `proxylog`), the
// session inbox (`agnt incidents read`, the CLI form of get_incidents) and
// source edits on the per-demo working copy. Every HUD line a film prints
// comes from one of these calls.
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run = promisify(execFile);

const frame = (line, data) => {
  const b64 = Buffer.from(JSON.stringify(data)).toString('base64');
  return `${line} -- ${b64.length}\n${b64};;\n`;
};

// PROXYLOG QUERY <id> with a LogQueryFilter → entries (newest last).
export const proxylog = (d, filter) => new Promise((resolve, reject) => {
  const conn = net.createConnection(d.env.AGNT_SOCKET || process.env.AGNT_SOCKET);
  let buf = '';
  const timer = setTimeout(() => { conn.destroy(); reject(new Error('PROXYLOG QUERY timed out')); }, 15000);
  conn.on('connect', () => conn.write(frame(`PROXYLOG QUERY ${d.env.PROXY_ID}`, filter)));
  conn.on('data', (c) => {
    buf += c.toString();
    if (!buf.includes(';;')) return;
    clearTimeout(timer);
    conn.end();
    const res = buf.split(';;')[0].trim();
    if (res.startsWith('ERR')) return reject(new Error('PROXYLOG QUERY: ' + res));
    try { resolve(JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString()).entries || []); } catch (e) { reject(e); }
  });
  conn.on('error', (e) => { clearTimeout(timer); reject(e); });
});

// Real PROXY EXEC of an expression (a promise is awaited by the page);
// returns the value, JSON round-tripped through the page.
export const execJSON = async (d, expr) => {
  const res = await d.agentExec(`Promise.resolve(${expr}).then(function(v){return JSON.stringify(v)})`);
  const body = JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString());
  if (!body.success) throw new Error('proxy exec failed: ' + body.error);
  return typeof body.result === 'string' ? JSON.parse(body.result) : body.result;
};

// Reload the content page through the proxy (real PROXY EXEC) and wait for
// the app and the injected bundle to come back.
export const reload = async (d, ready = null) => {
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(450);
  await d.cf().waitForFunction(() => !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()),
    undefined, {timeout: 15000});
  if (ready) await d.cf().waitForFunction(ready, undefined, {timeout: 15000});
};

// The session inbox: a consuming read, as get_incidents does.
export const incidentsRead = async (code) => {
  const {stdout} = await run('agnt', ['incidents', 'read', '--session', code, '--json']);
  return JSON.parse(stdout).incidents || [];
};

// Apply exact [file, old, new] edits to the working copy (old must match
// once, so a drifted source fails the take instead of filming a fake edit).
export const applyEdits = (dir, edits) => {
  for (const [f, from, to] of edits) {
    const p = path.join(dir, f);
    const s = fs.readFileSync(p, 'utf8');
    const n = s.split(from).length - 1;
    if (n !== 1) throw new Error(`edit ${f}: old text matched ${n} times: ${from.slice(0, 60)}`);
    fs.writeFileSync(p, s.replace(from, () => to));
  }
};

export const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').length;

export const waitFor = async (pred, ms, step = 120) => {
  const t0 = Date.now();
  for (;;) {
    const v = await pred();
    if (v || Date.now() - t0 > ms) return v;
    await new Promise((r) => setTimeout(r, step));
  }
};

// Product UI: agnt's in-page incident cards (chrome frame).
export const cards = (d) => d.page.evaluate(() => (window.__devtool_agentloop ? window.__devtool_agentloop.cards() : []));
export const clearCards = async (d) => {
  const fn = () => { const a = window.__devtool_agentloop; if (a) a.cards().forEach((c) => a.dismiss(c.fp)); };
  await d.page.evaluate(fn).catch(() => {});
};

// The Chaos panel's "Detect swallowed errors" switch: the same chaos_request
// message the indicator sends.
export const swallowDetect = async (d) => {
  await d.page.waitForFunction(() => window.__devtool_indicator_internal && window.__devtool_indicator_internal.chaosRequest,
    undefined, {timeout: 10000});
  const on = await d.page.evaluate(() => new Promise((res) => window.__devtool_indicator_internal.chaosRequest('set_swallow_detect',
    {enabled: true}, (r, e) => res(e || (r && r.swallow_detect)))));
  if (on !== true) throw new Error('swallow detect not enabled: ' + on);
};

// hideButton takes agnt's round button off the picture. It finds clear page
// space for itself, but not in the lane's scaled pane or under a camera move,
// where it lands on headings. Call it when the film is done with the button, or
// put it back with the function it returns. agnt's panel sits in the same box and
// goes with it: put the button back before opening the panel.
export const hideButton = async (d) => {
  await d.page.evaluate(() => {
    const st = document.createElement('style');
    st.id = 'film-hide-button';
    st.textContent = '#__devtool-indicator{visibility:hidden}'; // beside the button, in its shadow root
    window.__devtoolGetMountRoot().appendChild(st);
  });
  return () => d.page.evaluate(() => window.__devtoolGetMountRoot().querySelector('#film-hide-button')?.remove());
};
