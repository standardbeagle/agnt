// The outbox-email demo's stage, all on loopback and all throwaway:
//
//   world    /tmp/oe-world: a HOME with its own XDG state, config and runtime
//            dirs and its own agnt daemon socket.
//   project  ~/chain-and-cobble: a made-up bike shop (app/, with npm ci run)
//            that sends its order email with nodemailer to SMTP_HOST, and an
//            .agnt.kdl with an `outbox` block, approved with `agnt allow`.
//   terminal ttyd on 127.0.0.1:18701: `agnt run claude` in the project, with
//            the scripted stand-in (claude-stub.mjs) as `claude`.
//   shop     127.0.0.1:18702, its agnt proxy 127.0.0.1:18703, mail catcher
//            127.0.0.1:18725.
//
// GET /state on 127.0.0.1:18700 answers what the take checks, from the OS and
// agnt itself: which addresses listen (/proc/net/tcp), the outbox as agnt
// lists it, the template on disk, and every message agnt sent the AI.
import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE_PORT = 18700, TTY_PORT = 18701, DEV_PORT = 18702, PROXY_PORT = 18703, SMTP_PORT = 18725;
const W = '/tmp/oe-world';
const HOME = path.join(W, 'home');
const PROJECT = path.join(HOME, 'chain-and-cobble');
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
  c.on('exit', (code, sig) => { if (!stopping) console.error(`outbox-email upstream: ${cmd} exited (${code ?? sig})`); });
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
  AGNT_SOCKET: SOCK, OE_AI_LOG: AI_LOG, OE_SHOP_PORT: String(DEV_PORT), npm_config_update_notifier: 'false', npm_config_fund: 'false',
};
fs.cpSync(path.join(here, 'app'), PROJECT, {recursive: true, filter: (p) => !/node_modules/.test(p)});
fs.writeFileSync(path.join(PROJECT, '.agnt.kdl'), `scripts {
    shop {
        run "npm run dev"
        autostart true
        ports ${DEV_PORT}
    }
}

proxies {
    shop {
        url "http://localhost:${DEV_PORT}"
        listen-port ${PROXY_PORT}
        autostart true
    }
}

// Catch the shop's email
outbox {
    smtp-port ${SMTP_PORT}
}
`);
execFileSync(path.join(W, 'bin', 'npm'), ['ci', '--no-audit', '--no-fund', '--loglevel=error'], {cwd: PROJECT, env: {...worldEnv, PATH: `${W}/bin:/usr/bin:/bin`}, stdio: 'inherit', timeout: 240000});

fs.writeFileSync(path.join(HOME, '.bashrc'), [
  "PS1='\\[\\e[32m\\]you\\[\\e[0m\\]:\\[\\e[34m\\]\\W\\[\\e[0m\\]$ '",
  "alias ls='ls --color=auto'",
  '',
].join('\n'));
execFileSync(agnt, ['allow'], {cwd: PROJECT, env: worldEnv, stdio: 'inherit'});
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
  tmux -S ${W}/tmux.sock -f ${W}/tmux.conf new-session -A -s main "agnt run claude"
`, {mode: 0o755});
// No status line, no prefix in play.
fs.writeFileSync(path.join(W, 'tmux.conf'), 'set -g status off\nset -g default-terminal "tmux-256color"\nset -g escape-time 0\nset -g window-size latest\n');
execFileSync('bash', ['-c', `env -i ${Object.entries(worldEnv).map(([k, v]) => `${k}='${v}'`).join(' ')} tmux -S ${W}/tmux.sock -f ${W}/tmux.conf new-session -d -s main -x 76 -y 40 'agnt run claude'`], {cwd: PROJECT, stdio: 'inherit'});
run(ttyd, ['-i', 'lo', '-p', String(TTY_PORT), '-W', '-w', PROJECT,
  '-t', 'fontSize=15', '-t', `theme=${theme}`, '-t', 'disableLeaveAlert=true', '-t', 'disableResizeOverlay=true',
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
const state = async () => {
  const l = listeners();
  const box = await daemon('OUTBOX LIST', {directory: PROJECT});
  const ai = (() => { try { return fs.readFileSync(AI_LOG, 'utf8').trim().split('\n').filter(Boolean).map((x) => JSON.parse(x)); } catch { return []; } })();
  return {
    ready: !!(l[DEV_PORT] && l[PROXY_PORT] && box.active && ai.some((x) => x.started)),
    shop: l[DEV_PORT] || null, proxy: l[PROXY_PORT] || null, smtp: l[SMTP_PORT] || null, smtpAddr: box.smtp_addr || null,
    mail: box.messages || [], hint: box.hint || box.raw || null, ai,
    template: fs.readFileSync(path.join(PROJECT, 'emails', 'order.html'), 'utf8'),
  };
};

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (o) => { res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(o)); };
  if (u.pathname === '/state') return json(await state());
  if (u.pathname === '/ready') { const ok = (await state()).ready; res.writeHead(ok ? 200 : 503); res.end(String(ok)); return; }
  // The take opens the proxy agnt made, at the top of a page.
  if (u.pathname === '/app') { res.writeHead(302, {Location: `http://localhost:${PROXY_PORT}/`}); res.end(); return; }
  res.writeHead(404); res.end('not found');
}).listen(PAGE_PORT, '127.0.0.1', () => console.log(`outbox-email stage on http://127.0.0.1:${PAGE_PORT}/`));

// The world's own processes still running: those working in its directory.
const leftovers = () => fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p) && Number(p) !== process.pid).map(Number).filter((p) => {
  try { return fs.readlinkSync(`/proc/${p}/cwd`).startsWith(W + '/'); } catch { return false; }
});
const stop = async () => {
  if (stopping) return;
  stopping = true;
  try { execFileSync('tmux', ['-S', path.join(W, 'tmux.sock'), 'kill-server'], {timeout: 5000, stdio: 'ignore'}); } catch {}
  // Its session gone, the daemon stops the shop. Stopping the daemon in the
  // same moment can leave the shop running.
  for (let i = 0; i < 80 && listeners()[DEV_PORT]; i++) await new Promise((r) => setTimeout(r, 100));
  try { execFileSync(agnt, ['daemon', 'stop'], {env: worldEnv, timeout: 8000, stdio: 'ignore'}); } catch {}
  for (let i = 0; i < 30 && leftovers().length; i++) await new Promise((r) => setTimeout(r, 100));
  for (const k of kids) { try { k.kill('SIGTERM'); } catch {} }
  for (const p of leftovers()) { let cmd = ''; try { cmd = fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').replaceAll('\0', ' '); } catch {} console.error('outbox-email upstream: still running at the end:', String(p), cmd); try { process.kill(p, 'SIGKILL'); } catch {} }
  setTimeout(() => { fs.rmSync(W, {recursive: true, force: true}); process.exit(0); }, 400);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
