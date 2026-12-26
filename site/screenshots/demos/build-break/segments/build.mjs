// The build that broke quietly. The checkout page is built by real Vite in
// watch mode (`vite build --watch`, run by the agnt daemon, so agnt reads its
// output) and served from the last build in app/dist. The scripted assistant
// adds a discount line with a syntax error: Vite's build fails (and empties
// dist/), the open page has no live reload, so it still shows the old build and
// nothing on screen says the build failed. agnt's
// output scanner files the failure as a build_fail incident with file and
// line; the project's page shows it as an incident card (real agent_loop
// frames) and the AI session is pushed a digest and pulls it (`agnt incidents
// read`, the CLI form of get_incidents). The one-character fix rebuilds
// cleanly; Vite's own "built in Nms." makes the daemon retire the incident and
// the SAME card turns Verified, with that line as its evidence. A reload then
// shows the discount. Every state on screen is the product's own; the take
// throws if the incident does not appear, name the line, or retire.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {daemonConn, streamLines, incidentsRead, waitFor, camAll, camReset} from './session.mjs';

const demoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDir = path.join(demoDir, 'app');
const cartFile = path.join(appDir, 'src', 'cart.ts');
const viteBin = path.join(appDir, 'node_modules', '.bin', 'vite');
const GOOD = '  const shipping = subtotal >= 50 ? 0 : 4.99;\n  return [\n    [\'Subtotal\', subtotal],\n    [\'Shipping\', shipping],\n    [\'Total\', round(subtotal + shipping)],\n  ];';
const BROKEN_LINE = '  const discount = round(subtotal * 0.1;';
const FIXED_LINE = '  const discount = round(subtotal * 0.1);';
const EDITED = `  const shipping = subtotal >= 50 ? 0 : 4.99;\n${BROKEN_LINE}\n  return [\n    ['Subtotal', subtotal],\n    ['Member discount (10%)', -discount],\n    ['Shipping', shipping],\n    ['Total', round(subtotal - discount + shipping)],\n  ];`;
const DISCOUNT_ROW = '[data-row="Member discount (10%)"]';
const CARD = '#__devtool-agentloop .__dtal-card';

const LANE = 640;
const TERM_H = 300;
const log = [];
const show = async (d, ...lines) => {
  log.push(...lines);
  await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 18});
};
const cards = (d) => d.page.evaluate(() => (window.__devtool_agentloop ? window.__devtool_agentloop.cards() : []));
const buildCard = async (d) => (await cards(d)).find((c) => c.kind === 'build' || c.resolvedBy) || null;
const waitAsync = async (pred, ms, step = 120) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await pred(); if (v) return v; await new Promise((r) => setTimeout(r, step)); }
  return pred();
};
// The decoded JSON body of a daemon reply ("JSON -- n\n<base64>").
const replyJSON = (r) => JSON.parse(Buffer.from(r.trim().split('\n').pop(), 'base64').toString('utf8'));
// Monitor lines carry "[process:<id>] "; the lane shows the build's own words,
// with the app directory taken off its absolute paths so they fit.
const plain = (l) => l.replace(/^\[process:[^\]]*\]\s*/, '').split(appDir + path.sep).join('');
const fullInbox = (code) => JSON.parse(execFileSync('agnt', ['incidents', 'read', '--session', code, '--json', '--profile', 'full'], {encoding: 'utf8'}));
const reloadApp = async (d) => {
  await d.cf().evaluate(() => location.reload());
  await d.sleep(400);
  await d.cf().waitForSelector('#summary .row', {timeout: 15000});
};

