// The scripted AI's real tools for this demo: the daemon socket (PROXYLOG QUERY
// and PROXY LIST, what MCP `proxylog` and `proxy` call), PROXY EXEC through the
// driver, and a reload of the page through the proxy.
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

// The newest panel message that `want` accepts, read from the proxy log.
export const panelMessage = async (d, want) => {
  for (let i = 0; i < 60; i++) {
    const log = await request(d.env, `PROXYLOG QUERY ${d.env.PROXY_ID}`, {types: ['panel_message'], limit: 10});
    const hit = (log.entries || []).map((e) => e.panel_message).filter((m) => m && want(m)).pop();
    if (hit) return hit;
    await d.sleep(200);
  }
  throw new Error('the message never reached the proxy log');
};

// The directory the proxy belongs to, where the board editor saves. The engine
// starts the proxy without a project, so that is the daemon's working
// directory ("."): the recording starts the daemon in PROJECT.
export const proxyPath = async (env) => {
  const res = await request(env, 'PROXY LIST', {global: true});
  const p = (res.proxies || []).find((x) => x.id === env.PROXY_ID);
  if (!p || !p.path) throw new Error('PROXY LIST: no path for ' + env.PROXY_ID);
  return p.path === '.' ? PROJECT : path.resolve(p.path);
};

// Real PROXY EXEC whose code returns JSON.stringify(...); returns the parsed value.
export const execJSON = async (d, code) => {
  const res = await d.agentExec(code);
  const body = JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString());
  if (!body.success) throw new Error('proxy exec failed: ' + body.error);
  return typeof body.result === 'string' ? JSON.parse(body.result) : body.result;
};

export const connected = (d) => d.waitFor(() => !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000});
export const reload = async (d) => {
  // Through agnt's own content URL: a bare location.reload() after the app's
  // router changed the path loses the frame marker, and the page then talks to
  // a hidden copy of the panel instead of the visible one.
  await d.agentExec('setTimeout(function(){location.replace(__devtool_context.contentURL(location.href))},30); "reloading"');
  await d.sleep(500);
  await connected(d);
};
