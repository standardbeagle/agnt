// The send-to-figma demo's AI session: the real `agnt run claude`, in a PTY, in
// the demo's project directory, with the stand-in (bin/claude) as the coding
// tool. The demo proxy is then re-created with the project as its path, so
// agnt saves the export in that project and types what the panel sends into
// the stand-in's terminal.
import fs from 'node:fs';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {daemonConn} from '../../engine/lib/agent-session.mjs';
import {PROJECT, resetProject} from './upstream.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const WORK = path.join(here, 'out', '.work');
const AI_LOG = path.join(WORK, 'ai.jsonl'), PTY_LOG = path.join(WORK, 'session.log');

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
// PROXY_PORT, UPSTREAM_PORT. Returns {stop()}.
export async function startSession(env, {log = console.log} = {}) {
  const sock = env.AGNT_SOCKET || process.env.AGNT_SOCKET || `/tmp/devtool-mcp-${process.getuid()}/devtool-mcp.sock`;
  const childEnv = {...process.env, AGNT_SOCKET: sock};
  resetProject();
  fs.mkdirSync(WORK, {recursive: true});
  fs.rmSync(AI_LOG, {force: true});
  // The user's approval of the project's .agnt.kdl, as on a real machine.
  execFileSync('agnt', ['allow', PROJECT], {stdio: 'ignore', env: childEnv});

  // script(1) gives agnt run a real terminal, as a user's shell would.
  const child = spawn('script', ['-qfec', 'stty cols 120 rows 40; exec agnt run claude', '/dev/null'], {
    cwd: PROJECT, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: {...childEnv, DE_AI_LOG: AI_LOG, TERM: 'xterm-256color', PATH: path.join(here, 'bin') + path.delimiter + process.env.PATH},
  });
  const ptyOut = fs.createWriteStream(PTY_LOG);
  child.stdout.pipe(ptyOut);
  child.stderr.pipe(ptyOut);
  let conn;
  const stop = () => {
    try { conn?.end(); } catch { /* closed */ }
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
    setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, 2500).unref();
  };
  try {
    await until('the stand-in Claude starting under agnt run', () => aiLog().some((e) => e.started), 20000);
    conn = daemonConn(sock);
    const session = await until('agnt run registering its session with an overlay', async () => {
      const r = await conn.req('SESSION LIST', {global: true});
      const {sessions = []} = JSON.parse(Buffer.from(r.slice(r.indexOf('\n') + 1), 'base64').toString());
      return sessions.find((s) => s.project_path === PROJECT && s.overlay_path && s.status === 'active');
    }, 15000, 250);
    log('  agnt run session', session.code);
    await conn.req(`SESSION ATTACH ${PROJECT}`);
    await conn.req(`PROXY STOP ${env.PROXY_ID}`).catch(() => {});
    await conn.req(`PROXY START ${env.PROXY_ID} http://127.0.0.1:${env.UPSTREAM_PORT} ${env.PROXY_PORT}`, {path: PROJECT});
    return {stop};
  } catch (e) {
    stop();
    let tail = '';
    try { tail = fs.readFileSync(PTY_LOG, 'utf8').slice(-1500); } catch { /* none */ }
    throw new Error(e.message + '\n--- agnt run terminal ---\n' + tail);
  }
}
