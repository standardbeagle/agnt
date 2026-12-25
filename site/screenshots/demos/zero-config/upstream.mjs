// The zero-config demo's stage, all on loopback and all throwaway:
//
//   world    /tmp/zc-world: a HOME with its own XDG state, config and runtime
//            dirs and its own agnt daemon socket.
//   project  ~/updraft-kites: an ordinary Vite project with an `npm run dev`
//            script and no .agnt.kdl (a copy of app/, with npm ci run).
//   terminal ttyd on 127.0.0.1:18391, a bash in the project with this
//            checkout's agnt and one coding tool, the scripted stand-in
//            `claude`, on PATH.
//   page     http://127.0.0.1:18390/: the desk the camera films.
//
// GET /state answers what the take checks, from the OS and agnt itself: which
// addresses listen (/proc/net/tcp), the agnt proxies of the world's daemon,
// the dev server's own output, and every message agnt typed into the AI.
import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE_PORT = 18390, TTY_PORT = 18391, DEV_PORT = 18392;
const W = '/tmp/zc-world';
const HOME = path.join(W, 'home');
const PROJECT = path.join(HOME, 'updraft-kites');
const SOCK = path.join(W, 'agnt.sock');
const AI_LOG = path.join(W, 'ai.jsonl');

const agnt = execFileSync('sh', ['-c', 'command -v agnt']).toString().trim();
const node = fs.realpathSync(process.execPath);
const ttyd = execFileSync('sh', ['-c', 'command -v ttyd']).toString().trim();

let stopping = false;
const kids = [];
const run = (cmd, args, opts = {}) => {
  const c = spawn(cmd, args, {stdio: ['ignore', 'inherit', 'inherit'], ...opts});
  kids.push(c);
  c.on('exit', (code, sig) => { if (!stopping) console.error(`zero-config upstream: ${cmd} exited (${code ?? sig})`); });
  return c;
};

// ---- the world -------------------------------------------------------------
fs.rmSync(W, {recursive: true, force: true});
for (const d of ['bin', 'home', 'state', 'config', 'run', 'tmp']) fs.mkdirSync(path.join(W, d), {recursive: true, mode: 0o700});
for (const [name, target] of [['agnt', agnt], ['node', node]]) fs.symlinkSync(target, path.join(W, 'bin', name));
// npm runs from its own package, so the world's PATH holds no other tools.
const npmCli = [path.join(path.dirname(node), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), '/usr/lib/node_modules/npm/bin/npm-cli.js'].find((p) => fs.existsSync(p));
if (!npmCli) throw new Error('npm-cli.js not found beside ' + node);
fs.writeFileSync(path.join(W, 'bin', 'npm'), `#!/bin/sh\nexec '${node}' '${npmCli}' "$@"\n`, {mode: 0o755});
fs.copyFileSync(path.join(here, 'claude-stub.mjs'), path.join(W, 'bin', 'claude'));
fs.chmodSync(path.join(W, 'bin', 'claude'), 0o755);

const worldEnv = {
  HOME, PATH: `${W}/bin:/usr/bin:/bin`, TERM: 'xterm-256color', LANG: 'C.UTF-8', SHELL: '/bin/bash', TMPDIR: path.join(W, 'tmp'),
  XDG_STATE_HOME: path.join(W, 'state'), XDG_CONFIG_HOME: path.join(W, 'config'), XDG_RUNTIME_DIR: path.join(W, 'run'),
  AGNT_SOCKET: SOCK, ZC_AI_LOG: AI_LOG, npm_config_update_notifier: 'false', npm_config_fund: 'false',
};
// The story is one coding tool on PATH. agnt starts the first one it finds, so
// another tool there could be started instead of the stand-in.
for (const t of ['codex', 'opencode', 'cursor-agent', 'copilot', 'aider', 'auggie', 'qwen', 'crush', 'kimi']) {
  if (worldEnv.PATH.split(':').some((d) => fs.existsSync(path.join(d, t)))) throw new Error(`${t} is on the world's PATH; the take needs exactly one coding tool`);
}
fs.cpSync(path.join(here, 'app'), PROJECT, {recursive: true, filter: (p) => !/node_modules/.test(p)});
if (fs.existsSync(path.join(PROJECT, '.agnt.kdl'))) throw new Error('the project must start without an .agnt.kdl');
execFileSync(path.join(W, 'bin', 'npm'), ['ci', '--no-audit', '--no-fund', '--loglevel=error'], {cwd: PROJECT, env: {...worldEnv, PATH: `${W}/bin:/usr/bin:/bin`}, stdio: 'inherit', timeout: 240000});

fs.writeFileSync(path.join(HOME, '.bashrc'), [
  "PS1='\\[\\e[32m\\]you\\[\\e[0m\\]:\\[\\e[34m\\]\\W\\[\\e[0m\\]$ '",
  "alias ls='ls --color=auto'",
  '',
].join('\n'));
// This world's own agnt daemon, in the background as on your machine.
run(agnt, ['daemon', 'start'], {cwd: HOME, env: worldEnv, stdio: ['ignore', 'ignore', 'ignore']});
for (let i = 0; i < 100; i++) {
  try { execFileSync(agnt, ['daemon', 'status'], {env: worldEnv, timeout: 3000, stdio: 'ignore'}); break; } catch {}
  execFileSync('sleep', ['0.2']);
  if (i === 99) throw new Error("the demo world's agnt daemon did not start");
}
const theme = JSON.stringify({background: '#0b0e14', foreground: '#d7dce5', cursor: '#d7dce5', selectionBackground: '#2b3550'});
fs.writeFileSync(path.join(W, 'shell.sh'), `#!/bin/bash
exec env -i ${Object.entries(worldEnv).map(([k, v]) => `${k}='${v}'`).join(' ')} \\
  tmux -S ${W}/tmux.sock -f ${W}/tmux.conf new-session -A -s main "bash --noprofile --rcfile ${HOME}/.bashrc -i"
`, {mode: 0o755});
// tmux keeps the session alive between takes: the launch and the audit are
// two shots of one running session. No status line, no prefix in play.
fs.writeFileSync(path.join(W, 'tmux.conf'), 'set -g status off\nset -g default-terminal "tmux-256color"\nset -g escape-time 0\nset -g window-size latest\n');
run(ttyd, ['-i', 'lo', '-p', String(TTY_PORT), '-W', '-w', PROJECT,
  '-t', 'fontSize=17', '-t', `theme=${theme}`, '-t', 'disableLeaveAlert=true', '-t', 'disableResizeOverlay=true',
  path.join(W, 'shell.sh')], {stdio: ['ignore', 'ignore', 'ignore']});

