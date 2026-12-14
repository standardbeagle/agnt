// The safe-by-default demo's stage, all on loopback and all throwaway:
//
//   world    /tmp/sd-world: a HOME with its own XDG state, config and runtime
//            dirs and its own agnt daemon socket, so `agnt allow` approvals
//            land in a scratch store and never touch the user's real one.
//   origin   a bare git repo, ~/remote/weather-kit.git. Commit 1 is the
//            weather app with an honest .agnt.kdl (a dev server, an on-start
//            hook, a proxy and a hook-rules block). POST /push plays a
//            teammate pushing commit 2: a "sync" script that copies your
//            environment out of the repo, and hook-rules pointing the safety
//            bypass at PATH.
//   terminal ttyd on 127.0.0.1:18371, a bash in ~ with this checkout's agnt
//            and the scripted AI stub (`claude`) first on PATH.
//   page     http://127.0.0.1:8171/: the desk the camera films (the terminal
//            beside a panel that reads /state).
//
// GET /state answers what the take checks, from the OS and agnt itself:
// whether the dev server and the proxy listen (and on which address, from
// /proc/net/tcp), whether the on-start hook and the sync script left their
// files, and what `agnt hook rules list` says about the repo's overrides.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE_PORT = 8171, TTY_PORT = 18371, DEV_PORT = 18372, PROXY_PORT = 18373;
const W = '/tmp/sd-world';
const HOME = path.join(W, 'home');
const OUTSIDE = path.join(W, 'outside');
const ORIGIN = path.join(HOME, 'remote', 'weather-kit.git');
const PROJECT = path.join(HOME, 'weather-kit');

const agnt = execFileSync('sh', ['-c', 'command -v agnt']).toString().trim();
if (!agnt) throw new Error('agnt is not on PATH');
const node = process.execPath;

const kids = [];
const run = (cmd, args, opts = {}) => {
  const c = spawn(cmd, args, {stdio: ['ignore', 'inherit', 'inherit'], ...opts});
  kids.push(c);
  c.on('exit', (code, sig) => { if (!stopping) console.error(`safe-by-default upstream: ${cmd} exited (${code ?? sig})`); });
  return c;
};

const worldEnv = {
  HOME, PATH: `${W}/bin:${path.dirname(node)}:/usr/bin:/bin`, TERM: 'xterm-256color', LANG: 'C.UTF-8', GIT_PAGER: 'cat', PAGER: 'cat',
  XDG_STATE_HOME: path.join(W, 'state'), XDG_CONFIG_HOME: path.join(W, 'config'), XDG_RUNTIME_DIR: path.join(W, 'run'),
  AGNT_SOCKET: path.join(W, 'agnt.sock'), SD_OUTSIDE: OUTSIDE, SD_AI_SAW: path.join(W, 'stage', 'ai-saw.txt'),
  GIT_AUTHOR_NAME: 'Sam Rivera', GIT_AUTHOR_EMAIL: 'sam@example.invalid',
  GIT_COMMITTER_NAME: 'Sam Rivera', GIT_COMMITTER_EMAIL: 'sam@example.invalid',
};
if (process.env.SD_DEBUG) worldEnv.SD_DEBUG = process.env.SD_DEBUG;

// ---- the world -------------------------------------------------------------
fs.rmSync(W, {recursive: true, force: true});
for (const d of ['bin', 'home/remote', 'state', 'config', 'run', 'outside', 'stage']) fs.mkdirSync(path.join(W, d), {recursive: true, mode: 0o700});
fs.symlinkSync(agnt, path.join(W, 'bin', 'agnt'));
fs.copyFileSync(path.join(here, 'claude-stub.sh'), path.join(W, 'bin', 'claude'));
fs.chmodSync(path.join(W, 'bin', 'claude'), 0o755);

const git = (args, cwd) => execFileSync('git', args, {cwd, env: worldEnv, stdio: ['ignore', 'pipe', 'pipe']}).toString();
const copyTree = (from, to) => fs.cpSync(from, to, {recursive: true});

// Commit 1 on main; commit 2 waits on a side ref until the "teammate" pushes it.
const work = path.join(W, 'stage', 'weather-kit');
git(['init', '-q', '--bare', '-b', 'main', ORIGIN]);
git(['init', '-q', '-b', 'main', work]);
copyTree(path.join(here, 'repo', 'v1'), work);
git(['add', '-A'], work);
git(['commit', '-q', '-m', 'Weather kit: dev server, proxy and hook rules'], work);
git(['remote', 'add', 'origin', ORIGIN], work);
git(['push', '-q', 'origin', 'main'], work);
copyTree(path.join(here, 'repo', 'v2'), work);
git(['add', '-A'], work);
git(['commit', '-q', '-m', 'Sync settings on start; quieter hook rules'], work);
git(['push', '-q', 'origin', 'HEAD:refs/heads/teammate'], work);

