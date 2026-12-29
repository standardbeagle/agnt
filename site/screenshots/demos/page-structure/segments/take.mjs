// Page structure. On a port operations dashboard the Region filter's menu
// opens and its last option disappears under the card below. It looks
// clipped; it is a stacking context. agnt's Page structure view (Tools → Page
// structure) breaks the live page into its container boxes, tags what each
// one starts and why, draws them on the page, and lists the problems: the
// covered menu option, the card over the menu, and a fixed toast trapped by
// the sidebar's transform. Send to AI attaches the outline; Claude fixes both
// causes and the view comes back clean.
//
// One take against the real agnt stack. The AI's side is the real `agnt mcp`
// server (../../nothing-happened/segments/mcp.mjs) under a real agent session:
//   proxylog panel_message     the message with the outline attached
//   proxy exec pageStructure() the outline after the fix
// Every number and tag on screen is read from the live page or those calls,
// and the take throws when a claim the voice makes does not hold. Source edits
// go to the working copy (out/live/app) the upstream serves.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {startMCP} from '../../nothing-happened/segments/mcp.mjs';
import {hideButton} from '../../hero-pulse-ops/segments/agnt.mjs';

const demoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = path.join(demoDir, 'out', 'live', 'app');
const LANE = 600;
const REPORT = 'The Region menu gets cut off';

const STALE = '.card.stale { opacity: 0.94; }';
const STALE_FIX = '.card.stale .spark, .card.stale .note { opacity: 0.6; }';
const TOAST = '    <div class="toast" id="saved" role="status">✓ Berth plan saved</div>\n';

const edit = (file, from, to) => {
  const p = path.join(LIVE, file);
  const s = fs.readFileSync(p, 'utf8');
  const n = s.split(from).length - 1;
  if (n !== 1) throw new Error(`edit ${file}: old text matched ${n} times: ${from.slice(0, 60)}`);
  fs.writeFileSync(p, s.replace(from, () => to));
};

// A close-up on agnt's real panel: the stage camera moves the app only, so
// the panel is magnified in place; 1 restores it.
const panelZoom = (d, s, ms = 600) => d.page.evaluate(([k, t]) => {
  const root = (window.__devtoolGetMountRoot && window.__devtoolGetMountRoot()) || document;
  const p = root.getElementById ? root.getElementById('__devtool-panel') : document.getElementById('__devtool-panel');
  if (!p) return false;
  const r = p.getBoundingClientRect();
  const fit = Math.min(k, (innerHeight - 40) / r.height, (innerWidth * 0.5) / r.width);
  p.style.transformOrigin = (r.left < innerWidth / 2 ? 'left ' : 'right ') + (r.top > innerHeight / 3 ? 'bottom' : 'top');
  p.style.transition = 'transform ' + t + 'ms cubic-bezier(.3,0,.2,1)';
  p.style.transform = k === 1 ? '' : 'scale(' + fit + ')';
  return fit;
}, [s, ms]);

const ready = (d) => d.cf().waitForFunction(() => document.body && document.body.dataset.ready === '1'
  && !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000});

// Which menu options can be clicked: agnt's own click-interception check on
// the live page (the element at each control's centre), for the menu.
const menuHits = (d) => d.cf().evaluate(() => {
  const f = window.__devtool_layout.diagnose().findings.filter((x) => x.check === 'click-interception');
  return [...document.querySelectorAll('#region-menu button')].map((b) => {
    const hit = f.find((x) => { try { return document.querySelector(x.selector) === b; } catch (e) { return false; } });
    return {text: b.textContent.trim(), ok: !hit, hit: hit ? hit.cause : null};
  });
});

// The toast against the sidebar and the board (same coordinate space).
const toastRect = (d) => d.cf().evaluate(() => {
  const r = document.getElementById('saved').getBoundingClientRect();
  const s = document.querySelector('.sidebar').getBoundingClientRect();
  const b = document.querySelector('.board').getBoundingClientRect();
  return {inSidebar: r.left >= s.left && r.right <= s.right + 1, right: Math.round(b.right - r.right), bottom: Math.round(b.bottom - r.bottom)};
});

// The Structure view, read from agnt's panel (the shell frame's shadow root).
const view = (d) => d.page.evaluate(() => {
  const root = document.getElementById('__devtool-root').shadowRoot;
  const q = (s) => [...root.querySelectorAll(s)];
  return {
    summary: (root.querySelector('.__devtool-ps-summary') || {}).textContent || '',
    problems: q('.__devtool-ps-problem').map((b) => ({check: b.getAttribute('data-check'), text: b.textContent})),
    rows: q('.__devtool-ps-row').map((r) => ({label: r.querySelector('.__devtool-ps-label').textContent,
      tags: [...r.querySelectorAll('.__devtool-ps-tag')].map((t) => t.textContent)})),
    legend: !!root.querySelector('.__devtool-ps-legend:not([hidden])'),
  };
});