// ---- what the take checks --------------------------------------------------
const listeners = () => {
  const out = {};
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let txt = '';
    try { txt = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of txt.split('\n').slice(1)) {
      const p = line.trim().split(/\s+/);
      if (p.length < 4 || p[3] !== '0A') continue; // LISTEN
      const [a, port] = p[1].split(':');
      out[parseInt(port, 16)] = a.length === 8 ? [3, 2, 1, 0].map((i) => parseInt(a.slice(i * 2, i * 2 + 2), 16)).join('.')
        : (a === '00000000000000000000000001000000' ? '::1' : /^0+$/.test(a) ? '::' : 'ipv6');
    }
  }
  return out;
};
// One request to the world's daemon; resolves to the decoded reply body.
const daemon = (line, data) => new Promise((resolve) => {
  const c = net.createConnection(SOCK);
  let buf = '';
  const done = (v) => { c.destroy(); resolve(v); };
  const b64 = data === undefined ? '' : Buffer.from(JSON.stringify(data)).toString('base64');
  c.on('connect', () => c.write(`${line}${b64 ? ` -- ${b64.length}\n${b64}` : ''};;\n`));
  c.on('data', (d) => {
    buf += d;
    const i = buf.indexOf(';;');
    if (i < 0) return;
    const r = buf.slice(0, i).trim(), nl = r.indexOf('\n');
    if (nl < 0) return done({raw: r});
    const body = Buffer.from(r.slice(nl + 1), 'base64').toString('utf8');
    try { done(JSON.parse(body)); } catch { done({raw: body}); }
  });
  c.on('error', (e) => done({raw: 'ERR ' + e.message}));
  setTimeout(() => done({raw: 'ERR timeout'}), 4000);
});
// The running stand-in, from the process table: node running the world's `claude`.
const aiPid = () => {
  for (const pid of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try { if (fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')[1] === path.join(W, 'bin', 'claude')) return Number(pid); } catch {}
  }
  return null;
};
const state = async () => {
  const l = listeners();
  const px = ((await daemon('PROXY LIST', {global: true})).proxies || [])[0];
  const pr = ((await daemon('PROC LIST', {global: true})).processes || [])[0];
  const port = px ? Number(px.listen_addr.split(':').pop()) : 0;
  return {
    aiPid: aiPid(), dev: l[DEV_PORT] || null, devPort: DEV_PORT, devProc: pr ? pr.id : null,
    // agnt names the proxy; the kernel says what it really listens on.
    proxy: px && l[port] ? {addr: `${l[port]}:${port}`, port, host: l[port], target: px.target_url} : null,
    kdl: (() => { try { return fs.readFileSync(path.join(PROJECT, '.agnt.kdl'), 'utf8'); } catch { return null; } })(),
    ai: (() => { try { return fs.readFileSync(AI_LOG, 'utf8').trim().split('\n').filter(Boolean).map((x) => JSON.parse(x)); } catch { return []; } })(),
  };
};
// The dev server's own output, as agnt captured it.
const devOutput = async () => {
  const id = ((await daemon('PROC LIST', {global: true})).processes || [])[0]?.id;
  return id ? (await daemon(`PROC OUTPUT ${id}`)).raw || '' : '';
};

const page = fs.readFileSync(path.join(here, 'desk.html'), 'utf8').replaceAll('__TTY__', `http://127.0.0.1:${TTY_PORT}/`);
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (o) => { res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(o)); };
  if (u.pathname === '/') { res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}); res.end(page); return; }
  if (u.pathname === '/state') return json(await state());
  if (u.pathname === '/app') {
    // The audit take opens the same proxy agnt made, at the top of a page.
    const {proxy} = await state();
    res.writeHead(proxy ? 302 : 503, proxy ? {Location: `http://localhost:${proxy.port}/`} : {}); res.end(); return;
  }
  if (u.pathname === '/dev-output') return json({text: await devOutput()});
  res.writeHead(404); res.end('not found');
}).listen(PAGE_PORT, '127.0.0.1', () => console.log(`zero-config stage on http://127.0.0.1:${PAGE_PORT}/`));

const stop = () => {
  if (stopping) return;
  stopping = true;
  try { execFileSync('tmux', ['-S', path.join(W, 'tmux.sock'), 'kill-server'], {timeout: 5000, stdio: 'ignore'}); } catch {}
  try { execFileSync(agnt, ['daemon', 'stop'], {env: worldEnv, timeout: 8000, stdio: 'ignore'}); } catch {}
  for (const k of kids) { try { k.kill('SIGTERM'); } catch {} }
  setTimeout(() => { fs.rmSync(W, {recursive: true, force: true}); process.exit(0); }, 400);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
