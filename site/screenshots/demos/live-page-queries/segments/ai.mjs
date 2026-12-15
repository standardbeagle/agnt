// The AI's side of the live-page-queries take, off camera. Every query the
// lane shows is a real tools/call to the real `agnt mcp` server (the process
// Claude Code launches) over stdio JSON-RPC, against the real daemon and the
// demo's proxy; the lane shows trimmed text from that call's own answer.
//  - `agnt incidents watch --register` owns an AI session (what `agnt run` or
//    a Claude Code mod holds), so get_incidents has an inbox to read;
//  - the demo proxy is re-created from a connection attached to that session,
//    so the proxy's incidents route to that inbox.
import fs from 'node:fs';
import net from 'node:net';
import {spawn} from 'node:child_process';

export function startMCP({cwd, env}) {
  const p = spawn('agnt', ['mcp'], {cwd, env: {...process.env, ...env}, stdio: ['pipe', 'pipe', 'pipe']});
  let buf = '';
  let next = 1;
  const waiting = new Map();
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id != null && waiting.has(msg.id)) {
        const {res, rej} = waiting.get(msg.id);
        waiting.delete(msg.id);
        if (msg.error) rej(new Error(JSON.stringify(msg.error)));
        else res(msg.result);
      }
    }
  });
  p.stderr.on('data', () => { /* the server logs to stderr; not part of the take */ });
  const send = (o) => p.stdin.write(JSON.stringify(o) + '\n');
  const request = (method, params, ms = 30000) => new Promise((res, rej) => {
    const id = next++;
    const t = setTimeout(() => { waiting.delete(id); rej(new Error(`mcp ${method} timed out`)); }, ms);
    waiting.set(id, {res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); }});
    send({jsonrpc: '2.0', id, method, params});
  });
  return {
    async init() {
      await request('initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'live-page-queries-demo', version: '1'}});
      send({jsonrpc: '2.0', method: 'notifications/initialized'});
    },
    // call returns {text, structured}; a tool error throws, so a take never
    // shows an answer that did not come back.
    async call(name, args, ms = 60000) {
      const r = await request('tools/call', {name, arguments: args}, ms);
      const text = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      console.log(`  [mcp] ${name} ${JSON.stringify(args).slice(0, 160)}\n    → ${text.slice(0, 1600).replace(/\n/g, '\n      ')}`);
      if (r.isError) throw new Error(`${name} failed: ${text}`);
      return {text, structured: r.structuredContent};
    },
    close() { try { p.stdin.end(); p.kill(); } catch { /* gone */ } },
  };
}

const frame = (line, data) => {
  let out = line;
  if (data !== undefined) {
    const b64 = Buffer.from(JSON.stringify(data)).toString('base64');
    out += ` -- ${b64.length}\n${b64}`;
  }
  return out + ';;\n';
};

// One persistent daemon connection (a session binding lives on the connection).
export function daemonConn(sock) {
  const c = net.createConnection(sock);
  let buf = '';
  const q = [];
  c.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf(';;')) >= 0) {
      const r = buf.slice(0, i).trim();
      buf = buf.slice(i + 2);
      q.shift()?.(r);
    }
  });
  const req = (line, data) => new Promise((res, rej) => {
    q.push((r) => (r.startsWith('ERR') ? rej(new Error(`${line}: ${r}`)) : res(r)));
    c.write(frame(line, data));
  });
  return {req, end: () => c.end()};
}

// Spawn a long-lived CLI child and hand each stdout line to onLine.
export function streamLines(args, {cwd, onLine}) {
  const p = spawn('agnt', args, {cwd, stdio: ['ignore', 'pipe', 'pipe']});
  let buf = '';
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim()) onLine(line);
    }
  });
  p.stderr.on('data', (d) => console.log('  [' + args[0] + ']', d.toString().trim()));
  return p;
}

export const waitFor = async (pred, ms, step = 100) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await pred();
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return pred();
};

// proxy exec through MCP: returns the helper's result, parsed. A result too
// large for the reply is saved to a file by the daemon; read it from there.
export async function execJS(mcp, id, code) {
  const r = await mcp.call('proxy', {action: 'exec', id, code});
  let text = r.text;
  try { const j = r.structured || JSON.parse(r.text); if (j && typeof j.message === 'string') text = j.message; } catch { /* plain text */ }
  if (!/executed successfully/.test(text)) throw new Error('proxy exec did not succeed: ' + text.slice(0, 400));
  const file = /\nFile: (.+)(\n|$)/.exec(text);
  let raw;
  if (file) raw = fs.readFileSync(file[1].trim(), 'utf8');
  else {
    const m = /\nResult: ([\s\S]*)\nDuration: [^\n]*$/.exec(text);
    if (!m) throw new Error('proxy exec answer has no Result: ' + text.slice(0, 400));
    raw = m[1];
  }
  try { return JSON.parse(raw); } catch { return raw; }
}
