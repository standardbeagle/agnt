// The bug that reports itself (v12). Context first, then the click that
// breaks (Website left blank): the form says "Something went wrong" and nothing else. agnt's proxy saw the real
// 500 (`agnt monitor`, a real child process, streams it into the lane) and its
// own incident card names the request. The AI session is pushed a real
// incident digest and pulls the incident (`agnt incidents read`, the CLI form
// of get_incidents): the card's stepper lights Received. It edits the handler
// source the dev server serves, reloads the page over the proxy (Working), and
// the same click on the same restored draft returns 201: the SAME card rolls
// 500 → 201 and reads "Verified fixed", because the success came from a new
// page load after a code change. Every state on screen is the product's own.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {daemonConn, streamLines, incidentsRead, waitFor, camAll, camReset} from './session.mjs';

const demoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apiFile = path.join(demoDir, 'app', 'api.mjs');
const BROKEN = "const domain = body.website.replace(/^https?:\\/\\//, '').split('/')[0];";
const FIXED = "const domain = (body.website ?? '').replace(/^https?:\\/\\//, '').split('/')[0];";
const TAIL = ".replace(/^https?:\\/\\//, '').split('/')[0];";
const CARD = '#__devtool-agentloop .__dtal-card';
const execP = promisify(execFile);

const LANE = 640;
const TERM_H = 300;
const log = [];
const show = async (d, ...lines) => {
  log.push(...lines);
  await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 18});
};
const cards = (d) => d.page.evaluate(() => (window.__devtool_agentloop ? window.__devtool_agentloop.cards() : []));
const waitAsync = async (pred, ms, step = 120) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await pred(); if (v) return v; await new Promise((r) => setTimeout(r, step)); }
  return pred();
};
const stageOf = async (d) => ((await cards(d))[0] || {}).stage || '';

// pushBlock renders the pushed incident the way agnt types an HTTP error into
// an `agnt run` session (formatHTTPErrorText in cmd/agnt/overlay_format.go):
//   [http error] 500 POST /api/customers
//     TypeError: Cannot read properties of undefined (reading 'replace')
//   proxy: demo-inc
// Every field comes from the real incident; nothing is typed in. The request
// line is the digest's top incident; the message is what agnt's formatter takes
// from the real response body (its message, then error, then detail field),
// read from the incident preview (`agnt incidents list`, which marks nothing read).
async function pushBlock(digest, proxyID, code) {
  const top = (digest.payload?.top || [])[0];
  if (!top) throw new Error('digest has no top incident: ' + JSON.stringify(digest.payload));
  console.log('  digest top:', JSON.stringify(top).slice(0, 400));
  let {method, path: url, status} = top;
  if (!method || !url || !status) {
    const m = /^([A-Z]+) (\S+) → (\d{3})$/.exec(top.title || '');
    if (m) [, method, url, status] = [m[0], m[1], m[2], Number(m[3])];
  }
  if (!method || !url || !status) throw new Error('top incident has no HTTP request line: ' + JSON.stringify(top));
  const proxy = top.proxy_id || proxyID;
  if (proxy !== proxyID) throw new Error(`incident came through proxy ${proxy}, the demo uses ${proxyID}`);
  const bodyMsg = (summary) => {
    try {
      const b = JSON.parse(String(summary || '').split('\n')[1] || '');
      return b.message || b.error || b.detail || '';
    } catch { return ''; }
  };
  let msg = bodyMsg(top.summary);
  if (!msg) {
    const {stdout} = await execP('agnt', ['incidents', 'list', '--session', code, '--json']);
    const list = JSON.parse(stdout);
    const inc = (list.incidents || []).find((x) => x.source === 'http_5xx') || (list.incidents || [])[0];
    msg = bodyMsg(inc && inc.summary);
  }
  if (!/^TypeError: Cannot read properties of undefined/.test(msg)) throw new Error('narration says TypeError; incident body message is ' + JSON.stringify(msg));
  return [
    {t: 'err', s: `[http ${status >= 500 ? 'error' : 'warning'}] ${status} ${method} ${url}`},
    {t: 'out', s: '  ' + msg},
    {t: 'out', s: 'proxy: ' + proxy},
  ];
}

