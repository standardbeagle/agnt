// The crawl-cart demo's stage, all on loopback and all throwaway:
//
//   world    /tmp/cc-world: a HOME with its own XDG state, config and runtime
//            dirs, its own agnt daemon socket and a dev license (Pro). A dev
//            license works only in a dev build of agnt (make build); a release
//            build refuses it and the stage does not start.
//   project  ~/kettle-lane: a made-up tea shop (app/) with its cart model in
//            models/, and an .agnt.kdl whose crawl block says the shop may be
//            broken freely, approved with `agnt allow`.
//   terminal ttyd on 127.0.0.1:18921: `agnt run claude` in the project, with
//            the scripted stand-in (claude-stub.mjs) as `claude`.
//   shop     127.0.0.1:18922, its agnt proxy 127.0.0.1:18923.
//
// GET /state on 127.0.0.1:18920 answers what the take checks: which addresses
// listen (/proc/net/tcp), what the AI logged, and every crawl run on disk.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE_PORT = 18920, TTY_PORT = 18921, DEV_PORT = 18922, PROXY_PORT = 18923;
const W = '/tmp/cc-world';
const HOME = path.join(W, 'home');
const PROJECT = path.join(HOME, 'kettle-lane');
const SOCK = path.join(W, 'agnt.sock');
const AI_LOG = path.join(W, 'ai.jsonl');

const which = (name) => execFileSync('sh', ['-c', `command -v ${name}`]).toString().trim();
const agnt = which('agnt'), ttyd = which('ttyd'), statewalk = fs.realpathSync(which('statewalk'));
const node = fs.realpathSync(process.execPath);

let stopping = false;
const kids = [];
const run = (cmd, args, opts = {}) => {
  const c = spawn(cmd, args, {stdio: ['ignore', 'inherit', 'inherit'], ...opts});
  kids.push(c);
  c.on('exit', (code, sig) => { if (!stopping) console.error(`crawl-cart upstream: ${cmd} exited (${code ?? sig})`); });
  return c;
};

// ---- the world -------------------------------------------------------------
fs.rmSync(W, {recursive: true, force: true});
for (const d of ['bin', 'home', 'state', 'config', 'run', 'tmp']) fs.mkdirSync(path.join(W, d), {recursive: true, mode: 0o700});
for (const [name, target] of [['agnt', agnt], ['node', node], ['statewalk', statewalk]]) fs.symlinkSync(target, path.join(W, 'bin', name));
// The browser the crawl drives: Playwright's own Chromium, on the PATH as `chromium`.
fs.writeFileSync(path.join(W, 'bin', 'chromium'), `#!/bin/sh\nexec '${chromium.executablePath()}' "$@"\n`, {mode: 0o755});
const npmCli = [path.join(path.dirname(node), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), '/usr/lib/node_modules/npm/bin/npm-cli.js'].find((p) => fs.existsSync(p));
if (!npmCli) throw new Error('npm-cli.js not found beside ' + node);
fs.writeFileSync(path.join(W, 'bin', 'npm'), `#!/bin/sh\nexec '${node}' '${npmCli}' "$@"\n`, {mode: 0o755});
fs.copyFileSync(path.join(here, 'claude-stub.mjs'), path.join(W, 'bin', 'claude'));
fs.chmodSync(path.join(W, 'bin', 'claude'), 0o755);

const worldEnv = {
  HOME, PATH: `${W}/bin:/usr/bin:/bin`, TERM: 'xterm-256color', LANG: 'C.UTF-8', SHELL: '/bin/bash', TMPDIR: path.join(W, 'tmp'),
  XDG_STATE_HOME: path.join(W, 'state'), XDG_CONFIG_HOME: path.join(W, 'config'), XDG_RUNTIME_DIR: path.join(W, 'run'),
  AGNT_SOCKET: SOCK, CC_AI_LOG: AI_LOG, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1',
  npm_config_update_notifier: 'false', npm_config_fund: 'false',
  ...(process.env.DOTNET_ROOT ? {DOTNET_ROOT: process.env.DOTNET_ROOT} : {}),
};
fs.cpSync(path.join(here, 'app'), PROJECT, {recursive: true, filter: (p) => !/app\/data$/.test(p)});
fs.renameSync(path.join(PROJECT, 'agnt.kdl'), path.join(PROJECT, '.agnt.kdl'));
for (const w of [400, 900]) fs.copyFileSync(path.join(here, `../release-gate/app/overlock-${w}.woff2`), path.join(PROJECT, 'public', `shop-${w}.woff2`));

