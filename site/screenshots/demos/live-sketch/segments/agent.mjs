// The scripted agent's real tools for this demo: read the proxy log over the
// daemon socket (PROXYLOG QUERY — what MCP `proxylog` calls), edit the app's
// source working copy, and reload the page through the proxy.
import net from 'node:net';
import fs from 'node:fs';

const frame = (line, data) => {
  const b64 = Buffer.from(JSON.stringify(data)).toString('base64');
  return `${line} -- ${b64.length}\n${b64};;\n`;
};

// PROXYLOG QUERY <id> with a LogQueryFilter → {entries, count, ...}.
export const proxylog = (env, filter) => new Promise((resolve, reject) => {
  const conn = net.createConnection(env.AGNT_SOCKET || `/tmp/devtool-mcp-${process.getuid()}/devtool-mcp.sock`);
  let buf = '';
  const timer = setTimeout(() => { conn.destroy(); reject(new Error('PROXYLOG QUERY timed out')); }, 15000);
  conn.on('connect', () => conn.write(frame(`PROXYLOG QUERY ${env.PROXY_ID}`, filter)));
  conn.on('data', (d) => {
    buf += d.toString();
    if (!buf.includes(';;')) return;
    clearTimeout(timer);
    conn.end();
    const res = buf.split(';;')[0].trim();
    if (res.startsWith('ERR')) return reject(new Error('PROXYLOG QUERY: ' + res));
    try { resolve(JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString())); } catch (e) { reject(e); }
  });
  conn.on('error', (e) => { clearTimeout(timer); reject(e); });
});

const first = (s) => s.split('\n').map((l) => l.trim()).find(Boolean) || '';
const clip = (s, n = 46) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// Apply [old, new] replacements to a source file; return HUD diff lines.
export const edit = (file, pairs, show = 3) => {
  let src = fs.readFileSync(file, 'utf8');
  const lines = [];
  for (const [from, to] of pairs) {
    const before = src;
    let removed = '';
    src = src.replace(from, (m) => { removed = removed || m; return to; });
    if (src === before) throw new Error(`edit: no match for ${from}`);
    if (lines.length < show * 2) {
      if (first(removed)) lines.push({t: 'err', s: '- ' + clip(first(removed))});
      if (first(to)) lines.push({t: 'ok', s: '+ ' + clip(first(to))});
    }
  }
  fs.writeFileSync(file, src);
  return lines;
};

// Reload the content page through the proxy (real PROXY EXEC) and wait for the
// injected bundle to come back up.
export const reload = async (d) => {
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(500);
  await d.cf().waitForFunction(() => !!(window.__devtool && window.__devtool_core &&
    window.__devtool_core.isConnected()), undefined, {timeout: 15000});
};

// Real PROXY EXEC whose code returns JSON.stringify(...); returns the parsed value.
export const execJSON = async (d, code) => {
  const res = await d.agentExec(code);
  const body = JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString());
  if (!body.success) throw new Error('proxy exec failed: ' + body.error);
  return typeof body.result === 'string' ? JSON.parse(body.result) : body.result;
};