export async function setup(d) {
  fs.copyFileSync(path.join(demoDir, 'app', 'api.broken.mjs'), apiFile);
  const sock = d.env.AGNT_SOCKET || process.env.AGNT_SOCKET;
  const st = {digests: [], mon: [], code: null};

  // An AI session (what `agnt run` / a Claude Code mod holds).
  st.watch = streamLines(['incidents', 'watch', '--register'], {cwd: demoDir, onLine: (l) => {
    try {
      const j = JSON.parse(l);
      if (j.type === 'session') st.code = j.session_code;
      else { st.digests.push(j); console.log('  [pushed]', l.slice(0, 240)); }
    } catch { /* not json */ }
  }});
  await waitFor(() => st.code, 8000);
  if (!st.code) throw new Error('incidents watch --register never named a session');

  // Re-create the demo proxy from a connection attached to that session, so
  // the proxy's incidents route to its inbox.
  st.conn = daemonConn(sock);
  await st.conn.req(`SESSION ATTACH ${demoDir}`);
  const {PROXY_ID, PROXY_PORT, UPSTREAM_PORT} = d.env;
  await st.conn.req(`PROXY STOP ${PROXY_ID}`).catch(() => {});
  await st.conn.req(`PROXY START ${PROXY_ID} http://127.0.0.1:${UPSTREAM_PORT} ${PROXY_PORT}`, {path: demoDir});
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForSelector('#f-submit', {timeout: 15000});
  await d.cf().waitForFunction(() => window.__devtool && window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});

  // The draft the user typed before the take: company name in, Website blank.
  await d.cf().fill('#f-company', 'Northwind Traders');
  await d.cf().dispatchEvent('#f-company', 'input');
  await d.sleep(1500);
  // Start from an empty inbox (page-load noise, if any, is not this story).
  await incidentsRead(st.code).catch(() => {});
  st.digests.length = 0;

  // The monitor runs from the start, off-screen until the lane opens.
  st.monLines = [];
  st.monitor = streamLines(['monitor', '--proxy', PROXY_ID, '--types', 'http,error'], {cwd: demoDir, onLine: (l) => {
    st.mon.push(l);
    console.log('  [monitor]', l.slice(0, 200));
  }});
  await d.sleep(800);
  const b = await d.box('#f-submit');
  await d.moveTo(b.x + b.width / 2 - 8, b.y + b.height / 2 + 6, {ms: 0});
  return st;
}