// Pro, in this world only.
const devKey = fs.readFileSync(path.join(here, '../../../../scripts/dev-license/dev-signing-key.b32'), 'utf8').trim();
const license = execFileSync(agnt, ['license', 'issue', '--email', 'dev@agnt.local', '--plan', 'dev', '--days', '2'], {env: {...worldEnv, AGNT_LICENSE_SIGNING_KEY: devKey}});
execFileSync(agnt, ['activate', '-'], {env: worldEnv, input: license, stdio: ['pipe', 'ignore', 'inherit']});
execFileSync(agnt, ['allow'], {cwd: PROJECT, env: worldEnv, stdio: 'inherit'});
// This world's own agnt daemon, in the background as on your machine.
run(agnt, ['daemon', 'start'], {cwd: HOME, env: worldEnv, stdio: ['ignore', 'ignore', 'ignore']});
for (let i = 0; i < 100; i++) {
  try { execFileSync(agnt, ['daemon', 'status'], {env: worldEnv, timeout: 3000, stdio: 'ignore'}); break; } catch {}
  execFileSync('sleep', ['0.2']);
  if (i === 99) throw new Error("the demo world's agnt daemon did not start");
}
const envArgs = Object.entries(worldEnv).map(([k, v]) => `${k}='${v}'`).join(' ');
const tmux = `env -i ${envArgs} tmux -S ${W}/tmux.sock -f ${W}/tmux.conf new-session`;
// No status line, no prefix in play.
fs.writeFileSync(path.join(W, 'tmux.conf'), 'set -g status off\nset -g default-terminal "tmux-256color"\nset -g escape-time 0\nset -g window-size latest\n');
fs.writeFileSync(path.join(W, 'shell.sh'), `#!/bin/bash\nexec ${tmux} -A -s main "agnt run claude"\n`, {mode: 0o755});
execFileSync('bash', ['-c', `${tmux} -d -s main -x 76 -y 40 'agnt run claude'`], {cwd: PROJECT, stdio: 'inherit'});
const theme = JSON.stringify({background: '#0b0e14', foreground: '#d7dce5', cursor: '#d7dce5', selectionBackground: '#2b3550', red: '#ff8a7a', green: '#6fcf97', yellow: '#f3c969', brightWhite: '#ffffff'});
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
const jsonl = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((x) => JSON.parse(x)); } catch { return []; } };
// Every finished crawl run, oldest first: its counts and, for each scenario, its
// result and the steps its feature file has.
const runs = () => {
  const root = path.join(PROJECT, '.agnt/crawl/runs');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).map((id) => path.join(root, id)).filter((d) => fs.existsSync(path.join(d, 'cart.run.json')) && fs.existsSync(path.join(d, 'cart.coverage.json')))
    .map((d) => {
      const report = JSON.parse(fs.readFileSync(path.join(d, 'cart.run.json'), 'utf8')), steps = {};
      for (const s of report.scenarios) {
        const f = path.basename(s.file);
        steps[f] ??= Object.fromEntries(fs.readFileSync(path.join(d, 'features/cart', f), 'utf8').split('\nScenario: ').slice(1).map((b) => {
          const [name, ...lines] = b.split('\n');
          return [name.trim(), lines.map((x) => ({do: x.match(/^\s*Do (\S+)/)?.[1], refused: /# forbidden/.test(x)})).filter((x) => x.do)];
        }));
      }
      return {
        at: fs.statSync(path.join(d, 'cart.run.json')).mtimeMs, summary: report.summary,
        coverage: JSON.parse(fs.readFileSync(path.join(d, 'cart.coverage.json'), 'utf8')),
        scenarios: report.scenarios.map((s) => ({name: s.name, outcome: s.outcome, steps: steps[path.basename(s.file)][s.name.trim()], failure: s.failure && {shortest: s.failure.shortestPath, mismatches: s.failure.mismatches}})),
      };
    }).sort((a, b) => a.at - b.at);
};
const state = () => {
  const l = listeners(), ai = jsonl(AI_LOG);
  return {
    ready: !!(l[DEV_PORT] && l[PROXY_PORT] && ai.some((x) => x.started)),
    shop: l[DEV_PORT] || null, proxy: l[PROXY_PORT] || null, ai,
    cart: fs.readFileSync(path.join(PROJECT, 'cart.mjs'), 'utf8'),
    model: fs.readFileSync(path.join(PROJECT, 'models/cart.kdl'), 'utf8'),
    runs: runs(),
  };
};

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/state') { res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); return res.end(JSON.stringify(state())); }
  if (u.pathname === '/ready') { const ok = state().ready; res.writeHead(ok ? 200 : 503); return res.end(String(ok)); }
  // The take opens the proxy agnt made, at the top of a page.
  if (u.pathname === '/app') { res.writeHead(302, {Location: `http://localhost:${PROXY_PORT}/`}); return res.end(); }
  res.writeHead(404); res.end('not found');
}).listen(PAGE_PORT, '127.0.0.1', () => console.log(`crawl-cart stage on http://127.0.0.1:${PAGE_PORT}/`));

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
  for (const p of leftovers()) { let cmd = ''; try { cmd = fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').replaceAll('\0', ' '); } catch {} console.error('crawl-cart upstream: still running at the end:', String(p), cmd); try { process.kill(p, 'SIGKILL'); } catch {} }
  setTimeout(() => { fs.rmSync(W, {recursive: true, force: true}); process.exit(0); }, 400);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