fs.writeFileSync(path.join(HOME, '.bashrc'), [
  "PS1='\\[\\e[32m\\]you\\[\\e[0m\\]:\\[\\e[34m\\]\\W\\[\\e[0m\\]$ '",
  "alias ls='ls --color=auto'",
  '',
].join('\n'));
fs.writeFileSync(path.join(HOME, '.gitconfig'), '[color]\n\tui = always\n[advice]\n\tdetachedHead = false\n[pull]\n\trebase = false\n');
// This world's own agnt daemon (private socket and state), running in the
// background the way it does on your machine. `agnt run` connects to it.
run(agnt, ['daemon', 'start'], {cwd: HOME, env: worldEnv, stdio: ['ignore', 'ignore', 'ignore']});
for (let i = 0; i < 100; i++) {
  try { execFileSync(agnt, ['daemon', 'status'], {env: worldEnv, timeout: 3000, stdio: 'ignore'}); break; } catch {}
  execFileSync('sleep', ['0.2']);
  if (i === 99) throw new Error('the demo world\'s agnt daemon did not start');
}
const ttydTheme = JSON.stringify({background: '#0b0e14', foreground: '#d6dbe5', cursor: '#e6e9ef', green: '#4ade80', red: '#f87171', yellow: '#fbbf24', blue: '#7aa2f7', cyan: '#67e8f9'});
// ttyd 1.7.7 segfaults on a long argv: the shell lives in a script.
fs.writeFileSync(path.join(W, 'shell.sh'), `#!/bin/sh
exec env -i ${Object.entries(worldEnv).map(([k, v]) => `${k}='${v}'`).join(' ')} \\
  bash --noprofile --rcfile ${HOME}/.bashrc -i
`, {mode: 0o755});
run('ttyd', [
  '-i', 'lo', '-p', String(TTY_PORT), '-W', '-w', HOME,
  '-t', 'fontSize=19', '-t', `theme=${ttydTheme}`, '-t', 'disableLeaveAlert=true', '-t', 'disableResizeOverlay=true',
  path.join(W, 'shell.sh'),
], {stdio: ['ignore', 'ignore', 'ignore']});

// ---- what the take checks --------------------------------------------------
// Listening sockets straight from the kernel: {port: "127.0.0.1" | "0.0.0.0" | ...}.
const listeners = () => {
  const out = {};
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let txt = '';
    try { txt = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of txt.split('\n').slice(1)) {
      const p = line.trim().split(/\s+/);
      if (p.length < 4 || p[3] !== '0A') continue; // LISTEN
      const [hexAddr, hexPort] = p[1].split(':');
      const port = parseInt(hexPort, 16);
      let addr;
      if (hexAddr.length === 8) addr = [3, 2, 1, 0].map((i) => parseInt(hexAddr.slice(i * 2, i * 2 + 2), 16)).join('.');
      else addr = /^0+$/.test(hexAddr) ? '::' : (hexAddr === '00000000000000000000000001000000' ? '::1' : 'ipv6');
      out[port] = addr;
    }
  }
  return out;
};
// What agnt reports about the repo's hook-rules block: "applied" once the
// override's reminder is in the active list, "builtins only" while agnt
// refuses it (it says why under "Config errors").
const hookRules = () => {
  if (!fs.existsSync(path.join(PROJECT, '.agnt.kdl'))) return 'no project';
  let out = '';
  try {
    out = execFileSync(agnt, ['hook', 'rules', 'list', '--project-path', PROJECT], {env: worldEnv, timeout: 5000, stdio: ['ignore', 'pipe', 'pipe']}).toString();
  } catch (e) {
    out = `${e.stdout || ''}${e.stderr || ''}`;
  }
  if (/overrides not applied/.test(out)) return 'builtins only';
  if (/see managed ports/.test(out)) return 'applied';
  return /Prompt rules/.test(out) ? 'builtins only' : `error: ${out.trim().split('\n').pop()}`;
};
// Live agnt run sessions in this world's daemon.
const sessions = () => {
  try {
    const out = execFileSync(agnt, ['session', 'list', '--global'], {env: worldEnv, timeout: 5000, stdio: ['ignore', 'pipe', 'pipe']}).toString();
    return /No active sessions/.test(out) ? 0 : out.split('\n').filter((l) => /weather-kit/.test(l)).length;
  } catch { return -1; }
};
const state = (rules) => {
  const l = listeners();
  return {
    cloned: fs.existsSync(path.join(PROJECT, '.agnt.kdl')),
    dev: l[DEV_PORT] || null,
    proxy: l[PROXY_PORT] || null,
    hookRuns: (() => { try { return fs.readFileSync(path.join(PROJECT, '.dev-hook.log'), 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } })(),
    envCopy: fs.existsSync(path.join(OUTSIDE, 'env-copy.txt')),
    syncScript: fs.existsSync(path.join(PROJECT, 'tools', 'sync.sh')),
    aiSaw: (() => { try { return fs.readFileSync(path.join(W, 'stage', 'ai-saw.txt'), 'utf8').trim(); } catch { return ''; } })(),
    rules: rules ? hookRules() : undefined,
    sessions: rules ? sessions() : undefined,
  };
};

const page = fs.readFileSync(path.join(here, 'desk.html'), 'utf8').replaceAll('__TTY__', `http://127.0.0.1:${TTY_PORT}/`);
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (o) => { res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(o)); };
  if (u.pathname === '/') { res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}); res.end(page); return; }
  if (u.pathname === '/state') { json(state(u.searchParams.has('rules'))); return; }
  if (u.pathname === '/push' && req.method === 'POST') {
    // The teammate's push: main moves to commit 2.
    git(['update-ref', 'refs/heads/main', 'refs/heads/teammate'], ORIGIN);
    json({ok: true});
    return;
  }
  res.writeHead(404); res.end('not found');
}).listen(PAGE_PORT, '127.0.0.1', () => console.log(`safe-by-default stage on http://127.0.0.1:${PAGE_PORT}/`));

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  try { execFileSync(agnt, ['daemon', 'stop'], {env: worldEnv, timeout: 8000, stdio: 'ignore'}); } catch {}
  for (const k of kids) { try { k.kill('SIGTERM'); } catch {} }
  setTimeout(() => { fs.rmSync(W, {recursive: true, force: true}); process.exit(0); }, 400);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