export async function setup(d) {
  // A clean slate: the source before the edit, no build yet.
  fs.copyFileSync(path.join(appDir, 'src', 'cart.base.ts'), cartFile);
  fs.rmSync(path.join(appDir, 'dist'), {recursive: true, force: true});
  if (!fs.existsSync(viteBin)) {
    console.log('  installing the demo app (vite)…');
    execFileSync('npm', ['ci', '--no-audit', '--no-fund'], {cwd: appDir, stdio: 'inherit', timeout: 240000});
  }
  const sock = d.env.AGNT_SOCKET || process.env.AGNT_SOCKET;
  const st = {digests: [], out: [], code: null};

  // An AI session (what `agnt run` / a Claude Code mod holds).
  st.watch = streamLines(['incidents', 'watch', '--register'], {cwd: appDir, onLine: (l) => {
    try {
      const j = JSON.parse(l);
      if (j.type === 'session') st.code = j.session_code;
      else { st.digests.push(j); console.log('  [pushed]', l.slice(0, 240)); }
    } catch { /* not json */ }
  }});
  await waitFor(() => st.code, 8000);
  if (!st.code) throw new Error('incidents watch --register never named a session');

  // From a connection attached to that session: the demo proxy, and Vite's
  // watch build as a daemon-managed process of the same project, so its build
  // failures route to this session and to this project's page.
  st.conn = daemonConn(sock);
  await st.conn.req(`SESSION ATTACH ${appDir}`);
  const {PROXY_ID, PROXY_PORT, UPSTREAM_PORT} = d.env;
  await st.conn.req(`PROXY STOP ${PROXY_ID}`).catch(() => {});
  await st.conn.req(`PROXY START ${PROXY_ID} http://127.0.0.1:${UPSTREAM_PORT} ${PROXY_PORT}`, {path: appDir});
  const run = replyJSON(await st.conn.req('RUN-JSON', {id: 'vite-watch', path: appDir, command: viteBin, args: ['build', '--watch'], mode: 'background'}));
  st.proc = run.process_id;
  console.log('  vite watch:', st.proc, 'pid', run.pid);

  // The build's own output, as agnt sees it, from the start.
  st.monitor = streamLines(['monitor', '--types', 'process', '--process', st.proc], {cwd: appDir, onLine: (l) => {
    st.out.push(l);
    console.log('  [vite]', l.slice(0, 200));
  }});
  const built = await waitFor(() => fs.existsSync(path.join(appDir, 'dist', 'index.html')), 30000);
  if (!built) throw new Error('vite build --watch never wrote dist/index.html');

  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForSelector('#summary .row', {timeout: 15000});
  await d.cf().waitForFunction(() => window.__devtool && window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  if (await d.cf().$(DISCOUNT_ROW)) throw new Error('the discount row must not exist before the edit');
  await d.sleep(1200);
  // Start from an empty inbox (the first build is not this story).
  await incidentsRead(st.code).catch(() => {});
  st.digests.length = 0;
  st.out.length = 0;
  await d.moveTo(1200, 650, {ms: 0});
  return st;
}

export default async function run(d) {
  const st = d.prep;
  try {
    await d.page.evaluate(() => {
      // agnt's own card stays off camera until the voice names it.
      const s = document.createElement('style');
      s.id = 'film-hide-cards';
      s.textContent = '#__devtool-agentloop{visibility:hidden}';
      window.__devtoolGetMountRoot().appendChild(s);
    });
    // 0s: context first, on a slow drift.
    const vo0 = d.say('n0', {wait: false});
    await d.push('#summary-panel', {scale: 1.15, ms: 3200});
    await vo0;

    // The edit: a real write to the source Vite is watching.
    const vo1 = d.say('n1', {wait: false});
    await d.unfocus({ms: 500, wait: false});
    await d.lane(LANE, {ms: 600});
    await d.moveTo(1150, 880, {ms: 500}); // off the prices
    const src = fs.readFileSync(cartFile, 'utf8');
    if (!src.includes(GOOD)) throw new Error('cart.ts is not the pre-edit source');
    fs.writeFileSync(cartFile, src.replace(GOOD, EDITED));
    const lineNo = fs.readFileSync(cartFile, 'utf8').split('\n').indexOf(BROKEN_LINE) + 1;
    if (lineNo !== 9) throw new Error('narration says line nine; the edit is on line ' + lineNo);
    await show(d, {t: 'call', s: 'Edit src/cart.ts'},
      {t: 'ok', s: '+ const discount = round(subtotal * 0.1;'},
      {t: 'ok', s: "+ ['Member discount (10%)', -discount],"});
    await d.sleep(1200);
    await vo1;

    // What the viewer sees, and what should be there.
    if (await d.cf().$(DISCOUNT_ROW)) throw new Error('the open page must still be the old build');
    d.beat('stale');
    const vo1b = d.say('n1b', {wait: false});
    await d.label('#summary', 'the page: still the old build', {tone: 'bad'});
    await vo1b;
    const vo1c = d.say('n1c', {wait: false});
    await d.label('#summary', 'should be: Member discount −$13.20', {tone: 'warn', only: true});
    await vo1c;
    await d.say('n1d');
    await d.clearLabels();

    // agnt read the build output: Vite's failure, then agnt's own card.
    const fail = await waitFor(() => st.out.find((l) => /: ERROR: /.test(l)), 6000);
    if (!fail) throw new Error('the build output never showed the failure: ' + st.out.join(' | '));
    const card0 = await waitAsync(() => buildCard(d), 12000);
    if (!card0) throw new Error('no build-failure card on the page: ' + JSON.stringify(await cards(d)));
    console.log('  card:', JSON.stringify(card0));
    await d.page.evaluate(() => window.__devtoolGetMountRoot().querySelector('#film-hide-cards')?.remove());
    d.beat('card');
    const vo2 = d.say('n2', {wait: false});
    await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'top', holdMs: 3400, sfx: false});
    await vo2;
    const vo2b = d.say('n2b', {wait: false});
    await d.term('agnt monitor --types process', {height: TERM_H});
    await d.termLine('$ agnt monitor --types process', {tone: 'prompt'});
    const header = st.out.find((l) => /Transform failed/.test(l));
    if (header) await d.termLine(plain(header), {tone: 'mut', keep: 3});
    await d.termLine(plain(fail), {tone: 'bad', id: 'fail', keep: 3});
    await d.termMark('fail', 'the build failed', {tone: 'bad'});
    // Park the pointer off the card, so the camera push never covers its text.
    await d.moveTo(760, 140, {ms: 500});
    await d.sleep(300);
    await camAll(d, CARD, {scale: 1.35, ms: 650});
    await vo2b;
    await camReset(d, {ms: 500});

    // The push: the quiet session is told, then pulls.
    const vo3 = d.say('n3', {wait: false});
    const digest = await waitFor(() => st.digests.find((x) => x.type === 'incident_digest' && x.payload?.summary?.error > 0), 9000);
    if (!digest) throw new Error('no incident digest pushed to the session');
    log.length = 0;
    d.sfx('tick');
    d.beat('pushed');
    await show(d, {t: 'warn', s: 'pushed by agnt → ' + digest.message.replace(/^\[agnt\]\s*/, '').replace(/ · pull: .*$/, '')});
    await d.sleep(1100);
    const inbox = await incidentsRead(st.code);
    const inc = (inbox.incidents || []).find((x) => x.source === 'build_fail');
    if (!inc) throw new Error('no build_fail in the inbox: ' + JSON.stringify(inbox));
    const want = `src/cart.ts:${lineNo}`;
    if (!inc.summary.includes(`cart.ts:${lineNo}:`) || !/Expected "\)" but found ";"/.test(inc.summary)) {
      throw new Error(`narration says a missing bracket at ${want}; incident says ${inc.summary}`);
    }
    await show(d, {t: 'call', s: 'agnt incidents read'},
      {t: 'err', s: 'build_fail · Expected ")" but found ";"'},
      {t: 'out', s: 'at ' + want});
    await waitAsync(async () => ((await buildCard(d)) || {}).pulled, 4000);
    await camAll(d, CARD, {scale: 1.3, ms: 500});
    await vo3;
    await camReset(d, {ms: 450});

    // The fix: one character, in the file Vite is watching.
    const vo4 = d.say('n4', {wait: false});
    const broken = fs.readFileSync(cartFile, 'utf8');
    if (!broken.includes(BROKEN_LINE)) throw new Error('cart.ts lost the broken line');
    fs.writeFileSync(cartFile, broken.replace(BROKEN_LINE, FIXED_LINE));
    await show(d, {t: 'call', s: `Edit src/cart.ts:${lineNo}`},
      {t: 'err', s: '- round(subtotal * 0.1;'}, {t: 'ok', s: '+ round(subtotal * 0.1);'});
    d.beat('diff');
    await vo4;

    // Vite rebuilds; agnt retires the incident; the same card turns verified.
    const ok = await waitFor(() => st.out.find((l) => /built in \d/.test(l)), 8000);
    if (!ok) throw new Error('vite never printed a clean rebuild: ' + st.out.join(' | '));
    await d.termLine(plain(ok), {tone: 'good', id: 'ok', keep: 3});
    const fixed = await waitAsync(async () => { const c = await buildCard(d); return c && c.fixed ? c : null; }, 6000);
    console.log('  card at verify:', JSON.stringify(fixed));
    if (!fixed || fixed.resolvedBy !== 'rebuilt') throw new Error('the card never turned verified by the clean build');
    const after = fullInbox(st.code);
    if ((after.incidents || []).some((x) => x.source === 'build_fail')) throw new Error('build_fail still in the inbox after the clean build');
    d.sfx('chime');
    d.beat('verified');
    const vo5 = d.say('n5', {wait: false});
    await d.termMark('ok', 'clean build', {tone: 'good'});
    await show(d, {t: 'call', s: 'agnt incidents read'}, {t: 'ok', s: 'build_fail retired · no open incidents'});
    await d.sleep(600);
    await camAll(d, CARD, {scale: 1.35, ms: 650});
    await vo5;
    await camReset(d, {ms: 450});

    // The page is live again: the discount is there.
    await d.unterm();
    await d.unhud();
    await d.lane(0, {ms: 600});
    await reloadApp(d);
    const row = await d.cf().$(DISCOUNT_ROW);
    if (!row) throw new Error('the discount row is not live after the clean build');
    const amount = (await row.textContent()).replace(/^.*?(−\$[\d.]+).*$/s, '$1');
    if (amount !== '−$13.20') throw new Error('label says −$13.20; the page says ' + amount);
    d.beat('live');
    const vo6 = d.say('n6', {wait: false});
    await d.label(DISCOUNT_ROW, 'live: the new build', {tone: 'good'});
    await vo6;
    // The tagline's first words land on the last shot; the cut to the card is
    // the pause before "breaks."
    const vo7 = d.say('n7a', {wait: false, breathMs: 0});
    await d.push('#summary-panel', {scale: 1.2, ms: 2400});
    await vo7;
    d.mark('tagline'); // endAt cuts here
    await d.sleep(600);
  } finally {
    st.monitor?.kill();
    st.watch?.kill();
    if (st.proc) await st.conn?.req(`PROC STOP ${st.proc}`).catch((e) => console.log('  proc stop:', e.message));
    st.conn?.end();
  }
}
