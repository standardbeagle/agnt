// "Any tool. Every browser error." `agnt incidents watch -- COMMAND` for a
// coding tool with no MCP connection. One take against the real agnt stack:
//  - `agnt incidents watch --register -- my-coding-tool ask "{message}"` owns
//    an agent session and runs the stand-in tool (bin/my-coding-tool) once per
//    incident digest, with the digest text as one argument;
//  - the demo proxy is re-created from a connection attached to that session,
//    so the page's errors route to that session's inbox (incidents are per
//    session, as in the incident-inbox demo);
//  - a shopper pastes a query holding a shell command into the search box; the
//    shipped app.js feeds it to new RegExp and the page throws;
//  - the tool's own output (agnt hands it the real digest) is shown, and the
//    take checks what it received: one argument, the command as literal text,
//    and no file created by it (a shell would have run it);
//  - the tool's edit lands in the working copy; after a reload the same query
//    no longer crashes and no new digest reaches the tool.
// The tool is a scripted stand-in, not a model; the page says so.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {resetWorkCopy, WORK} from '../upstream.mjs';

const execP = promisify(execFile);
const demoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOL_LOG = path.join(demoDir, 'out', '.work', 'tool-inputs.jsonl');
const MARKER = 'owned';
const QUERY = `+$(touch ${MARKER})`;
const LANE = 700;

