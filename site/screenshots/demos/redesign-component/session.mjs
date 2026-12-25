// The redesign-component demo's AI session: the real `agnt run claude`, in a PTY, in
// the demo's project directory, with the scripted stand-in (bin/claude) as the
// coding tool. agnt run registers the session and its overlay socket with the
// daemon; the demo proxy is then re-created with the project as its path, so
// the daemon binds it to that session's overlay and every browser message the
// board sends is typed into the stand-in's terminal.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {PROJECT, resetProject} from './upstream.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const AI_LOG = path.join(here, 'out', '.work', 'ai.jsonl');
// The take writes this file when the stand-in may reload the page, then reply.
export const RELOAD_GATE = path.join(here, 'out', '.work', 'reload');
export const PTY_LOG = path.join(here, 'out', '.work', 'session.log');
export {PROJECT};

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
  const json = async (line, data) => {
    const r = await req(line, data);
    const nl = r.indexOf('\n');
    return nl < 0 ? r : JSON.parse(Buffer.from(r.slice(nl + 1), 'base64').toString());
  };
  return {req, json, end: () => c.end()};
}

export const aiLog = () => (fs.existsSync(AI_LOG)
  ? fs.readFileSync(AI_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

export const until = async (what, pred, ms, step = 100) => {
  const t0 = Date.now();
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`${what}: not within ${ms} ms`);
    await new Promise((r) => setTimeout(r, step));
  }
};

// Start the session and re-create the proxy under it. env: PROXY_ID,
// PROXY_PORT, UPSTREAM_PORT. Returns {conn, stop(), session}.
export async function startSession(env, {log = console.log} = {}) {
  const sock = env.AGNT_SOCKET || process.env.AGNT_SOCKET || `/tmp/devtool-mcp-${process.getuid()}/devtool-mcp.sock`;
  resetProject();
  fs.rmSync(AI_LOG, {force: true});
  fs.rmSync(RELOAD_GATE, {force: true});
  fs.chmodSync(path.join(here, 'bin', 'claude'), 0o755);
  // The user's approval of the project's (empty) .agnt.kdl, as on a real
  // machine: `agnt allow` is the CLI-only approval step.
  execFileSync('agnt', ['allow', PROJECT], {stdio: 'ignore', env: {...process.env, AGNT_SOCKET: sock}});

  const ptyOut = fs.createWriteStream(PTY_LOG);
  // script(1) gives agnt run a real terminal, as a user's shell would.
  const child = spawn('script', ['-qfec', 'stty cols 120 rows 40; exec agnt run claude', '/dev/null'], {
    cwd: PROJECT, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: {...process.env, AGNT_SOCKET: sock, DE_AI_LOG: AI_LOG, DE_RELOAD_GATE: RELOAD_GATE, TERM: 'xterm-256color',
      PATH: path.join(here, 'bin') + path.delimiter + process.env.PATH},
  });
  child.stdout.pipe(ptyOut);
  child.stderr.pipe(ptyOut);
  const stop = () => {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
    setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, 2500).unref();
  };
  try {
    await until('the stand-in Claude starting under agnt run', () => aiLog().some((e) => e.started), 20000);
    const conn = daemonConn(sock);
    const session = await until('agnt run registering its session with an overlay', async () => {
      const r = await conn.json('SESSION LIST', {global: true});
      const real = fs.realpathSync(PROJECT);
      return (r.sessions || []).find((s) => (s.project_path === PROJECT || s.project_path === real) && s.overlay_path && s.status === 'active');
    }, 15000, 250);
    log('  agnt run session', session.code, 'overlay', session.overlay_path);
    await conn.req(`SESSION ATTACH ${PROJECT}`);
    await conn.req(`PROXY STOP ${env.PROXY_ID}`).catch(() => {});
    await conn.req(`PROXY START ${env.PROXY_ID} http://127.0.0.1:${env.UPSTREAM_PORT} ${env.PROXY_PORT}`, {path: PROJECT});
    return {conn, session, stop: () => { try { conn.end(); } catch { /* closed */ } stop(); }};
  } catch (e) {
    stop();
    let tail = '';
    try { tail = fs.readFileSync(PTY_LOG, 'utf8').slice(-1500); } catch { /* none */ }
    throw new Error(e.message + '\n--- agnt run terminal ---\n' + tail);
  }
}
