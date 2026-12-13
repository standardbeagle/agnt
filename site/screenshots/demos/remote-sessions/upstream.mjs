// The remote-sessions demo's stage, all on loopback:
//
//   devbox   a real OpenSSH server (/usr/sbin/sshd, unprivileged, its own host
//            key and authorized key) on 127.0.0.1:18333. Every command it runs
//            gets a clean environment: this checkout's agnt first on PATH, its
//            own agnt daemon socket and state, and the scripted AI stub.
//   link     a TCP relay on 127.0.0.1:18334 in front of devbox. POST /drop cuts
//            every open connection and refuses new ones for a while: the
//            "Wi-Fi drops" in the video is this, a real dropped TCP link.
//   laptop   ttyd on 127.0.0.1:18331, a bash in ~/harbor-shop with its own HOME
//            whose ~/.ssh/config names the host devbox (via the relay) and whose
//            known_hosts pins devbox's host key.
//   page     http://127.0.0.1:8131/: the desk the camera films (terminal windows
//            around ttyd iframes, a link pill that reads the relay's real state).
//
// GET /state answers what the take checks: whether the link is up, how many
// client connections the relay holds, the AI stub's progress (a file the stub
// writes on devbox), and the session list from devbox's own daemon.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE_PORT = 8131, TTY_PORT = 18331, SSHD_PORT = 18333, LINK_PORT = 18334;
// devbox's world. Fixed paths: the take types the project path on camera.
const DEV = '/tmp/rs-devbox';
const PROJECT = '/tmp/harbor-shop';
const LAPTOP = path.join(DEV, 'laptop');
const CLIENT_DIR = path.join(LAPTOP, 'harbor-shop');

const agnt = execFileSync('sh', ['-c', 'command -v agnt']).toString().trim();
if (!agnt) throw new Error('agnt is not on PATH');

const kids = [];
const run = (cmd, args, opts = {}) => {
  const c = spawn(cmd, args, {stdio: ['ignore', 'inherit', 'inherit'], ...opts});
  kids.push(c);
  c.on('exit', (code, sig) => { if (!stopping) console.error(`remote-sessions upstream: ${cmd} exited (${code ?? sig})`); });
  return c;
};

const devEnv = () => ({
  AGNT_SOCKET: path.join(DEV, 'devbox.sock'),
  XDG_STATE_HOME: path.join(DEV, 'devbox-state'),
  XDG_CONFIG_HOME: path.join(DEV, 'devbox-config'),
  XDG_RUNTIME_DIR: path.join(DEV, 'devbox-run'),
});

// ---- devbox ----------------------------------------------------------------
fs.rmSync(DEV, {recursive: true, force: true});
fs.rmSync(PROJECT, {recursive: true, force: true});
for (const d of ['bin', 'devbox-home', 'devbox-state', 'devbox-config', 'devbox-run', 'laptop/.ssh', 'laptop/run', 'laptop/harbor-shop']) {
  fs.mkdirSync(path.join(DEV, d), {recursive: true, mode: 0o700});
}
fs.mkdirSync(PROJECT, {recursive: true});
fs.mkdirSync(path.join(PROJECT, 'tests', 'checkout'), {recursive: true});
fs.symlinkSync(agnt, path.join(DEV, 'bin', 'agnt'));
fs.copyFileSync(path.join(here, 'claude-stub.sh'), path.join(DEV, 'bin', 'claude'));
fs.chmodSync(path.join(DEV, 'bin', 'claude'), 0o755);

const SFTP = ['/usr/lib/openssh/sftp-server', '/usr/libexec/openssh/sftp-server', '/usr/libexec/sftp-server'].find((f) => fs.existsSync(f));
if (!SFTP) throw new Error('no sftp-server on this host');
// Runs every command devbox is asked to run, in devbox's clean environment.
fs.writeFileSync(path.join(DEV, 'bin', 'devbox-cmd'), `#!/bin/sh
c="$RS_CMD"; unset RS_CMD
case "$c" in
  sftp|internal-sftp|*sftp-server*) exec ${SFTP} ;;
  "") exec /bin/sh -i ;;
  *) exec /bin/sh -c "$c" ;;
esac
`, {mode: 0o755});
const keygen = (f) => execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'demo', '-f', f]);
keygen(path.join(DEV, 'hostkey'));
keygen(path.join(LAPTOP, '.ssh', 'id_ed25519'));
fs.copyFileSync(path.join(LAPTOP, '.ssh', 'id_ed25519.pub'), path.join(DEV, 'authorized_keys'));

const env = devEnv();
const envArgs = [
  `HOME=${DEV}/devbox-home`, `PATH=${DEV}/bin:/usr/bin:/bin`, 'TERM=xterm-256color', 'LANG=C.UTF-8',
  ...Object.entries(env).map(([k, v]) => `${k}=${v}`),
  `RS_PROGRESS=${DEV}/progress`, `RS_FINISH=${DEV}/finish`,
  "PS1='devbox:harbor-shop$ '",
].join(' ');
fs.writeFileSync(path.join(DEV, 'sshd_config'), [
  `Port ${SSHD_PORT}`, 'ListenAddress 127.0.0.1',
  `HostKey ${DEV}/hostkey`, `AuthorizedKeysFile ${DEV}/authorized_keys`, `PidFile ${DEV}/sshd.pid`,
  'UsePAM no', 'StrictModes no', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no',
  'AllowTcpForwarding yes', 'AllowStreamLocalForwarding yes', `Subsystem sftp ${SFTP}`,
  // The user's own shell runs this line; env -i hands every command devbox's
  // clean environment instead of the runner's profile.
  `ForceCommand cd ${DEV}/devbox-home && exec env -i ${envArgs} RS_CMD="$SSH_ORIGINAL_COMMAND" ${DEV}/bin/devbox-cmd`,
  '',
].join('\n'));
run('/usr/sbin/sshd', ['-D', '-e', '-f', path.join(DEV, 'sshd_config')], {stdio: ['ignore', 'ignore', 'inherit']});

