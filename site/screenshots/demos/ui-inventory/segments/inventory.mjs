// "Every font. Every button." (ui-inventory, Pro). Roomkey, a four-page React
// booking app that looks consistent, is walked under agnt's UI inventory. The
// recording is started and stopped with real presses in agnt's panel; the
// catalogue is the one the proxy serves; "Show on the page" is its own link;
// Claude's reads and the comparison are the real `inventory` MCP tool through
// `agnt mcp`, licence gate included. Claude is scripted: its edits are real
// edits to the working copy (fixes.mjs). Every number on screen is read from
// the tool; the take throws when one the narration says does not hold: seven
// button styles and three fonts before, two and one after, the fallback on
// /billing, the near-duplicate pair, and the outlined Pay button.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {APP, resetApp} from '../upstream.mjs';
import {FIXES} from '../fixes.mjs';
import {applyFix} from '../../flow-history/fixes.mjs';
import {startMCP} from '../../flow-history/segments/mcp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// The daemon runs in this directory, so the proxy and its inventories are the project's.
const PROJECT = path.resolve(here, '../out/.work/project');
const LANE = 660;

const log = [];
const show = async (d, ...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 17}); };
const need = (ok, what, got) => { if (!ok) throw new Error(`proof failed: ${what}; got ${JSON.stringify(got)}`); };

