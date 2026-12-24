// The scripted AI's real tool: DESIGNLIB verbs over the daemon socket, the
// same request daemonclient.DesignLibrary sends for the design_library MCP
// tool, scoped to the demo's project directory.
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// The project is the demo directory: its .agnt.kdl declares the proxy and
// Kiln's design-library settings, and the library is stored in its .agnt/.
export const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const frame = (line, data) => {
  const b64 = Buffer.from(JSON.stringify(data)).toString('base64');
  return `${line} -- ${b64.length}\n${b64};;\n`;
};

export const designlib = (d, verb, params = {}, timeoutMs = 30000) => new Promise((resolve, reject) => {
  const conn = net.createConnection(d.env.AGNT_SOCKET || process.env.AGNT_SOCKET);
  let buf = '';
  const timer = setTimeout(() => { conn.destroy(); reject(new Error(`DESIGNLIB ${verb} timed out`)); }, timeoutMs);
  conn.on('connect', () => conn.write(frame(`DESIGNLIB ${verb}`, {directory: PROJECT, ...params})));
  conn.on('data', (c) => {
    buf += c.toString();
    if (!buf.includes(';;')) return;
    clearTimeout(timer);
    conn.end();
    const res = buf.split(';;')[0].trim();
    if (res.startsWith('ERR')) return reject(new Error(`DESIGNLIB ${verb}: ${res}`));
    try { resolve(JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString())); } catch (e) { reject(e); }
  });
  conn.on('error', (e) => { clearTimeout(timer); reject(e); });
});

// Start a crawl with state rendering and wait for it; returns the status and
// the wall-clock seconds it took.
export const crawl = async (d) => {
  const t0 = Date.now();
  // The crawl's timeout also bounds state rendering; Kiln takes 2-5 minutes on a loaded runner.
  await designlib(d, 'CRAWL', {proxy_id: d.env.PROXY_ID, states: true, max_pages: 10, timeout_seconds: 900});
  for (;;) {
    const st = await designlib(d, 'STATUS');
    if (st.crawl && !st.crawl.running && st.crawl.error) throw new Error(`crawl failed: ${st.crawl.error}`);
    if (!st.crawl || !st.crawl.running) return {st, secs: Math.round((Date.now() - t0) / 1000)};
    if (Date.now() - t0 > 900000) throw new Error('crawl did not finish in 15 minutes');
    await new Promise((r) => setTimeout(r, 1000));
  }
};

// The Button family's compact states answer (findings first).
export const buttonStates = async (d) => {
  const all = await designlib(d, 'STATES');
  const fam = (all.families || []).find((f) => f.name === 'button');
  if (!fam) throw new Error('no button family in the states answer: ' + JSON.stringify(all).slice(0, 300));
  return designlib(d, 'STATES', {family: fam.family});
};

export const storyKinds = (findings) => findings.map((f) => f.kind).sort().join(',');
