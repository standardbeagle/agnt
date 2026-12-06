// The scripted agent's real calls for this demo, over the daemon socket the
// MCP tools use. No fakes: every HUD line in resize.mjs prints what these
// return.
//   outer(code)  = proxy {action:"exec", target:"outer", code}   (PROXY EXEC <id> @chrome)
//   inner(code)  = proxy {action:"exec", code}                   (PROXY EXEC <id>)
//   proxylog(f)  = proxylog {...f}                               (PROXYLOG QUERY <id>)
import net from 'node:net';
import {exec, defaultSocketPath} from '../../../engine/lib/daemon.mjs';

const decode = (res) => {
  if (!res.startsWith('JSON')) throw new Error('daemon reply: ' + res.slice(0, 200));
  return JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString());
};
const execResult = (res) => {
  const j = decode(res);
  if (!j.success) throw new Error('exec failed: ' + j.error);
  try { return JSON.parse(j.result); } catch { return j.result; }
};

// One request on the daemon's text protocol (same framing as engine/lib/daemon.mjs).
const request = (line, data, socketPath) => new Promise((resolve, reject) => {
  const conn = net.createConnection(socketPath || defaultSocketPath());
  let buf = '';
  const b64 = Buffer.from(JSON.stringify(data)).toString('base64');
  const timer = setTimeout(() => { conn.destroy(); reject(new Error('daemon request timed out')); }, 10000);
  conn.on('connect', () => conn.write(`${line} -- ${b64.length}\n${b64};;\n`));
  conn.on('data', (d) => {
    buf += d.toString();
    if (buf.includes(';;')) { clearTimeout(timer); conn.end(); resolve(buf.split(';;')[0].trim()); }
  });
  conn.on('error', (e) => { clearTimeout(timer); reject(e); });
});

export const agent = (d) => ({
  outer: async (code) => execResult(await exec(`${d.env.PROXY_ID} @chrome`, code, d.env.AGNT_SOCKET)),
  inner: async (code) => execResult(await exec(d.env.PROXY_ID, code, d.env.AGNT_SOCKET)),
  proxylog: async (filter) => decode(await request(`PROXYLOG QUERY ${d.env.PROXY_ID}`, filter, d.env.AGNT_SOCKET)),
});
