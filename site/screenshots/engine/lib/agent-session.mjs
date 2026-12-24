// A real agent session for a browser take, off-camera (segment
// `"agentSession": true`). `agnt incidents watch --register` registers and holds
// an agent session — what `agnt run` or a Claude Code mod does — and prints each
// incident digest the session is pushed. The demo proxy is then re-created
// from a daemon connection attached to the demo's project, so the proxy, its
// panel messages and its incidents all belong to that session: the panel no
// longer reports "No agent session attached".
import net from 'node:net';
import {spawn} from 'node:child_process';
import {isProgress} from './daemon.mjs';
import {stopTracked, track} from './procs.mjs';

const frame = (line, data) => {
  let out = line;
  if (data !== undefined) {
    const b64 = Buffer.from(JSON.stringify(data)).toString('base64');
    out += ` -- ${b64.length}\n${b64}`;
  }
  return out + ';;\n';
};

// A persistent daemon connection: a session binding lives on the connection.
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
      if (!isProgress(r)) q.shift()?.(r);
    }
  });
  const req = (line, data) => new Promise((res, rej) => {
    q.push((r) => (r.startsWith('ERR') ? rej(new Error(`${line}: ${r}`)) : res(r)));
    c.write(frame(line, data));
  });
  return {req, end: () => c.end()};
}

export async function startAgentSession({sock, demoDir, env, log = console.log}) {
  const digests = [];
  let code = null;
  // Its own process group, tracked: a signal or a dead engine stops it too.
  const watch = spawn('agnt', ['incidents', 'watch', '--register'], {cwd: demoDir, stdio: ['ignore', 'pipe', 'pipe'], env: process.env,
    detached: process.platform !== 'win32'});
  const watchGone = () => watch.exitCode !== null || watch.signalCode !== null;
  if (watch.pid) track(watch.pid, {tag: 'incidents watch', leaderGone: watchGone, graceMs: 3000});
  const stopWatch = () => (watch.pid ? stopTracked(watch.pid) : undefined);
  let buf = '';
  watch.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const j = JSON.parse(line);
        if (j.type === 'session') code = j.session_code;
        else digests.push(j);
      } catch { /* not json */ }
    }
  });
  watch.stderr.on('data', (d) => log('  [incidents watch]', d.toString().trim()));
  const t0 = Date.now();
  while (!code && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 100));
  if (!code) { await stopWatch(); throw new Error('agentSession: `agnt incidents watch --register` never named a session'); }

  const conn = daemonConn(sock);
  await conn.req(`SESSION ATTACH ${demoDir}`);
  const {PROXY_ID, PROXY_PORT, UPSTREAM_PORT} = env;
  const target = env.UPSTREAM_URL || `http://127.0.0.1:${UPSTREAM_PORT}`;
  await conn.req(`PROXY STOP ${PROXY_ID}`).catch(() => {});
  await conn.req(`PROXY START ${PROXY_ID} ${target} ${PROXY_PORT}`, {path: demoDir});
  log('  agent session', code, '· proxy', PROXY_ID, 're-created under it');
  return {
    code, digests, conn,
    stop() { try { conn.end(); } catch { /* closed */ } return stopWatch(); },
  };
}
