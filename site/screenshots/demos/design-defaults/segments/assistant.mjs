// The scripted AI's live endpoint for a take: an agnt session registered over
// the daemon socket with its own overlay socket, the way `agnt run` registers
// one. The daemon binds the demo proxy (same project) to that socket, so the
// design dock's requests are delivered to a session ("your AI has it",
// receipts move to Sent) instead of only saved to the proxy log. Every event
// the proxy delivers is kept in `events`; the HTTP reply is a plain 200, as the
// real overlay answers.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {daemonConn} from '../../../engine/lib/agent-session.mjs';

export async function startAssistant(d, demoDir, name) {
  const sock = path.join(os.tmpdir(), `agnt-demo-${name}-${process.pid}.sock`);
  fs.rmSync(sock, {force: true});
  const events = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try { events.push(JSON.parse(body)); } catch { /* not json */ }
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end('{"ok":true}');
    });
  });
  await new Promise((r, j) => { server.once('error', j); server.listen(sock, r); });
  const conn = daemonConn(d.env.AGNT_SOCKET || process.env.AGNT_SOCKET);
  const code = `claude-${name}`;
  await conn.req(`SESSION REGISTER ${code}`, {overlay_path: sock, project_path: demoDir, command: 'claude', args: []});
  const beat = setInterval(() => { conn.req(`SESSION HEARTBEAT ${code}`).catch(() => {}); }, 15000);
  return {
    code, events,
    async stop() {
      clearInterval(beat);
      await conn.req(`SESSION UNREGISTER ${code}`).catch(() => {});
      conn.end();
      server.close();
      fs.rmSync(sock, {force: true});
    },
  };
}
