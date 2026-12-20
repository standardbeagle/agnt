// Before the takes: the first full crawl with state rendering takes minutes,
// longer than a browser take can record and finalize. Run it once here, on
// the same daemon, proxy id and project the film uses; the film then reads
// that crawl's real answer and real duration (STATUS last_crawl) instead of
// filming the wait. Usage: AGNT_SOCKET=... node precrawl.mjs
import fs from 'node:fs';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {proxyStop, reconcileProject} from '../../engine/lib/daemon.mjs';
import {resetSources} from './upstream.mjs';
import {designlib, crawl, buttonStates, storyKinds, PROJECT} from './segments/designlib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const demo = JSON.parse((await import('node:fs')).readFileSync(path.join(here, 'demo.json'), 'utf8'));
const sock = process.env.AGNT_SOCKET;
if (!sock) throw new Error('AGNT_SOCKET is required');
const env = {AGNT_SOCKET: sock, PROXY_ID: demo.env.PROXY_ID};
const d = {env};

fs.rmSync(path.join(PROJECT, '.agnt'), {recursive: true, force: true});   // the last take's library
resetSources();
await promisify(execFile)('agnt', ['allow', PROJECT]);   // this directory's .agnt.kdl
const up = spawn(process.execPath, [path.join(here, 'upstream.mjs')], {env: {...process.env, PORT: String(demo.env.UPSTREAM_PORT), KEEP_WORK: '1'}, stdio: 'inherit'});
try {
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${demo.env.UPSTREAM_PORT}/`); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
  await proxyStop(env.PROXY_ID, sock).catch(() => {});
  const plan = await reconcileProject(PROJECT, sock, 60000);
  // The reply is the plan; the proxy itself starts after it.
  const port = Number(fs.readFileSync(path.join(PROJECT, '.agnt.kdl'), 'utf8').match(/listen-port (\d+)/)[1]);
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    ready = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.ok, () => false);
    if (!ready) await new Promise((r) => setTimeout(r, 200));
  }
  if (!ready) throw new Error(`precrawl: the proxy never answered on port ${port}; reconcile said ${JSON.stringify(plan)}`);
  await designlib(d, 'CLEAR').catch(() => {});
  const {secs} = await crawl(d);
  const s0 = await buttonStates(d);
  console.log(`precrawl: ${secs}s · button ${JSON.stringify(s0.summary)} · findings ${storyKinds(s0.findings)}`);
  // The film narrates these; a crawl that rendered nothing must stop the take here, loudly.
  if (!(s0.summary.planned > 0) || storyKinds(s0.findings) !== 'contrast,no_match,no_visible_focus') {
    const st = await designlib(d, 'STATUS');
    throw new Error('precrawl: the crawl did not render the story states: ' + JSON.stringify(st.last_crawl || st.crawl).slice(0, 600));
  }
} finally {
  await proxyStop(env.PROXY_ID, sock).catch(() => {});
  up.kill('SIGTERM');
}
