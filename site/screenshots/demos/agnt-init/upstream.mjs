// The agnt-init demo's stage, all on loopback and all throwaway:
//
//   world    /tmp/in-world: a HOME with its own XDG state, config and runtime
//            dirs and its own agnt daemon socket, so `agnt allow` approvals
//            land in a scratch store and never touch the user's real one.
//   project  ~/orders: an API, a worker and a web page in plain folders, with
//            no package.json, so agnt's automatic first-run setup cannot
//            configure it and `agnt init` opens the AI in setup mode.
//   terminal ttyd on 127.0.0.1:18461, a bash in ~/orders with this checkout's
//            agnt and the scripted AI stand-in (`claude`) first on PATH.
//   page     http://127.0.0.1:8261/: the desk the camera films.
//
// GET /state answers what the take checks, from the OS: the app's processes
// (pid, start time and arguments from /proc), listening sockets from
// /proc/net/tcp, .agnt.kdl as it is on disk, and whether the approval agnt
// recorded matches that file.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn, execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE_PORT = 8261, TTY_PORT = 18461, PROXY_PORT = 18464;
const W = '/tmp/in-world';
const HOME = path.join(W, 'home');
const PROJECT = path.join(HOME, 'orders');
const STAGE = path.join(W, 'stage');

const agnt = execFileSync('sh', ['-c', 'command -v agnt']).toString().trim();
if (!agnt) throw new Error('agnt is not on PATH');
const node = process.execPath;

let stopping = false;
const kids = [];
const run = (cmd, args, opts = {}) => {
  const c = spawn(cmd, args, {stdio: ['ignore', 'inherit', 'inherit'], ...opts});
  kids.push(c);
  c.on('exit', (code, sig) => { if (!stopping) console.error(`agnt-init upstream: ${cmd} exited (${code ?? sig})`); });
  return c;
};

const worldEnv = {
  HOME, PATH: `${W}/bin:${path.dirname(node)}:/usr/bin:/bin`, TERM: 'xterm-256color', LANG: 'C.UTF-8', GIT_PAGER: 'cat', PAGER: 'cat',
  XDG_STATE_HOME: path.join(W, 'state'), XDG_CONFIG_HOME: path.join(W, 'config'), XDG_RUNTIME_DIR: path.join(W, 'run'),
  AGNT_SOCKET: path.join(W, 'agnt.sock'), IN_STAGE: STAGE, IN_AI: path.join(STAGE, 'ai'),
  GIT_AUTHOR_NAME: 'Sam Rivera', GIT_AUTHOR_EMAIL: 'sam@example.invalid',
  GIT_COMMITTER_NAME: 'Sam Rivera', GIT_COMMITTER_EMAIL: 'sam@example.invalid',
};

// The app's node processes running in the project: pid, start time in clock
// ticks since boot, and the worker's --every argument, all from /proc.
const procs = () => {
  const out = {};
  for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    try {
      if (!fs.readlinkSync(`/proc/${pid}/cwd`).startsWith(PROJECT)) continue;
      const argv = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      if (path.basename(argv[0]) !== 'node') continue;
      const name = (argv[1] || '').split('/')[0];
      if (!['api', 'worker', 'web', 'mail'].includes(name)) continue;
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const start = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
      const every = argv.includes('--every') ? argv[argv.indexOf('--every') + 1] : undefined;
      out[name] = {pid: Number(pid), start, every};
    } catch {} // gone between readdir and read
  }
  return out;
};
// Only this world's own app processes, by working directory: none may outlive
// the stage, or the next take would find them already running.
const killLeftovers = () => { for (const p of Object.values(procs())) { try { process.kill(p.pid, 'SIGTERM'); } catch {} } };

// ---- the world -------------------------------------------------------------
killLeftovers();
fs.rmSync(W, {recursive: true, force: true});
for (const d of ['bin', 'home', 'state', 'config', 'run', 'stage']) fs.mkdirSync(path.join(W, d), {recursive: true, mode: 0o700});
fs.symlinkSync(agnt, path.join(W, 'bin', 'agnt'));
fs.copyFileSync(path.join(here, 'claude-stub.sh'), path.join(W, 'bin', 'claude'));
fs.chmodSync(path.join(W, 'bin', 'claude'), 0o755);
fs.cpSync(path.join(here, 'ai'), path.join(STAGE, 'ai'), {recursive: true});
fs.cpSync(path.join(here, 'app'), PROJECT, {recursive: true});
const git = (...args) => execFileSync('git', args, {cwd: PROJECT, env: worldEnv, stdio: ['ignore', 'pipe', 'pipe']}).toString();
git('init', '-q', '-b', 'main');
git('add', '-A');
git('commit', '-q', '-m', 'Orders: API, worker and web page');

fs.writeFileSync(path.join(HOME, '.bashrc'), "PS1='\\[\\e[32m\\]you\\[\\e[0m\\]:\\[\\e[34m\\]\\W\\[\\e[0m\\]$ '\nalias ls='ls --color=auto'\ncd ~/orders\n");
fs.writeFileSync(path.join(HOME, '.gitconfig'), '[color]\n\tui = always\n');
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
  '-t', 'fontSize=17', '-t', `theme=${ttydTheme}`, '-t', 'disableLeaveAlert=true', '-t', 'disableResizeOverlay=true',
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
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const approved = (config) => {
  if (!config) return false;
  const want = createHash('sha256').update(config).digest('hex');
  const dir = path.join(W, 'state', 'agnt', 'allow');
  try { return fs.readdirSync(dir).some((f) => read(path.join(dir, f)) === want); } catch { return false; }
};
const sessions = () => {
  try {
    const out = execFileSync(agnt, ['session', 'list', '--global'], {env: worldEnv, timeout: 5000, stdio: ['ignore', 'pipe', 'pipe']}).toString();
    return /No active sessions/.test(out) ? 0 : 1;
  } catch { return -1; }
};
const state = (full) => {
  const l = listeners();
  const config = read(path.join(PROJECT, '.agnt.kdl'));
  return {
    ...procs(), proxy: l[PROXY_PORT] || null,
    listening: Object.fromEntries([18462, 18463, 18464, 18465].map((p) => [p, l[p] || null])),
    seeded: fs.existsSync(path.join(PROJECT, 'data', 'orders.json')),
    config, approved: approved(config),
    aiSaw: read(path.join(STAGE, 'ai-saw.txt')).trim(),
    aiExits: read(path.join(STAGE, 'ai-exits.txt')).trim(),
    setupPrompt: /agnt first-run setup/.test(read(path.join(STAGE, 'setup-prompt.txt'))),
    sessions: full ? sessions() : undefined,
  };
};

const page = fs.readFileSync(path.join(here, 'desk.html'), 'utf8').replaceAll('__TTY__', `http://127.0.0.1:${TTY_PORT}/`);
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/') { res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}); res.end(page); return; }
  if (u.pathname === '/state') {
    res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify(state(u.searchParams.has('full'))));
    return;
  }
  res.writeHead(404); res.end('not found');
}).listen(PAGE_PORT, '127.0.0.1', () => console.log(`agnt-init stage on http://127.0.0.1:${PAGE_PORT}/`));

const stop = () => {
  if (stopping) return;
  stopping = true;
  try { execFileSync(agnt, ['daemon', 'stop'], {env: worldEnv, timeout: 8000, stdio: 'ignore'}); } catch {}
  killLeftovers();
  for (const k of kids) { try { k.kill('SIGTERM'); } catch {} }
  setTimeout(() => { fs.rmSync(W, {recursive: true, force: true}); process.exit(0); }, 400);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