export default async function run(d) {
  const st = d.prep;
  const cf = d.cf();
  try {
    // 0s — context first (this video is often seen alone), on a slow drift.
    const vo0 = d.say('n0', {wait: false});
    await d.push('#customer-form', {scale: 1.18, ms: 3000});
    await vo0;

    // The edge case: the optional field a real customer leaves blank.
    const vo1 = d.say('n1', {wait: false});
    await d.label('#f-website', 'left blank', {tone: 'warn'});
    await d.sleep(900);
    await vo1;
    await d.clearLabels();
    await d.click('#f-submit', {ms: 350});
    await cf.waitForSelector('#banner.err', {timeout: 5000});

    // What the user sees, and what should have happened.
    d.beat('banner');
    const vo1b = d.say('n1b', {wait: false});
    await d.label('#banner', 'all the user gets', {tone: 'bad'});
    await d.sleep(1700);
    await d.label('#banner', 'should be: Customer created', {tone: 'warn', only: true});
    await vo1b;
    await d.clearLabels();
    await d.moveTo(1000, 700, {ms: 400});

    // agnt saw the real response: the monitor row, then agnt's own card.
    const fail = await waitFor(() => st.mon.find((l) => l.startsWith('[http:500]')), 5000);
    if (!fail) throw new Error('monitor never showed the 500: ' + st.mon.join(' | '));
    await waitAsync(async () => (await cards(d)).length > 0, 6000);
    d.beat('card');
    const vo2 = d.say('n2', {wait: false});
    await d.unfocus({ms: 500, wait: false});
    // Name the product on screen as the voice does, for viewers with no context.
    await d.badge('agnt', 'wraps your AI coding tools · live browser + build output', {mode: 'stamp', at: 'bottom', holdMs: 3400, sfx: false});
    await d.sleep(3200);
    await d.lane(LANE, {ms: 600});
    await show(d, {t: 'note', s: 'idle · nothing reported'});
    await d.term('agnt monitor --proxy ' + d.env.PROXY_ID, {height: TERM_H});
    await d.termLine(`$ agnt monitor --proxy ${d.env.PROXY_ID}`, {tone: 'prompt'});
    await d.termLine(fail, {tone: 'bad', id: 'mon-500', keep: 3});
    await d.termMark('mon-500', 'the real response', {tone: 'bad'});
    await d.sleep(900);
    const c0 = await cards(d);
    if (!c0.length) throw new Error('no incident card on the page');
    console.log('  card:', JSON.stringify(c0));
    await camAll(d, CARD, {scale: 1.35, ms: 650});
    await vo2;
    await camReset(d, {ms: 500});

    // The push: a quiet session is told, then pulls.
    const vo3 = d.say('n3', {wait: false});
    const digest = await waitFor(() => st.digests.find((x) => x.type === 'incident_digest' && x.payload?.summary?.error > 0), 9000);
    if (!digest) throw new Error('no incident digest pushed to the session');
    const s = digest.payload.summary;
    console.log('  digest:', digest.message, JSON.stringify(s));
    const block = await pushBlock(digest, d.env.PROXY_ID, st.code);
    log.length = 0;
    d.sfx('tick');
    d.beat('pushed');
    await show(d, ...block);
    await d.sleep(1300);
    const inbox = await incidentsRead(st.code);
    const inc = (inbox.incidents || []).find((x) => x.source === 'http_5xx') || (inbox.incidents || [])[0];
    if (!inc) throw new Error('inbox empty: ' + JSON.stringify(inbox));
    const [head, bodyJSON] = inc.summary.split('\n');
    let body = {};
    try { body = JSON.parse(bodyJSON); } catch { /* raw */ }
    if (body.at !== 'api.mjs:4' || !/TypeError/.test(body.error || '')) throw new Error('narration says TypeError on line 4; incident says ' + bodyJSON);
    await show(d, {t: 'call', s: 'agnt incidents read'},
      {t: 'err', s: head.replace(/^.*?(POST)/, '$1')},
      {t: 'out', s: body.error.replace('Cannot read properties of undefined', 'undefined')},
      {t: 'out', s: 'at ' + body.at});
    await waitAsync(async () => /receiv|work|verif/i.test(await stageOf(d)), 4000);
    console.log('  stage after read:', await stageOf(d));
    await camAll(d, CARD, {scale: 1.3, ms: 500});
    await vo3;
    await camReset(d, {ms: 450});

    // Root cause, on the page and in the source.
    const vo4 = d.say('n4', {wait: false});
    const line4 = fs.readFileSync(apiFile, 'utf8').split('\n')[3].trim();
    if (!line4.includes('body.website.replace')) throw new Error('line 4 is not the website line: ' + line4);
    await show(d, {t: 'call', s: 'Read app/api.mjs:4'}, {t: 'out', s: '4  ' + line4.replace(TAIL, '.replace(…)')});
    d.beat('line4');
    await d.sleep(700);
    await d.label('#f-website', 'website: undefined', {tone: 'bad'});
    await vo4;

    // The fix: one line in the source the dev server serves. The diff is the
    // file's own before/after.
    const vo5 = d.say('n5', {wait: false});
    const src = fs.readFileSync(apiFile, 'utf8');
    if (!src.includes(BROKEN)) throw new Error('api.mjs does not contain the broken line');
    fs.writeFileSync(apiFile, src.replace(BROKEN, FIXED));
    const a = src.split('\n'), b = fs.readFileSync(apiFile, 'utf8').split('\n');
    const changed = a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y);
    if (changed.length !== 1) throw new Error('expected a one-line diff, got ' + changed.length);
    const short = (l) => l.trim().replace(TAIL, '.replace(…)').replace('const domain = ', '');
    await show(d, {t: 'call', s: 'Edit app/api.mjs:4'}, {t: 'err', s: '- ' + short(changed[0][0])}, {t: 'ok', s: '+ ' + short(changed[0][1])});
    d.beat('diff');
    await vo5;
    await d.clearLabels();

    // Reload over the proxy; the draft comes back; same click.
    await show(d, {t: 'call', s: 'proxy exec location.reload()'});
    d.beat('retry');
    const vo6 = d.say('n6', {wait: false});
    await d.agentExec('location.reload()');
    await d.sleep(500);
    await d.cf().waitForSelector('#f-submit', {timeout: 15000});
    await d.cf().waitForFunction(() => window.__devtool_core && window.__devtool_core.isConnected() && document.getElementById('f-company').value === 'Northwind Traders', undefined, {timeout: 15000});
    if ((await d.cf().inputValue('#f-website')) !== '') throw new Error('Website must still be blank on the retry');
    await d.frame(['#banner', '.actions'], {scale: 1.4, ms: 600});
    await d.sleep(300);
    await d.click('#f-submit', {ms: 450});
    await cf.waitForSelector('#banner.ok', {timeout: 5000});
    const ok = await waitFor(() => st.mon.find((l) => l.startsWith('[http:201]')), 5000);
    if (!ok) throw new Error('narration says 201; monitor: ' + st.mon.join(' | '));
    await d.termLine(ok, {tone: 'good', id: 'mon-201', keep: 3});
    await d.moveTo(1100, 720, {ms: 400});
    await vo6;

    // The same card, verified: a new load, after a code change.
    const fixed = await waitAsync(async () => (await cards(d)).find((c) => c.fixed), 6000);
    console.log('  cards at verify:', JSON.stringify(await cards(d)));
    if (!fixed || fixed.fixedStatus !== 201) throw new Error('the card never read Verified fixed · 201');
    const vo7 = d.say('n7', {wait: false});
    d.sfx('chime');
    d.beat('verified');
    const after = await incidentsRead(st.code);
    const left = (after.incidents || []).length;
    if (left) throw new Error('expected no new incidents after the fix; got ' + left);
    await show(d, {t: 'call', s: 'agnt incidents read'}, {t: 'ok', s: 'no new incidents'});
    await d.sleep(500);
    await d.unterm();
    await d.unhud();
    await d.lane(0, {ms: 600});
    await d.unfocus({ms: 0});
    await camAll(d, CARD, {scale: 1.1, pad: 24, ms: 800});
    await vo7;
    // The tagline's first words land on the last shot; the cut to the card is
    // the pause before "assistant."
    const vo8 = d.say('n8a', {wait: false, breathMs: 0});
    await camAll(d, CARD, {scale: 1.22, pad: 24, ms: 2400});
    await vo8;
    d.mark('tagline'); // endAt cuts here: a hesitation, not a pause
  } finally {
    st.monitor?.kill();
    st.watch?.kill();
    st.conn?.end();
  }
}