const frame = (line, data) => {
  let out = line;
  if (data !== undefined) {
    const b64 = Buffer.from(JSON.stringify(data)).toString('base64');
    out += ` -- ${b64.length}\n${b64}`;
  }
  return out + ';;\n';
};
// One persistent daemon connection (a session binding lives on the connection).
function daemonConn(sock) {
  const c = net.createConnection(sock);
  let buf = '';
  const q = [];
  c.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf(';;')) >= 0) {
      const r = buf.slice(0, i).trim();
      buf = buf.slice(i + 2);
      q.shift()?.(r);
    }
  });
  const req = (line, data) => new Promise((res, rej) => {
    q.push((r) => (r.startsWith('ERR') ? rej(new Error(`${line}: ${r}`)) : res(r)));
    c.write(frame(line, data));
  });
  return {req, end: () => c.end()};
}
const waitFor = async (pred, ms, step = 100) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = pred(); if (v) return v; await new Promise((r) => setTimeout(r, step)); }
  return pred();
};
const toolInputs = () => (fs.existsSync(TOOL_LOG) ? fs.readFileSync(TOOL_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const ready = () => document.getElementById('catalog')?.dataset.ready === '1';

export async function setup(d) {
  resetWorkCopy();
  fs.rmSync(TOOL_LOG, {force: true});
  fs.rmSync(path.join(demoDir, MARKER), {force: true});
  fs.chmodSync(path.join(demoDir, 'bin', 'my-coding-tool'), 0o755);
  const sock = d.env.AGNT_SOCKET || process.env.AGNT_SOCKET;
  const st = {code: null, tool: [], watchErr: []};

  // The coding tool's session: agnt runs `my-coding-tool ask "{message}"` once
  // per digest. Session line on stdout; the tool's own output on stderr.
  st.watch = spawn('agnt', ['incidents', 'watch', '--register', '--', 'my-coding-tool', 'ask', '{message}'], {
    cwd: demoDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, PATH: path.join(demoDir, 'bin') + path.delimiter + process.env.PATH,
      AI_DEMO_LOG: TOOL_LOG, AI_DEMO_APP: path.join(WORK, 'app.js')},
  });
  let out = '', err = '';
  st.watch.stdout.on('data', (b) => {
    out += b;
    let i;
    while ((i = out.indexOf('\n')) >= 0) {
      const l = out.slice(0, i); out = out.slice(i + 1);
      try { const j = JSON.parse(l); if (j.type === 'session') st.code = j.session_code; } catch { /* not json */ }
    }
  });
  st.watch.stderr.on('data', (b) => {
    err += b;
    let i;
    while ((i = err.indexOf('\n')) >= 0) {
      const l = err.slice(0, i); err = err.slice(i + 1);
      console.log('  [watch]', l.slice(0, 240));
      if (l.startsWith('tool| ')) st.tool.push(l.slice(6)); else if (l.trim()) st.watchErr.push(l);
    }
  });
  await waitFor(() => st.code, 8000);
  if (!st.code) throw new Error('incidents watch --register never named a session: ' + st.watchErr.join(' | '));

  // Re-create the demo proxy from a connection attached to that session.
  st.conn = daemonConn(sock);
  await st.conn.req(`SESSION ATTACH ${demoDir}`);
  const {PROXY_ID, PROXY_PORT, UPSTREAM_PORT} = d.env;
  await st.conn.req(`PROXY STOP ${PROXY_ID}`).catch(() => {});
  await st.conn.req(`PROXY START ${PROXY_ID} http://127.0.0.1:${UPSTREAM_PORT} ${PROXY_PORT}`, {path: demoDir});
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForFunction(ready, undefined, {timeout: 15000});
  await d.cf().waitForFunction(() => window.__devtool && window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  await d.sleep(1200);
  // Start from an empty inbox: page-load noise, if any, is not this story.
  await execP('agnt', ['incidents', 'read', '--session', st.code, '--json']).catch(() => {});
  await d.sleep(1500);
  fs.rmSync(TOOL_LOG, {force: true});
  st.tool.length = 0;
  const b = await d.box('#q');
  await d.moveTo(b.x + b.width - 60, b.y + b.height + 90, {ms: 0});
  return st;
}

export default async function run(d) {
  const st = d.prep;
  try { await film(d, st); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; } finally {
    try { st.watch.kill('SIGTERM'); } catch { /* gone */ }
    try { st.conn.end(); } catch { /* gone */ }
  }
}

async function film(d, st) {
  const cf = d.cf();
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: 'terminal · my-coding-tool · no MCP', pos: 'lane', maxLines: 16}); };

  // ── Context on motion: the catalog the tool built.
  const vo0 = d.say('n0', {wait: false});
  await d.push('#catalog', {scale: 1.09, ms: 7000});
  await vo0;

  // ── The one command: agnt runs the tool once per browser error.
  await d.unfocus({ms: 900, wait: false});
  d.beat('watch');
  const vo1 = d.say('n1', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3200, sfx: false});
  await vo1;
  const vo1b = d.say('n1b', {wait: false});
  await d.lane(LANE, {fit: 'scale'});
  await show({t: 'call', s: 'agnt incidents watch -- my-coding-tool ask "{message}"'},
    {t: 'out', s: 'session registered · waiting for browser errors'});
  await vo1b;

  // ── The shopper's paste breaks the search.
  d.beat('break');
  // agnt's own card waits until the voice says the search crashed.
  await d.page.evaluate(() => {
    const s = document.createElement('style');
    s.id = 'film-hide-cards';
    s.textContent = '#__devtool-agentloop{visibility:hidden}';
    window.__devtoolGetMountRoot().appendChild(s);
  });
  const vo2 = d.say('n2', {wait: false});
  await d.click('#q');
  await d.sleep(1700); // the voice: "pastes something odd"
  const tPaste = Date.now();
  await cf.fill('#q', QUERY);
  await d.sleep(400);
  const count = await cf.textContent('#count');
  if (!/^6 of 6 seeds$/.test(count.trim())) throw new Error('narration says the list stops updating; count reads ' + JSON.stringify(count));
  // The digest reaches the tool: agnt ran it with the error as its input.
  const got = await waitFor(() => toolInputs()[0], 12000);
  const latency = Date.now() - tPaste;
  console.log('  digest reached the tool after', latency, 'ms');
  if (latency > 1000) throw new Error(`narration says within a second; the digest took ${latency} ms`);
  if (!got) throw new Error('no digest reached the tool; watch said: ' + st.watchErr.join(' | '));
  await waitFor(() => st.tool.some((l) => l === 'edited app.js'), 5000);
  console.log('  tool input:', JSON.stringify(got));
  if (got.argc !== 2 || got.verb !== 'ask') throw new Error('the tool should get exactly: ask "<message>"; got ' + JSON.stringify(got));
  if (!got.text.startsWith('[agnt] 1 new error')) throw new Error('not a digest: ' + got.text);
  if (!got.text.includes(QUERY)) throw new Error('the digest should carry the pasted text literally: ' + got.text);
  const loc = /at app\.js:(\d+)/.exec(got.text);
  if (!loc) throw new Error('narration says the file and line arrive; digest is ' + got.text);
  if (!st.tool.includes('edited app.js')) throw new Error('the tool did not apply its fix: ' + st.tool.join(' | '));
  await vo2;
  const vo2b = d.say('n2b', {wait: false});
  await d.page.evaluate(() => window.__devtoolGetMountRoot().querySelector('#film-hide-cards')?.remove());
  await d.label('#list', 'search crashed · the list stopped updating', {tone: 'bad'});
  await vo2b;

  // ── What the tool received: the real digest text, as one argument.
  d.beat('digest');
  const vo3 = d.say('n3', {wait: false});
  await show({t: 'note', s: ''}, {t: 'user', s: st.tool[0]}, {t: 'err', s: st.tool[1]});
  await vo3;

  // ── The pasted command arrived as text; nothing ran it.
  await d.clearLabels();
  d.beat('shell');
  await d.say('n4');
  const vo4b = d.say('n4b', {wait: false});
  await d.term('the same terminal', {height: 380});
  await d.sleep(4000); // the voice: "a file called owned"
  await d.termLine('$ ls owned', {tone: 'prompt', keep: 5});
  const ls = await execP('ls', [MARKER], {cwd: demoDir}).then(() => null, (e) => (e.stderr || '').trim());
  if (ls === null || fs.existsSync(path.join(demoDir, MARKER))) throw new Error(`${MARKER} exists: the pasted command ran`);
  await d.sleep(900);
  await d.termLine(ls, {tone: 'bad', id: 'ai-none', keep: 5});
  await d.termMark('ai-none', 'plain text · no shell · nothing ran', {tone: 'good'});
  await vo4b;

  // ── The tool's fix, then the same search.
  d.beat('fix');
  const vo5 = d.say('n5', {wait: false});
  await d.unterm();
  const fixLines = st.tool.slice(2).map((s) => ({t: s.startsWith('- ') ? 'err' : s.startsWith('+ ') ? 'ok' : 'out', s}));
  await show(...fixLines);
  await d.sleep(600);
  const before = toolInputs().length;
  // The old error is dealt with: dismiss its card, so a new one would show.
  await d.page.evaluate(() => { const a = window.__devtool_agentloop; if (a) a.cards().forEach((c) => a.dismiss(c.fp)); });
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(450);
  await cf.waitForFunction(ready, undefined, {timeout: 15000});
  await cf.waitForFunction(() => window.__devtool && window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  await d.click('#q');
  await cf.fill('#q', QUERY);
  await d.sleep(300);
  const after = (await cf.textContent('#count')).trim();
  if (after !== 'No seeds match your search.') throw new Error('after the fix the search should answer; count reads ' + JSON.stringify(after));
  await d.label('#count', 'same search · no crash', {tone: 'good'});
  // Long enough for a digest to arrive if the page had thrown again
  // (the first ping is coalesced for 500 ms).
  await d.sleep(2500);
  if (toolInputs().length !== before) throw new Error('a new digest reached the tool after the fix: ' + JSON.stringify(toolInputs().slice(before)));
  // agnt's own card for the error still counts one occurrence.
  const cardsNow = await d.page.evaluate(() => (window.__devtool_agentloop ? window.__devtool_agentloop.cards() : []));
  console.log('  cards after the fix:', JSON.stringify(cardsNow));
  if (cardsNow.some((c) => c.count > 1)) throw new Error('agnt counted the error again after the fix: ' + JSON.stringify(cardsNow));
  await show({t: 'ok', s: 'same search after reload · no new error'});
  await vo5;
  // The old error's card has done its job; clear it for the closing shot.
  await d.page.evaluate(() => { const a = window.__devtool_agentloop; if (a) a.cards().forEach((c) => a.dismiss(c.fp)); });

  // ── Tagline on the working catalog.
  await d.clearLabels();
  await d.unhud();
  await d.lane(0, {ms: 600});
  await cf.fill('#q', 'shade');
  const vo6 = d.say('n6a', {wait: false, breathMs: 0});
  await d.push('#catalog', {scale: 1.05, ms: 2400});
  await vo6;
  d.mark('tagline');
  await d.sleep(700);
}