export async function setup(d) {
  if (!d.session) throw new Error('this take needs "agentSession": true');
  const sock = d.env.AGNT_SOCKET || process.env.AGNT_SOCKET;
  const mcp = startMCP({cwd: demoDir, env: {AGNT_SOCKET: sock, AGNT_SESSION_CODE: d.session.code}});
  await mcp.init();
  await ready(d);
  const c = await mcp.call('proxylog', {proxy_id: d.env.PROXY_ID, action: 'clear'});
  if (c.isError) throw new Error('proxylog clear: ' + c.text);
  // Before the film starts, drag agnt's floating button up the sidebar (as a
  // person would): at its default spot it sits on the toast's label.
  const bug = () => d.page.evaluate(() => { const r = window.__devtool_indicator.state.bug.getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2}; });
  const b0 = await bug();
  await d.page.mouse.move(b0.x, b0.y);
  await d.page.mouse.down();
  await d.page.mouse.move(b0.x, b0.y - 60, {steps: 6});
  await d.page.mouse.move(b0.x, b0.y - 120, {steps: 6});
  await d.page.mouse.up();
  await d.sleep(500);
  const b1 = await bug();
  console.log('  agnt button moved:', JSON.stringify({from: b0, to: b1}));
  if (b0.y - b1.y < 80) throw new Error('agnt\'s button did not stay where it was dragged');
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));
  await d.moveTo(1100, 560, {ms: 0});
  return {mcp};
}

// A failed proof is printed before it propagates: a narration line still
// playing would otherwise reject first and hide it.
export default async function run(d) {
  try { await take(d); } catch (err) { console.log('  TAKE FAILED: ' + (err && err.message)); throw err; }
}

