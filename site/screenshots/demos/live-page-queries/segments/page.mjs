// "Ask the live page." A person uses a synthetic checkout (Trailhead
// Outfitters): opens the delivery menu, picks Express, types a promo code and
// presses Apply. Nothing seems to happen, and they say so in agnt's panel.
// Beside them, a lane shows what the AI asks the live page and what comes
// back, grouped the way a viewer thinks about it: what's on the page now, what
// the person just did, what the network and console said, and how it looks
// and is laid out. Every query is a real tools/call to the real `agnt mcp`
// server, through the real daemon and the demo's proxy (segments/ai.mjs); the
// lane shows trimmed text from that call's own answer, and the take throws
// when an answer is missing or does not say what the voice says.
//
// The cause: app.js draws the promo message inside the rounded promo box,
// whose `overflow: hidden` clips it, so the server's "expired" reason never
// shows. agnt's diagnoseLayoutIssues reports it (clipped-descendant). The
// scripted AI moves the message below the box in the working copy, reloads,
// replays the steps through __devtool.fill / clickElement, and the layout
// check comes back clean.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {resetWorkCopy, WORK} from '../upstream.mjs';
import {startMCP, daemonConn, streamLines, waitFor, execJS} from './ai.mjs';

const demoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LANE = 600;
const NOTE = 'I pressed Apply and nothing happened?';
const CODE = 'TRAIL10';
const BEFORE = '  promoRow.append(msg);';
const AFTER = '  promoRow.after(msg);';
const ready = () => document.body.dataset.ready === '1' && !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected());

// LQ_PROBE=1 (dry renders only) logs a failed proof and carries on, so one
// take shows every answer's shape; a real render always throws.
const must = (ok, msg) => { if (ok) return; if (process.env.LQ_PROBE) console.log('  PROBE-FAIL: ' + msg); else throw new Error(msg); };
const clip = (s, n = 44) => { s = String(s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

export async function setup(d) {
  resetWorkCopy();
  const sock = d.env.AGNT_SOCKET || process.env.AGNT_SOCKET;
  const st = {code: null};
  // An AI session, so get_incidents has an inbox.
  st.watch = streamLines(['incidents', 'watch', '--register'], {cwd: demoDir, onLine: (l) => {
    try { const j = JSON.parse(l); if (j.type === 'session') st.code = j.session_code; } catch { /* not json */ }
  }});
  await waitFor(() => st.code, 8000);
  must(st.code, 'incidents watch --register never named a session');
  st.mcp = startMCP({cwd: demoDir, env: {AGNT_SOCKET: sock, AGNT_SESSION_CODE: st.code}});
  await st.mcp.init();
  // Re-create the demo proxy from a connection attached to that session, so its
  // incidents route to that session's inbox.
  st.conn = daemonConn(sock);
  await st.conn.req(`SESSION ATTACH ${demoDir}`);
  const {PROXY_ID, PROXY_PORT, UPSTREAM_PORT} = d.env;
  await st.conn.req(`PROXY STOP ${PROXY_ID}`).catch(() => {});
  await st.conn.req(`PROXY START ${PROXY_ID} http://127.0.0.1:${UPSTREAM_PORT} ${PROXY_PORT}`, {path: demoDir});
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForFunction(ready, undefined, {timeout: 20000});
  // agnt's panel docks on the right in this film, clear of the AI's lane.
  await d.page.evaluate(() => window.__devtool.indicator.setPanelLayout('right'));
  // Start from a clean log and an empty inbox: page-load noise is not this story.
  await st.mcp.call('get_incidents', {session: st.code, mark_read: true, profile: 'changed', raw: true});
  await d.sleep(600);
  const b = await d.box('#delivery-btn');
  await d.moveTo(b.x + b.width / 2 + 60, b.y + b.height + 90, {ms: 0});
  return st;
}

export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; } finally {
    const st = d.prep;
    st.watch?.kill();
    st.mcp?.close();
    st.conn?.end();
  }
}