// A box is enough: agnt's own controls can count as hidden to Playwright.
const chromeBox = async (loc) => {
  for (let i = 0; i < 80; i++) {
    const b = await loc.first().boundingBox({timeout: 500}).catch(() => null);
    if (b && b.width > 4 && b.height > 4) return {x: b.x, y: b.y, width: b.width, height: b.height};
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('never shown: ' + loc);
};
const press = async (d, loc, after = 300) => d.click(await chromeBox(loc), {frame: 'chrome', ms: 480, after});
const card = (d) => d.page.locator('#__devtool-inventory');

async function inventory(st, args) {
  const r = await st.mcp.call('inventory', args);
  console.log(`  inventory ${args.action}:`, r.text.split('\n').slice(0, 24).join('\n    '));
  if (r.isError) throw new Error(`inventory ${args.action} failed: ${r.text}`);
  return r.structured;
}
const captures = async (st, d) => {
  const m = /, (\d+) measurement/.exec((await inventory(st, {action: 'status', proxy_id: d.env.PROXY_ID})).summary);
  return m ? Number(m[1]) : 0;
};
// Each stop of the walk waits until its page has been measured.
async function measured(st, d, act) {
  const before = await captures(st, d);
  if (act) await act();
  const t0 = Date.now();
  while ((await captures(st, d)) <= before) {
    if (Date.now() - t0 > 10000) throw new Error('the page was not measured');
    await d.sleep(150);
  }
}
// until waits for the word that is spoken ms after the line began at t0.
const until = (d, t0, ms) => d.sleep(Math.max(0, t0 + ms - Date.now()));
const heading = (d, text) => d.waitFor((t) => document.querySelector('h1')?.textContent === t, text, {timeout: 15000});
async function walk(st, d, t0 = 0, words = []) {
  for (const [i, [sel, title]] of [['article.card a.name', 'Birch'], ['nav a[href="/team"]', 'Team'], ['nav a[href="/billing"]', 'Billing']].entries()) {
    if (words[i]) await until(d, t0, words[i]);
    await measured(st, d, async () => { await d.click(sel, {frame: 'content', ms: 420}); await heading(d, title); });
  }
}

// The catalogue is a plain page outside agnt's shell. Its policy blocks the
// film's own cursor and labels, so the recorder's browser (not agnt) is told
// to ignore that policy, and the stage works on the top page meanwhile.
async function catalogue(st, d, file) {
  if (!st.cdp) {
    st.cdp = await d.page.context().newCDPSession(d.page);
    st.appFrame = {cf: d.cf, frameName: d.frameName, topContent: d.topContent};
  }
  await st.cdp.send('Page.setBypassCSP', {enabled: true});
  Object.assign(d, {cf: () => d.page.mainFrame(), frameName: 'top', topContent: true});
  await d.page.goto(`${d.env.PROXY_URL}__agnt/inventory/${st.name}/${file}`, {waitUntil: 'load'});
  await d.stage();
}
// The catalogue is longer than the picture: a label needs its element in view.
async function centre(d, loc, ms = 600) {
  await loc.evaluate((e) => e.scrollIntoView({block: 'center', behavior: 'smooth'}));
  await d.sleep(ms);
}
async function backToApp(st, d) {
  await st.cdp.send('Page.setBypassCSP', {enabled: false});
  Object.assign(d, st.appFrame);
}

export async function setup(d) {
  resetApp();
  fs.rmSync(path.join(PROJECT, '.agnt'), {recursive: true, force: true});
  fs.mkdirSync(PROJECT, {recursive: true});
  const mcp = startMCP({cwd: PROJECT, env: {AGNT_PROJECT_PATH: PROJECT}});
  await mcp.init();
  const st = {mcp, name: 'inventory-1'};
  need((await inventory(st, {action: 'list'})).summary.startsWith('no saved'), 'an empty project', null);
  await d.goto(d.env.PROXY_URL);
  await heading(d, 'Rooms');
  await d.waitFor(() => window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  need(await d.cf().evaluate(async () => { await document.fonts.ready; return [...document.fonts].some((f) => f.status === 'loaded'); }), 'the brand font loads on Rooms (Noto Sans installed)', false);
  need(!(await captures(st, d)), 'nothing measured before Start', null);
  await d.moveTo(1300, 760, {ms: 0});
  return st;
}

export default async function run(d) {
  const st = d.prep;
  try {
    // 0s — context first, on a slow drift.
    const vo0 = d.say('n0', {wait: false});
    await d.push('.grid', {scale: 1.06, ms: 3200, frame: 'content'});
    await vo0;

    const vo1 = d.say('n1', {wait: false});
    await d.badge('agnt', 'wraps your AI coding tools · gives them an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3000, sfx: false});
    await d.unfocus({ms: 600});
    await d.sleep(2600);
    await press(d, d.page.locator('#__devtool-indicator [aria-label="Toggle agnt developer panel"]'), 400);
    await d.page.evaluate(() => { const i = window.__devtool.indicator; if (i.state && !i.state.isExpanded) i.togglePanel(true); });
    const entry = d.page.locator('button.__devtool-tool-btn', {hasText: 'UI inventory'});
    if (!(await entry.first().isVisible())) await press(d, d.page.locator('button.__devtool-tools-btn'), 250);
    await press(d, entry, 350);
    await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));
    await chromeBox(card(d));
    await vo1;

    d.beat('walk');
    const t2 = Date.now(), vo2 = d.say('n2', {wait: false});
    await measured(st, d, () => press(d, card(d).locator('button', {hasText: 'Start'}), 200));
    await press(d, card(d).locator('button[aria-label="Close UI inventory"]'), 100);
    await walk(st, d, t2, [4300, 6300, 8300]); // "open one", "team page", "billing"
    await vo2;

    d.beat('report');
    const vo3 = d.say('n3', {wait: false});
    await press(d, d.page.locator('#__devtool-inventory-pill'), 300);
    await press(d, card(d).locator('button', {hasText: 'Stop and build'}), 100);
    await card(d).locator('li').first().waitFor({timeout: 15000});
    const inv = (await inventory(st, {action: 'show', name: st.name, raw: true})).inventory;
    const rest = (i) => i.variants.filter((v) => v.kind === 'button' && !v.state);
    const families = (i) => [...new Set(i.fonts.map((f) => f.family))];
    const buttons = rest(inv);
    need(inv.pages.length === 4, 'four pages', inv.pages.map((p) => p.template));
    need(buttons.length === 7, 'seven button styles', buttons.map((v) => v.style));
    need(families(inv).length === 3, 'three fonts', families(inv));
    const by = (c) => buttons.find((v) => (v.components || []).some((o) => o.name === c));
    const book = by('BookButton'), reserve = by('ReserveButton'), pay = by('PayButton');
    need(book && reserve && pay, 'styles linked to their components', buttons.map((v) => v.components));
    const pair = inv.near.find((n) => [n.a, n.b].includes(book.id) && [n.a, n.b].includes(reserve.id));
    need(pair && pair.diffs.some((x) => x.prop === 'border-radius') && pair.diffs.some((x) => /padding/.test(x.prop)),
      'Book and Reserve differ by radius and padding only', inv.near);
    need(inv.findings.some((f) => f.kind === 'font_fallback' && /\/billing/.test(f.title)), 'the fallback on /billing', inv.findings.map((f) => f.title));
    await vo3;

    d.beat('buttons');
    const vo4 = d.say('n4', {wait: false});
    await catalogue(st, d, 'buttons.html');
    const styles = await d.page.locator('article.v').count();
    need(styles === inv.variants.filter((v) => v.kind === 'button').length, 'the catalogue shows every button style', styles);
    await d.sleep(500);
    // Down past all of them, then back to the first of the two.
    await d.page.evaluate(async (ms) => {
      const t0 = performance.now(), end = document.documentElement.scrollHeight - innerHeight;
      await new Promise((done) => (function step() {
        const t = Math.min(1, (performance.now() - t0) / ms);
        scrollTo(0, end * (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2));
        if (t < 1) requestAnimationFrame(step); else done();
      })());
    }, 2600);
    await centre(d, d.page.locator(`#${book.id}`), 900);
    const radius = (v) => v.style['border-radius'];
    await d.label(`#${book.id} .stage`, `corners ${radius(book)}`, {tone: 'warn'});
    await d.sleep(1900);
    // The catalogue's own link between the two.
    const twin = d.page.locator(`#${book.id} p.warn a[href$="#${reserve.id}"]`);
    need(await twin.count() === 1, 'Book links to its near-duplicate', await twin.count());
    await d.clearLabels();
    await d.click(twin, {ms: 420, after: 150});
    await centre(d, d.page.locator(`#${reserve.id}`), 500);
    await d.label(`#${reserve.id} .stage`, `corners ${radius(reserve)}`, {tone: 'warn'});
    await vo4;
    await d.clearLabels();

    d.beat('fonts');
    const t5 = Date.now(), vo5 = d.say('n5', {wait: false});
    await catalogue(st, d, 'fonts.html');
    const fell = d.page.locator('td', {has: d.page.locator('.warn')}).first();
    await centre(d, fell);
    await until(d, t5, 3400); // "The billing page asks for"
    await d.label(fell, 'brand font asked for, not drawn', {tone: 'bad', side: 'bottom'});
    await vo5;
    await d.clearLabels();

    d.beat('trace');
    const t6 = Date.now(), vo6 = d.say('n6', {wait: false});
    await catalogue(st, d, `buttons.html#${pay.id}`);
    const where = d.page.locator(`#${pay.id} details`).last();
    await centre(d, where, 400);
    await d.click(where.locator('summary'), {ms: 480, after: 100});
    await centre(d, where.locator('table'), 500);
    await d.label(where.locator('table tr:nth-child(2) td:nth-child(3)'), 'the component', {tone: 'good'});
    await until(d, t6, 4000);
    await d.clearLabels();
    const link = where.locator('a', {hasText: 'Show on the page'}).first();
    await d.moveTo(link, {ms: 480});
    await backToApp(st, d);
    await link.click();
    // The catalogue's link lands in the app, inside agnt's shell again.
    await d.page.waitForFunction(() => window.__devtool_core && window.__devtool_core.isConnected() && window.frames.__devtool_content_frame, undefined, {timeout: 15000});
    await d.stage();
    await heading(d, 'Billing');
    await d.waitFor(() => {
      const root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
      const m = root.querySelector('#__devtool-inventory-marker') || document.getElementById('__devtool-inventory-marker');
      const b = document.querySelector('button.pay');
      if (!m || !b) return false;
      const r = m.getBoundingClientRect(), q = b.getBoundingClientRect();
      return Math.abs(r.left + r.width / 2 - q.left - q.width / 2) < 3 && Math.abs(r.top + r.height / 2 - q.top - q.height / 2) < 3;
    }, undefined, {timeout: 8000});
    await vo6;

    // Claude reads the same inventory, and edits the working copy.
    d.beat('fix');
    const t7 = Date.now(), vo7 = d.say('n7', {wait: false});
    // Scaled, not reflowed: both inventories must see the same window width.
    await d.lane(LANE, {ms: 600, fit: 'scale'});
    const owners = inv.findings.find((f) => f.kind === 'own_drawing' && /button/.test(f.title));
    need(owners && owners.evidence.length === 7, 'seven components draw their own button', inv.findings.map((f) => f.title));
    await inventory(st, {action: 'show', name: st.name, what: 'PayButton'});
    await show(d, {t: 'call', s: `inventory show ${st.name}`}, {t: 'warn', s: owners.title},
      {t: 'call', s: 'inventory show PayButton'}, {t: 'out', s: `${pay.name} on ${pay.pages.map((p) => p.page).join(', ')}`});
    for (const [i, fix] of FIXES.entries()) {
      await until(d, t7, [8000, 10800][i] ?? 0); // "one shared button", "the brand font"
      applyFix(APP, fix);
      await show(d, ...fix.hud.map((s) => ({t: 'ok', s})));
    }
    await vo7;

    // The same four pages again.
    d.beat('rerun');
    const vo8 = d.say('n8', {wait: false});
    // Rooms first: starting measures the open page, and Billing still runs the old code.
    await d.click('nav a[href="/"]', {frame: 'content', ms: 420});
    await heading(d, 'Rooms');
    await measured(st, d, async () => {
      await inventory(st, {action: 'start', proxy_id: d.env.PROXY_ID, name: 'inventory-2'});
      await show(d, {t: 'call', s: 'inventory start inventory-2'});
    });
    await walk(st, d);
    await inventory(st, {action: 'stop', proxy_id: d.env.PROXY_ID});
    await vo8;

    const cmp = (await inventory(st, {action: 'compare', before: st.name, after: 'inventory-2', raw: true})).comparison;
    const count = (label) => cmp.counts.find((c) => c.label === label);
    const b = count('button styles'), f = count('font families');
    need(!(cmp.warnings || []).length, 'the two walks cover the same pages', cmp.warnings);
    need(b.before === 7 && b.after === 2, 'button styles 7 to 2', b);
    need(f.before === 3 && f.after === 1, 'fonts 3 to 1', f);
    d.beat('compare');
    const t9 = Date.now(), vo9 = d.say('n9', {wait: false});
    await show(d, {t: 'call', s: `inventory compare ${st.name} inventory-2`},
      {t: 'ok', s: `button styles: ${b.before} → ${b.after}`});
    await d.badge(`${b.before} → ${b.after}`, 'button styles in the whole app', {tone: 'good', mode: 'stamp', at: 'middle', holdMs: 3000});
    await until(d, t9, 5600); // "three fonts"
    await show(d, {t: 'ok', s: `fonts: ${f.before} → ${f.after}`});
    await vo9;

    // Tagline: first words on the last shot; the cut is the pause before "style."
    const vo10 = d.say('n10a', {wait: false, breathMs: 0});
    await d.push('main', {scale: 1.05, ms: 2200, frame: 'content'});
    await vo10;
    d.mark('tagline');
    await d.sleep(650);
  } finally {
    st.mcp?.close();
  }
}
