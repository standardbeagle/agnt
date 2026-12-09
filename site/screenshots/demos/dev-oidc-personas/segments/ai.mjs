// The scripted AI's real tools for this demo: the daemon socket (PROXYLOG
// QUERY, what MCP `proxylog` calls; PROXY LIST for the proxy's project
// directory), files on disk, and PROXY EXEC through the driver.
import net from 'node:net';
import path from 'node:path';
import {PROJECT} from '../seed.mjs';

const frame = (line, data) => {
  if (data === undefined) return line + ';;\n';
  const b64 = Buffer.from(JSON.stringify(data)).toString('base64');
  return `${line} -- ${b64.length}\n${b64};;\n`;
};

const request = (env, line, data) => new Promise((resolve, reject) => {
  const conn = net.createConnection(env.AGNT_SOCKET || `/tmp/devtool-mcp-${process.getuid()}/devtool-mcp.sock`);
  let buf = '';
  const timer = setTimeout(() => { conn.destroy(); reject(new Error(line + ' timed out')); }, 15000);
  conn.on('connect', () => conn.write(frame(line, data)));
  conn.on('data', (d) => {
    buf += d.toString();
    if (!buf.includes(';;')) return;
    clearTimeout(timer);
    conn.end();
    const res = buf.split(';;')[0].trim();
    if (res.startsWith('ERR')) return reject(new Error(line + ': ' + res));
    try { resolve(JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString())); } catch (e) { reject(new Error(line + ': ' + res.slice(0, 200))); }
  });
  conn.on('error', (e) => { clearTimeout(timer); reject(e); });
});

export const proxylog = (env, filter) => request(env, `PROXYLOG QUERY ${env.PROXY_ID}`, filter);

// The directory the proxy belongs to: where the board editor saved.
export const proxyPath = async (env) => {
  const res = await request(env, 'PROXY LIST', {global: true});
  const p = (res.proxies || []).find((x) => x.id === env.PROXY_ID);
  if (!p || !p.path) throw new Error('PROXY LIST: no path for ' + env.PROXY_ID + ': ' + JSON.stringify(res).slice(0, 300));
  // A proxy started without a project (the engine's PROXY START) belongs to
  // "." — the daemon's working directory. The recording starts the daemon in
  // PROJECT (see the docs page), so "." is PROJECT; the caller still checks
  // that the board files are really there.
  return p.path === '.' ? PROJECT : path.resolve(p.path);
};

// Real PROXY EXEC whose code returns JSON.stringify(...); returns the parsed value.
export const execJSON = async (d, code) => {
  const res = await d.agentExec(code);
  const body = JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString());
  if (!body.success) throw new Error('proxy exec failed: ' + body.error);
  return typeof body.result === 'string' ? JSON.parse(body.result) : body.result;
};

export const reload = async (d, url) => {
  await d.agentExec(url ? `setTimeout(function(){location.href=${JSON.stringify(url)}},30); "navigating"` :
    'setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(500);
  await d.cf().waitForFunction(() => !!(window.__devtool && window.__devtool_core &&
    window.__devtool_core.isConnected()), undefined, {timeout: 15000});
};
