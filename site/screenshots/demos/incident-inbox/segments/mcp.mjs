// A minimal MCP client for the take: it starts the real `agnt mcp` server (the
// process Claude Code launches) and calls its tools over stdio JSON-RPC. The
// card lights Received only for the AI's own get_incidents call; a read with
// the `agnt incidents` CLI counts as a person's and claims nothing on the page.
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
      await request('initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'incident-inbox-demo', version: '1'}});
      send({jsonrpc: '2.0', method: 'notifications/initialized'});
    },
    // call returns {text, structured, isError}.
    async call(name, args, ms = 60000) {
      const r = await request('tools/call', {name, arguments: args}, ms);
      const text = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      return {text, structured: r.structuredContent, isError: !!r.isError};
    },
    close() { try { p.stdin.end(); p.kill(); } catch { /* gone */ } },
  };
}