async function film(d) {
  const st = d.prep;
  const mcp = st.mcp;
  const ID = d.env.PROXY_ID;
  const cf = d.cf();
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 17}); };
  const head = (s) => ({t: 'note', s: s.toUpperCase()});
  const call = (s) => ({t: 'call', s});
  const out = (s) => ({t: 'out', s});
  const group = async (title) => { log.length = 0; await show(head(title)); };
  const exec = (code) => execJS(mcp, ID, code);
  const proxylog = async (args) => {
    const r = await mcp.call('proxylog', {proxy_id: ID, ...args});
    return (r.structured && r.structured.entries) || JSON.parse(r.text).entries || [];
  };
  const read = (ms = 900) => d.sleep(ms); // time to read a new answer in the lane

  // --- context, on a slow drift --------------------------------------------
  const vo0 = d.say('n0', {wait: false});
  await d.push('.wrap', {scale: 1.08, ms: 3600});
  await vo0;

  // --- what agnt is ------------------------------------------------------------
  const vo1 = d.say('n1', {wait: false});
  await d.unfocus({ms: 700, wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3200, sfx: false});
  await d.sleep(3000);
  await d.lane(LANE, {ms: 700});
  await vo1;

  // --- what's on the page now: currentpage ---------------------------------
  const vo1b = d.say('n1b', {wait: false});
  await group('on the page now');
  const cp = await mcp.call('currentpage', {proxy_id: ID});
  const p0 = (cp.structured || JSON.parse(cp.text)).triage || {};
  must(/Checkout/.test(p0.page_title || '') && p0.url === '/checkout', 'currentpage named no checkout page: ' + cp.text.slice(0, 300));
  await show(call('currentpage'), out(p0.page_title), out(`${p0.url} · loaded in ${p0.load_time_ms} ms`), out(`${p0.error_count} errors · ${p0.interaction_count} interactions`));
  d.beat('currentpage');
  await vo1b;
  await read(500);

  // --- the person uses the page ---------------------------------------------
  const vo2 = d.say('n2', {wait: false});
  await d.click('#delivery-btn', {ms: 450});
  await cf.waitForSelector('#delivery-menu:not([hidden])', {timeout: 3000});
  await d.sleep(500);
  await d.click('#delivery-menu li[data-v="express"]', {ms: 400});
  await cf.waitForFunction(() => document.getElementById('total').textContent === '$158.00', undefined, {timeout: 3000});
  await d.sleep(300);
  await d.type('#promo', CODE, {delay: 70});
  await d.sleep(250);
  const promoReply = d.page.waitForResponse((r) => r.url().endsWith('/api/promo'), {timeout: 6000});
  await d.click('#apply', {ms: 350});
  const pr = await promoReply;
  must(pr.status() === 422, 'expected the promo reply to be 422; got ' + pr.status());
  await d.sleep(400);
  const seen = await cf.evaluate(() => {
    const m = document.getElementById('promo-msg');
    const row = document.getElementById('promo-box').getBoundingClientRect();
    return m ? {text: m.textContent, top: m.getBoundingClientRect().top, rowBottom: row.bottom} : null;
  });
  must(seen && seen.top >= seen.rowBottom, 'the promo message should exist and sit below the clipped row: ' + JSON.stringify(seen));
  d.beat('nothing');
  await d.label('#promo-box', 'pressed Apply: no message', {tone: 'bad'});
  await vo2;
  // agnt's own error card has come up in the corner; the voice names it.
  const vo2b = d.say('n2b', {wait: false});
  await d.page.waitForFunction(() => !!(window.__devtool_agentloop && window.__devtool_agentloop.cards().length), undefined, {timeout: 5000});
  d.beat('card');
  await vo2b;

  // --- they tell the AI, in agnt's panel ------------------------------------
  const vo3 = d.say('n3', {wait: false});
  await d.clearLabels();
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(true));
  await d.sleep(500);
  await d.click('#__devtool-message', {frame: 'chrome', ms: 350});
  for (const w of NOTE.split(/(?<= )/)) { await d.page.keyboard.insertText(w); await d.sleep(60); }
  await d.sleep(200);
  await d.click(d.page.locator('button', {hasText: 'Send'}).first(), {frame: 'chrome', ms: 350, after: 200});
  d.beat('sent');
  await vo3;
  await d.sleep(300);

  // --- what the person just did: proxylog panel_message + interaction --------
  const vo4 = d.say('n4', {wait: false});
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));
  await group('what they just did');
  const pm = await waitFor(async () => (await proxylog({types: ['panel_message'], limit: 3})).pop(), 5000, 300);
  must(pm && String(pm.data).startsWith(NOTE), 'the panel message never reached proxylog: ' + JSON.stringify(pm));
  await show(call("proxylog types:['panel_message']"), {t: 'user', s: '“' + String(pm?.data).split('\n')[0] + '”'});
  await read(600);
  const acts = await proxylog({types: ['interaction'], interaction_types: ['click', 'input'], limit: 20});
  const ix = acts.map((e) => String(e.data));
  const want = [/^click on #delivery-btn$/, /^click on #delivery-menu > li/, /^input on #promo$/, /^click on #apply$/];
  for (const re of want) must(ix.some((s) => re.test(s)), 'proxylog interactions lack ' + re + ': ' + JSON.stringify(ix));
  const steps = [];
  for (const s of ix) { if (steps.at(-1) !== s) steps.push(s); } // repeats folded
  await show(call("proxylog types:['interaction']"), ...steps.slice(-5).map((s) => out(clip(s, 60))));
  d.beat('did');
  await vo4;
  await read();

  // --- what the network and console said ------------------------------------
  const vo5 = d.say('n5', {wait: false});
  await group('network and console');
  const http = (await proxylog({types: ['http'], url_pattern: '/api/promo', raw: true, limit: 2})).pop();
  let h = {};
  try { h = JSON.parse(http.data); } catch { /* checked below */ }
  let reason = '';
  try { reason = JSON.parse(h.response_body).error; } catch { /* checked below */ }
  must(h.method === 'POST' && h.status_code === 422 && /expired/.test(reason), 'proxylog http does not show the 422 with its reason: ' + JSON.stringify(http).slice(0, 400));
  await show(call("proxylog types:['http'] url:'/api/promo'"), {t: 'err', s: `${h.method} /api/promo → ${h.status_code}`}, out(reason));
  d.beat('network');
  await read(1200);
  const errs = await proxylog({types: ['error'], limit: 5});
  const ce = errs.map((e) => String(e.data)).reverse().find((s) => /Promo rejected/.test(s));
  must(ce, 'proxylog has no console error for the promo: ' + JSON.stringify(errs));
  await show(call("proxylog types:['error']"), {t: 'err', s: clip(String(ce).split('\n')[0], 60)});
  await read(1000);
  const inc = await mcp.call('get_incidents', {session: st.code, raw: true});
  const list = (inc.structured || JSON.parse(inc.text)).incidents || [];
  const promoInc = list.find((x) => x.source === 'http_4xx' && /\/api\/promo → 422/.test(x.summary || ''));
  const jsInc = list.find((x) => x.source === 'browser_js' && /Promo rejected/.test(x.summary || ''));
  must(promoInc && jsInc, 'get_incidents should hold the 422 and the console error: ' + inc.text.slice(0, 400));
  await show(call('get_incidents'), ...[jsInc, promoInc].filter(Boolean).map((x) => ({t: x.severity === 'error' ? 'err' : 'warn', s: clip(`${x.severity} · ${x.summary.split('\n')[0]}`, 60)})));
  d.beat('inbox');
  await vo5;
  await read(600);

  // --- what changed on the page: mutations ----------------------------------
  const vo6 = d.say('n6', {wait: false});
  await group('what changed on the page');
  d.beat('mutation');
  const cam = d.focus('#promo-box', {scale: 1.7, pad: 60, ms: 800});
  const muts = await exec('__devtool.mutations.getHistory()');
  const arr = Array.isArray(muts) ? muts : [];
  const added = arr.slice().reverse().find((m) => m.mutation_type === 'added' && m.added && m.added[0] && m.added[0].id === 'promo-msg');
  const addedHTML = added?.added?.[0]?.html || '';
  const addedText = (/>([^<]*)</.exec(addedHTML) || [])[1] || '';
  must(added && /expired/.test(addedText), 'mutation history has no added #promo-msg saying expired: ' + JSON.stringify(arr).slice(-600));
  must(added?.triggered_by?.target === '#apply', 'the added message is not tied to the click on Apply: ' + JSON.stringify(added?.triggered_by));
  await show(call('proxy exec __devtool.mutations.getHistory()'), out(`added p#promo-msg to ${added?.target?.selector}`), out(addedText),
    out(`${added?.triggered_by?.latency} ms after ${added?.triggered_by?.type} on ${added?.triggered_by?.target}`));
  await cam;
  await d.label('#promo-box', 'written in here, but not shown', {tone: 'warn'});
  await vo6;
  await d.clearLabels();

  // --- how it looks and is laid out -----------------------------------------
  const vo7 = d.say('n7', {wait: false});
  await group('how it looks and is laid out');
  const shot = await exec("__devtool.screenshot({name: 'checkout-promo', selector: '.order'})");
  must(shot && shot.name === 'checkout-promo' && shot.width > 0, 'screenshot returned nothing: ' + JSON.stringify(shot));
  // The file agnt saved, shown as the AI gets it.
  const sl = await waitFor(async () => (await proxylog({types: ['screenshot'], limit: 3})).map((e) => String(e.data)).reverse().find((s) => s.startsWith('checkout-promo ')), 5000, 300);
  const file = sl && (/→ (.+)$/.exec(sl) || [])[1];
  must(file && fs.existsSync(file.trim()), 'the screenshot file was not found: ' + sl);
  await show(call("proxy exec __devtool.screenshot('.order')"), out(`checkout-promo.png · ${shot.width}×${shot.height}`));
  await d.term('checkout-promo.png', {height: 470});
  if (file) {
    const png = 'data:image/png;base64,' + fs.readFileSync(file.trim()).toString('base64');
    await d.page.evaluate((src) => {
      const body = document.getElementById('__agnt_stage_term_body');
      if (!body) return;
      body.style.justifyContent = 'center';
      body.style.alignItems = 'center';
      const img = document.createElement('img');
      img.src = src;
      img.style.cssText = 'max-width:100%;max-height:100%;object-fit:contain;border-radius:6px;border:1px solid #2a3142;';
      body.appendChild(img);
    }, png);
  }
  d.beat('shot');
  await read(1800);
  const insp = await exec("__devtool.inspect('#promo-msg')");
  const r = insp?.position?.rect || {};
  must(insp?.visibility?.visible === true && r.height > 0, 'inspect did not report a styled-visible message: ' + JSON.stringify(insp).slice(0, 300));
  await show(call("proxy exec __devtool.inspect('#promo-msg')"), out(`visible: ${insp?.visibility?.visible} · ${Math.round(r.width)}×${Math.round(r.height)} px`));
  d.beat('inspect');
  await read(1400);
  await vo7;
  const vo7b = d.say('n7b', {wait: false});
  await d.unterm();
  const diag = await exec('__devtool.diagnoseLayoutIssues()');
  const f = (diag.findings || []).find((x) => x.check === 'clipped-descendant' && x.selector === '#promo-msg');
  must(f && f.cause === '#promo-box' && /overflow:hidden/.test(f.detail), 'diagnoseLayoutIssues did not blame #promo-box overflow:hidden: ' + JSON.stringify(diag).slice(0, 500));
  await show(call('proxy exec __devtool.diagnoseLayoutIssues()'), {t: 'err', s: `${f?.check}: ${f?.selector}`}, out(`clipped by ${f?.cause} · overflow: hidden`));
  await d.label('#promo-box', 'overflow: hidden clips the message', {tone: 'bad'});
  d.beat('clipped');
  await vo7b;
  await read(500);
  await d.clearLabels();

  // --- the fix ----------------------------------------------------------------
  const vo8 = d.say('n8', {wait: false});
  await group('the fix');
  const appFile = path.join(WORK, 'app.js');
  const src = fs.readFileSync(appFile, 'utf8');
  must(src.includes(BEFORE), 'app.js does not append the message inside the row');
  fs.writeFileSync(appFile, src.replace(BEFORE, AFTER));
  await show(call('Edit app.js'), {t: 'err', s: '- ' + BEFORE.trim()}, {t: 'ok', s: '+ ' + AFTER.trim()});
  await read(700);
  await show(call('proxy exec location.reload()'));
  await exec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(600);
  await d.cf().waitForFunction(ready, undefined, {timeout: 15000});
  await d.focus('#promo-box', {scale: 1.7, pad: 60, ms: 500});
  await show(call('proxy exec'), out('__devtool.clickElement(…) · fill(…)'));
  for (const step of [`__devtool.clickElement('#delivery-btn')`, `__devtool.clickElement('#delivery-menu li[data-v="express"]')`, `__devtool.fill('#promo', '${CODE}')`]) {
    await exec(step);
    await d.sleep(450);
  }
  await exec(`__devtool.clickElement('#apply')`);
  await d.cf().waitForSelector('#promo-msg', {timeout: 5000});
  await d.sleep(300);
  const fixed = await d.cf().evaluate(() => {
    const m = document.getElementById('promo-msg');
    const r = m.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + 4, r.top + r.height / 2);
    return {text: m.textContent, shown: hit === m || m.contains(hit), inRow: !!m.closest('#promo-box'), total: document.getElementById('total').textContent};
  });
  must(fixed.shown && !fixed.inRow && /expired/.test(fixed.text) && fixed.total === '$158.00', 'the replay did not show the message: ' + JSON.stringify(fixed));
  await vo8;

  // --- verified -------------------------------------------------------------
  const vo9 = d.say('n9', {wait: false});
  d.sfx('chime');
  d.beat('verified');
  await d.label('#promo-msg', 'now they can see why', {tone: 'good'});
  const diag2 = await exec('__devtool.diagnoseLayoutIssues()');
  must(diag2 && diag2.count === 0, 'the layout check still has findings: ' + JSON.stringify(diag2?.findings));
  await show(call('proxy exec __devtool.diagnoseLayoutIssues()'), {t: 'ok', s: `${diag2?.count} findings · ${diag2?.scanned} elements checked`});
  await vo9;

  // The tagline's first words land on the last shot.
  const vo10 = d.say('n10a', {wait: false, breathMs: 0});
  await d.clearLabels();
  await d.unfocus({ms: 2400, wait: false});
  await vo10;
  d.mark('tagline');
  await d.sleep(600);
}