// ---- the link: a relay we can cut ------------------------------------------
const link = {up: true, downSince: 0, conns: new Set()};
net.createServer((c) => {
  if (!link.up) { c.destroy(); return; }
  const s = net.connect(SSHD_PORT, '127.0.0.1');
  const pair = {c, s};
  link.conns.add(pair);
  const end = () => { c.destroy(); s.destroy(); link.conns.delete(pair); };
  c.on('error', end); s.on('error', end); c.on('close', end); s.on('close', end);
  c.pipe(s); s.pipe(c);
}).listen(LINK_PORT, '127.0.0.1');
const drop = (ms) => {
  link.up = false; link.downSince = Date.now();
  for (const {c, s} of [...link.conns]) { c.destroy(); s.destroy(); }
  link.conns.clear();
  setTimeout(() => { link.up = true; link.downSince = 0; }, ms);
};

// ---- the laptop: ssh config and a terminal ---------------------------------
const hostPub = fs.readFileSync(path.join(DEV, 'hostkey.pub'), 'utf8').trim().split(/\s+/).slice(0, 2).join(' ');
fs.writeFileSync(path.join(LAPTOP, '.ssh', 'known_hosts'), `[127.0.0.1]:${LINK_PORT} ${hostPub}\n`);
fs.writeFileSync(path.join(LAPTOP, '.ssh', 'config'), [
  'Host devbox', '  HostName 127.0.0.1', `  Port ${LINK_PORT}`, `  User ${os.userInfo().username}`,
  '  IdentityFile ~/.ssh/id_ed25519', '',
].join('\n'));
fs.writeFileSync(path.join(LAPTOP, '.bashrc'), "PS1='laptop:harbor-shop$ '\n");
const ttydTheme = JSON.stringify({background: '#0b0e14', foreground: '#d6dbe5', cursor: '#e6e9ef', green: '#4ade80', red: '#f87171', yellow: '#fbbf24', blue: '#7aa2f7', cyan: '#67e8f9'});
// ttyd 1.7.7 segfaults on a long argv (many -t options plus the command):
// the laptop's shell lives in a script, and ttyd gets four options.
fs.writeFileSync(path.join(LAPTOP, 'shell.sh'), `#!/bin/sh
exec env -i HOME=${LAPTOP} PATH=${path.dirname(agnt)}:/usr/bin:/bin TERM=xterm-256color LANG=C.UTF-8 \\
  XDG_RUNTIME_DIR=${LAPTOP}/run XDG_STATE_HOME=${LAPTOP}/state XDG_CONFIG_HOME=${LAPTOP}/config \\
  bash --noprofile --rcfile ${LAPTOP}/.bashrc -i
`, {mode: 0o755});
run('ttyd', [
  '-i', 'lo', '-p', String(TTY_PORT), '-W', '-w', CLIENT_DIR,
  '-t', 'fontSize=19', '-t', `theme=${ttydTheme}`, '-t', 'disableLeaveAlert=true', '-t', 'disableResizeOverlay=true',
  path.join(LAPTOP, 'shell.sh'),
], {stdio: ['ignore', 'ignore', 'ignore']});

// ---- what the take checks --------------------------------------------------
const sessions = () => {
  try {
    const out = execFileSync(agnt, ['session', 'hosts', '--global'], {env: {...process.env, ...devEnv()}, timeout: 5000}).toString();
    return out.split('\n').filter((l) => /harbor-shop/.test(l)).length;
  } catch { return -1; }
};
const progress = () => {
  try { return JSON.parse(fs.readFileSync(path.join(DEV, 'progress'), 'utf8')); } catch { return {done: 0, total: 0, finished: false}; }
};

const page = fs.readFileSync(path.join(here, 'desk.html'), 'utf8').replaceAll('__TTY__', `http://127.0.0.1:${TTY_PORT}/`);
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (o) => { res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(o)); };
  if (u.pathname === '/') { res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}); res.end(page); return; }
  if (u.pathname === '/state') {
    json({link: link.up ? 'up' : 'down', downMs: link.up ? 0 : Date.now() - link.downSince, conns: link.conns.size, progress: progress(), sessions: u.searchParams.has('sessions') ? sessions() : undefined});
    return;
  }
  if (u.pathname === '/drop' && req.method === 'POST') { drop(Number(u.searchParams.get('ms')) || 4500); json({ok: true}); return; }
  if (u.pathname === '/finish' && req.method === 'POST') { fs.writeFileSync(path.join(DEV, 'finish'), ''); json({ok: true}); return; }
  res.writeHead(404); res.end('not found');
}).listen(PAGE_PORT, '127.0.0.1', () => console.log(`remote-sessions stage on http://127.0.0.1:${PAGE_PORT}/`));

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  try { execFileSync(agnt, ['daemon', 'stop'], {env: {...process.env, ...devEnv()}, timeout: 8000, stdio: 'ignore'}); } catch {}
  for (const k of kids) { try { k.kill('SIGTERM'); } catch {} }
  setTimeout(() => {
    fs.rmSync(DEV, {recursive: true, force: true});
    fs.rmSync(PROJECT, {recursive: true, force: true});
    process.exit(0);
  }, 400);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