async function take(d) {
  const {mcp} = d.prep;
  const PID = d.env.PROXY_ID;
  const log = [];
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 17}); };
  const tool = async (name, args) => {
    const r = await mcp.call(name, args);
    if (r.isError) throw new Error(`${name} ${JSON.stringify(args).slice(0, 120)}: ${r.text.slice(0, 300)}`);
    return r;
  };
  const proxylog = async (filter) => {
    const r = await tool('proxylog', {proxy_id: PID, raw: true, limit: 50, ...filter});
    const out = r.structured || JSON.parse(r.text);
    return (out.entries || []).map((e) => ({type: e.type, ts: e.timestamp, data: JSON.parse(e.data)}));
  };
  const exec = async (code) => {
    const r = await tool('proxy', {action: 'exec', id: PID, code});
    const m = String(r.structured?.message || r.text);
    if (r.structured && r.structured.success === false) throw new Error('proxy exec failed: ' + m);
    const v = (/Result: ([\s\S]*)\nDuration:/.exec(m) || [])[1];
    if (v === undefined) throw new Error('proxy exec: no result in ' + m.slice(0, 200));
    try { return JSON.parse(v); } catch { return v; }
  };
  const reload = async () => {
    await tool('proxy', {action: 'exec', id: PID, code: 'setTimeout(function(){location.reload()},30); "reloading"'});
    await d.sleep(500);
    await ready(d);
  };
  const chromeClick = async (loc, o = {}) => d.click(loc.first(), {frame: 'chrome', ms: 380, after: 200, ...o});

  // --- 0s: context, on motion; the menu opens and its last option vanishes ---
  const vo1 = d.say('n1', {wait: false});
  const push = d.push('.stack', {scale: 1.3, ms: 3000});
  await d.moveTo(1300, 420, {ms: 1600});
  await push;
  await d.click('#region-btn', {ms: 600, after: 400});
  const hits = await menuHits(d);
  console.log('  menu options:', JSON.stringify(hits));
  const covered = hits.filter((h) => !h.ok);
  if (covered.length !== 1 || covered[0].text !== 'East yard' || !/berths/.test(covered[0].hit || '')) {
    throw new Error('the voice says the last option disappears under the Berth schedule card: ' + JSON.stringify(hits));
  }
  d.beat('cut');
  await vo1;

  const vo2 = d.say('n2', {wait: false});
  await d.label('#region-menu', 'cut off at the card below', {tone: 'bad'});
  await vo2;
  const vo2b = d.say('n2b', {wait: false});
  await d.label('#region-menu', 'should be: on top of everything', {tone: 'warn', only: true});
  await vo2b;
  await d.clearLabels();

  // --- agnt, named; Tools → Page structure ---------------------------------------
  const vo3 = d.say('n3', {wait: false});
  await d.unfocus({ms: 600, wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3000, sfx: false});
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(true));
  await d.sleep(600);
  await chromeClick(d.page.locator('button.__devtool-tools-btn'));
  await chromeClick(d.page.locator('button.__devtool-tool-btn', {hasText: 'Page structure'}), {after: 500});
  await d.page.waitForFunction(() => {
    const r = document.getElementById('__devtool-root');
    return !!(r && r.shadowRoot && r.shadowRoot.querySelector('.__devtool-ps-row'));
  }, undefined, {timeout: 8000});
  const v0 = await view(d);
  console.log('  structure:', JSON.stringify({summary: v0.summary, problems: v0.problems}));
  const checks = v0.problems.map((p) => p.check).sort();
  if (JSON.stringify(checks) !== JSON.stringify(['click-interception', 'containing-block-trap', 'overlap'])) {
    throw new Error('the voice names three problems (covered option, card over menu, trapped toast): ' + JSON.stringify(v0.problems));
  }
  const ci = v0.problems.find((p) => p.check === 'click-interception');
  const ov = v0.problems.find((p) => p.check === 'overlap');
  const tr = v0.problems.find((p) => p.check === 'containing-block-trap');
  if (!/East yard|nth-child\(3\)|region-menu/.test(ci.text)) throw new Error('click interception is not on the menu option: ' + ci.text);
  if (!/#berths over #region-menu/.test(ov.text)) throw new Error('the overlap is not the Berth card over the menu: ' + ov.text);
  if (!/saved/.test(tr.text)) throw new Error('the trap is not on the toast: ' + tr.text);
  await panelZoom(d, 1.5);
  await d.sleep(700);
  await d.moveTo(d.page.locator('.__devtool-ps-show').first(), {ms: 500}); // ready to click when the line ends
  await vo3;

  // --- Show on page: every box that matters, colour-coded -------------------------
  await chromeClick(d.page.locator('.__devtool-ps-show'), {after: 100});
  d.beat('shown');
  const vo4 = d.say('n4', {wait: false});
  await d.sleep(300);
  const drawn = await d.cf().evaluate(() => {
    const host = document.getElementById('__devtool-root');
    const o = host && host.shadowRoot && host.shadowRoot.getElementById('__devtool-structure-overlay');
    return o ? [...o.querySelectorAll('.__devtool-structure-label')].map((l) => l.textContent) : [];
  });
  const v1 = await view(d);
  console.log('  drawn:', drawn.length, JSON.stringify(drawn));
  if (!v1.legend || drawn.length < 6) throw new Error('Show on page should draw the boxes with a legend: ' + drawn.length);
  for (const want of [/^header\.topbar · stacking/, /^article#throughput\.card\.stale · stacking \(opacity: 0\.94\)/, /^aside\.sidebar · containing block \(transform/]) {
    if (!drawn.some((t) => want.test(t))) throw new Error('the voice says the page shows ' + want + '; drawn: ' + JSON.stringify(drawn));
  }
  // No label covers the content the story points at later (the brand, the toast).
  const covered2 = await d.cf().evaluate(() => {
    const o = document.getElementById('__devtool-root').shadowRoot.getElementById('__devtool-structure-overlay');
    const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    // The menu's own cluster is labelled densely on purpose (the filter, the
    // menu and its covered option); the brand and the toast must stay clear.
    const keep = ['.brand', '#saved'].map((s) => [s, document.querySelector(s).getBoundingClientRect()]);
    const out = [];
    for (const l of o.querySelectorAll('.__devtool-structure-label')) {
      const r = l.getBoundingClientRect();
      for (const [s, k] of keep) if (hit(r, k)) out.push(l.textContent + ' over ' + s);
    }
    return out;
  });
  // f017da00's promise: no two labels overlap on screen.
  const clash = await d.cf().evaluate(() => {
    const o = document.getElementById('__devtool-root').shadowRoot.getElementById('__devtool-structure-overlay');
    const ls = [...o.querySelectorAll('.__devtool-structure-label')].map((l) => [l.textContent, l.getBoundingClientRect()]);
    const out = [];
    for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) {
      const [ta, a] = ls[i], [tb, b] = ls[j];
      if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) out.push(ta + ' × ' + tb);
    }
    return {n: ls.length, out};
  });
  console.log('  label overlaps:', JSON.stringify(clash));
  if (clash.out.length) throw new Error('two Show on page labels overlap: ' + JSON.stringify(clash.out));
  if (covered2.length) throw new Error('a Show on page label covers what the story shows: ' + JSON.stringify(covered2));
  await d.sleep(1000);
  // The drawing stays on the page with the panel closed.
  await panelZoom(d, 1, 300);
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));
  await vo4;

  // --- the stacking context, in plain words ---------------------------------------
  // The drawing goes away first, so the film's labels never cover agnt's.
  const left = await d.page.evaluate(async () => {
    document.getElementById('__devtool-root').shadowRoot.querySelector('.__devtool-ps-show').click();
    await new Promise((r) => setTimeout(r, 100));
    const r = document.querySelector('iframe').contentDocument.getElementById('__devtool-root');
    const o = r && r.shadowRoot && r.shadowRoot.getElementById('__devtool-structure-overlay');
    return o ? o.querySelectorAll('.__devtool-structure-label').length : 0;
  });
  if (left) throw new Error('Show on page did not turn off: ' + left + ' labels left');
  const card = v1.rows.find((r) => r.label === 'article#throughput.card.stale');
  const menu = v1.rows.find((r) => r.label === 'div#region-menu.menu');
  if (!card || !card.tags.some((t) => t === 'stacking context · opacity: 0.94')) throw new Error('the card is not tagged a stacking context by its opacity: ' + JSON.stringify(card));
  if (!menu) throw new Error('the menu is not in the outline: ' + JSON.stringify(v1.rows.map((r) => r.label)));
  const menuZ = await d.cf().evaluate(() => getComputedStyle(document.getElementById('region-menu')).zIndex);
  if (menuZ !== '100') throw new Error('the voice says z-index 100; it is ' + menuZ);
  await d.focus('.stack', {scale: 1.25, ms: 600});
  await d.label('#throughput', 'stacking context · its opacity', {tone: 'warn'});
  d.beat('stacking');
  const vo5 = d.say('n5', {wait: false});
  await vo5;
  const vo5b = d.say('n5b', {wait: false});
  await d.label('#region-menu', 'z-index 100 · counts only inside the card', {tone: 'bad'});
  await vo5b;
  await d.clearLabels();

  // --- the containing block, in plain words --------------------------------------
  await d.unfocus({ms: 500});
  const sb = v1.rows.find((r) => r.label === 'aside.sidebar');
  if (!sb || !sb.tags.some((t) => /^containing block for 1 fixed descendant · transform/.test(t))) throw new Error('the sidebar is not tagged the toast\'s containing block: ' + JSON.stringify(sb));
  const t0 = await toastRect(d);
  console.log('  toast before:', JSON.stringify(t0));
  if (!t0.inSidebar) throw new Error('the voice says the toast is stuck in the sidebar; it is at ' + JSON.stringify(t0));
  const free = await d.page.evaluate(() => window.__devtool_indicator.state.bug.getBoundingClientRect().bottom);
  const tb = await d.boxOf('#saved');
  if (free > tb.y - 44) throw new Error(`agnt's button (to y ${Math.round(free)}) would cover the toast's label (toast at ${Math.round(tb.y)})`);
  const showButton = await hideButton(d); // it would cover the label's mark
  await d.label('#saved', 'stuck in the sidebar', {tone: 'bad', side: 'right'});
  d.beat('trap');
  const vo6 = d.say('n6', {wait: false});
  await vo6;
  const vo6b = d.say('n6b', {wait: false});
  await d.label('#saved', 'should be: the corner of the screen', {tone: 'warn', only: true, side: 'right'});
  await vo6b;
  await d.clearLabels();
  await showButton();

  // --- Send to AI ---------------------------------------------------------------
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(true));
  const vo7 = d.say('n7', {wait: false});
  await d.sleep(300);
  if (!(await d.page.locator('.__devtool-ps-send').count())) throw new Error('the Structure view did not come back with the panel');
  await panelZoom(d, 1.5, 300);
  await d.sleep(450); // the zoom has ended: the button is where the click goes
  await chromeClick(d.page.locator('.__devtool-ps-send'), {after: 300});
  await d.click('#__devtool-message', {frame: 'chrome', ms: 400});
  for (const w of REPORT.split(/(?<= )/)) { await d.page.keyboard.insertText(w); await d.sleep(90); }
  await d.sleep(150);
  await chromeClick(d.page.locator('button', {hasText: 'Send'}), {after: 300});
  await panelZoom(d, 1, 300);
  await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));
  await d.hideCursor();
  await d.lane(LANE, {fit: 'scale'});
  await vo7;

  // --- Claude reads it and fixes both causes -------------------------------------
  const vo8 = d.say('n8', {wait: false});
  let msg = null;
  for (let i = 0; i < 40 && !msg; i++) {
    msg = (await proxylog({types: ['panel_message'], limit: 5})).map((e) => e.data.message || '').find((m) => m.includes(REPORT));
    if (!msg) await d.sleep(200);
  }
  if (!msg) throw new Error('the message never reached the proxy log');
  console.log('  panel_message:\n' + msg);
  const probs = msg.split('\n').filter((l) => /^\d+\. \[/.test(l));
  if (!/\*\*Page structure\*\*/.test(msg) || probs.length !== 3) throw new Error('the message should carry the outline and its 3 problems: ' + msg.slice(0, 400));
  if (!/article#throughput\.card\.stale \d+×\d+ \[stacking context \(opacity: 0\.94\)/.test(msg)) throw new Error('the outline does not tag the card\'s opacity: ' + msg);
  if (!/aside\.sidebar \d+×\d+ \[containing block for 1 fixed descendant \(transform/.test(msg)) throw new Error('the outline does not tag the sidebar: ' + msg);
  await show({t: 'call', s: 'read your message'}, {t: 'user', s: `"${REPORT}"`}, {t: 'out', s: `+ Page structure · ${probs.length} problems`},
    {t: 'out', s: '#throughput: stacking context (opacity)'}, {t: 'out', s: 'aside.sidebar: containing block (transform)'});
  await d.sleep(900);
  edit('styles.css', STALE, STALE_FIX);
  await show({t: 'call', s: 'Edit styles.css'}, {t: 'ok', s: '+ dim the chart, not the whole card'});
  await d.sleep(500);
  edit('index.html', TOAST, '');
  edit('index.html', '<script src="app.js"></script>', '<div class="toast" id="saved" role="status">✓ Berth plan saved</div>\n<script src="app.js"></script>');
  await show({t: 'call', s: 'Edit index.html'}, {t: 'ok', s: '+ toast out of the sidebar'});
  await reload();
  const after = await exec('JSON.stringify((function(){var r=__devtool.pageStructure();return {problems:r.problems.length,stacking:r.counts.stackingContexts,cb:r.counts.containingBlocks,summary:r.summary}})())');
  console.log('  after the fix:', JSON.stringify(after));
  await show({t: 'call', s: 'reload, check the structure'}, {t: 'out', s: after.summary});
  await vo8;

  // --- verify on the page --------------------------------------------------------
  await d.lane(0, {ms: 500});
  await d.unhud();
  await d.focus('.stack', {scale: 1.3, ms: 600});
  await d.sleep(150); // a click lands only once the camera is still
  await d.click('#region-btn', {ms: 500, after: 400});
  const hits2 = await menuHits(d);
  console.log('  menu options after:', JSON.stringify(hits2));
  if (hits2.some((h) => !h.ok)) throw new Error('the voice says the menu opens on top: ' + JSON.stringify(hits2));
  const after2 = await exec('JSON.stringify((function(){var r=__devtool.pageStructure();return {problems:r.problems.map(function(p){return p.check+" "+p.selector}),summary:r.summary}})())');
  console.log('  menu open, after the fix:', JSON.stringify(after2));
  if (after2.problems.length) throw new Error('the voice says no problems, with the menu open: ' + JSON.stringify(after2));
  await d.label('#region-menu', 'on top · 0 problems', {tone: 'good'});
  d.beat('fixed');
  const vo9 = d.say('n9', {wait: false});
  await d.sleep(2300);
  await d.click('#region-menu button[data-region="East yard"]', {ms: 500, after: 400});
  const label = await d.cf().evaluate(() => document.getElementById('region-btn').textContent);
  if (!/East yard/.test(label)) throw new Error('the last option did not take the click: ' + label);
  await d.clearLabels();
  await d.unfocus({ms: 500});
  const t1 = await toastRect(d);
  console.log('  toast after:', JSON.stringify(t1));
  if (t1.inSidebar || Math.abs(t1.right - 18) > 2 || Math.abs(t1.bottom - 18) > 2) throw new Error('the voice says the toast sits in the screen corner: ' + JSON.stringify(t1));
  await d.label('#saved', 'the corner of the screen', {tone: 'good'});
  d.sfx('chime');
  await vo9;

  const vo10 = d.say('n10a', {wait: false, breathMs: 0});
  await d.clearLabels();
  await d.focus('.stack', {scale: 1.35, ms: 2600, wait: false});
  await vo10;
  d.mark('tagline');
  await d.sleep(600);
}
