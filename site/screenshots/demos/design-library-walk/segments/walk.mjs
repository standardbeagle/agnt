// "Every font. Every button." (design-library-walk, Pro). Roomkey, a four-page
// React booking app that looks consistent, is walked while agnt's design
// library records it. The recording is started and stopped with real presses in
// agnt's panel; the library is the one the proxy serves; "Show on the live page"
// is its own link; Claude's reads and the comparison are the real
// `design_library` MCP tool through `agnt mcp`, licence gate included. Claude is
// scripted: its edits are real edits to the working copy (fixes.mjs). Every
// number on screen is read from the tool; the take throws when one the narration
// says does not hold: seven button styles and two fonts before, two and one
// after, the missing font on /billing, the near-identical pair, each button's
// component and file, and the outlined Pay button.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {APP, resetApp} from '../upstream.mjs';
import {FIXES} from '../fixes.mjs';
import {applyFix} from '../../flow-history/fixes.mjs';
import {startMCP} from '../../flow-history/segments/mcp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// The project of the proxy (setup.proxy.path) and of the AI's calls: they share its libraries.
const PROJECT = path.resolve(here, '../out/.work/project');
const LANE = 660;
const LIBRARY = '__agnt/design-library/';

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
const card = (d) => d.page.locator('#__devtool-design-library');

async function library(st, args) {
  const r = await st.mcp.call('design_library', args);
  if (r.isError) throw new Error(`design_library ${args.action} failed: ${r.text}`);
  return r.structured.result;
}
const readings = async (st) => (await library(st, {action: 'status'})).recordings?.[0]?.readings || 0;
// Each stop of the walk waits until its page has been read.
async function read(st, d, act) {
  const before = await readings(st);
  if (act) await act();
  const t0 = Date.now();
  while ((await readings(st)) <= before) {
    if (Date.now() - t0 > 10000) throw new Error('the page was not read');
    await d.sleep(150);
  }
}
// until waits for the word that is spoken ms after the line began at t0.
const until = (d, t0, ms) => d.sleep(Math.max(0, t0 + ms - Date.now()));
const heading = (d, text) => d.waitFor((t) => document.querySelector('h1')?.textContent === t, text, {timeout: 15000});
async function walk(st, d, t0 = 0, words = []) {
  for (const [i, [sel, title]] of [['article.card a.name', 'Birch'], ['nav a[href="/team"]', 'Team'], ['nav a[href="/billing"]', 'Billing']].entries()) {
    if (words[i]) await until(d, t0, words[i]);
    await read(st, d, async () => { await d.click(sel, {frame: 'content', ms: 420}); await heading(d, title); });
  }
}

// The library is a plain page outside agnt's shell. Its policy blocks the
// film's own cursor and labels, so the recorder's browser (not agnt) is told to
// ignore that policy, and the stage works on the top page meanwhile.
async function openTop(st, d, go) {
  if (!st.cdp) {
    st.cdp = await d.page.context().newCDPSession(d.page);
    st.appFrame = {cf: d.cf, frameName: d.frameName, topContent: d.topContent};
  }
  await st.cdp.send('Page.setBypassCSP', {enabled: true});
  Object.assign(d, {cf: () => d.page.mainFrame(), frameName: 'top', topContent: true});
  await go();
  await d.stage();
}
async function backToApp(st, d, url) {
  await st.cdp.send('Page.setBypassCSP', {enabled: false});
  Object.assign(d, st.appFrame);
  await d.goto(url);
}
// The library is longer than the picture: a label needs its element in view.
async function centre(d, loc, ms = 600) {
  await loc.evaluate(async (e, dur) => {
    const b = e.getBoundingClientRect(), from = scrollY, t0 = performance.now();
    const to = Math.max(0, from + b.top + b.height / 2 - innerHeight / 2);
    await new Promise((done) => (function step() {
      const t = Math.min(1, (performance.now() - t0) / dur);
      scrollTo(0, from + (to - from) * (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2));
      if (t < 1) requestAnimationFrame(step); else done();
    })());
  }, ms);
}

export async function setup(d) {
  resetApp();
  fs.rmSync(path.join(PROJECT, '.agnt'), {recursive: true, force: true});
  fs.mkdirSync(PROJECT, {recursive: true});
  const mcp = startMCP({cwd: PROJECT, env: {AGNT_PROJECT_PATH: PROJECT}});
  await mcp.init();
  const st = {mcp};
  const {saved} = await library(st, {action: 'list'});
  need(!(saved || []).length, 'an empty project', saved);
  await d.goto(d.env.PROXY_URL);
  await heading(d, 'Rooms');
  await d.waitFor(() => window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  need(await d.cf().evaluate(async () => { await document.fonts.ready; return [...document.fonts].some((f) => f.status === 'loaded'); }), 'the brand font loads on Rooms (Noto Sans installed)', false);
  need(!(await readings(st)), 'nothing read before Start', null);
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
    const entry = d.page.locator('button.__devtool-tool-btn', {hasText: 'Design library'});
    if (!(await entry.first().isVisible())) await press(d, d.page.locator('button.__devtool-tools-btn'), 250);
    await press(d, entry, 350);
    await d.page.evaluate(() => window.__devtool.indicator.togglePanel(false));
    await chromeBox(card(d));
    await vo1;

    d.beat('walk');
    const t2 = Date.now(), vo2 = d.say('n2', {wait: false});
    await card(d).locator('input').fill('before');
    await read(st, d, () => press(d, card(d).locator('button', {hasText: 'Start'}), 200));
    await press(d, card(d).locator('button[aria-label="Close design library"]'), 100);
    await walk(st, d, t2, [6000, 7000, 8000]); // "one of them", "the team page", "billing"
    await vo2;

    d.beat('report');
    const vo3 = d.say('n3', {wait: false});
    await press(d, d.page.locator('#__devtool-design-library-pill'), 300);
    await press(d, card(d).locator('button', {hasText: 'Stop and save'}), 100);
    await card(d).locator('li').first().waitFor({timeout: 15000});
    const sum = (section) => library(st, {action: 'summary', library: 'before', section, limit: 200});
    const {headline} = await library(st, {action: 'summary', library: 'before', section: 'findings'});
    console.log('  before:', JSON.stringify(headline));
    need(headline[0].startsWith('4 pages'), 'four pages', headline);
    const styles = headline.find((h) => /^7 button styles, .*drawn separately by 7 components/.test(h));
    need(styles, 'seven button styles from seven components', headline);
    need(headline.some((h) => h === '2 font families, 1 not drawn as asked'), 'two fonts, one missing', headline);
    const buttons = (await sum('components')).components.filter((c) => c.kind === 'button').flatMap((c) => c.variants);
    need(buttons.length === 7 && buttons.every((v) => v.owners?.length === 1 && v.owners[0].src.endsWith(`/${v.owners[0].name}.jsx`)),
      'each style names its component and file', buttons.map((v) => v.owners));
    const by = (c) => buttons.find((v) => v.owners[0].name === c);
    const book = by('BookButton'), reserve = by('ReserveButton'), pay = by('PayButton');
    const differ = Object.keys(book.style).filter((k) => book.style[k] !== reserve.style[k]).sort();
    need(differ.join() === 'padding,radius', 'Book and Reserve differ by radius and padding only', [book.style, reserve.style]);
    const lost = (await sum('typography')).fonts.filter((f) => f.fallback);
    need(lost.length === 1 && lost[0].routes.join() === '/billing', 'the brand font is missing on /billing', lost);
    await vo3;

    d.beat('buttons');
    const vo4 = d.say('n4', {wait: false});
    // The button opens a new tab; the recorder films one, so it opens here.
    await d.page.evaluate(() => { window.open = (u) => { location.assign(u); return null; }; });
    await openTop(st, d, async () => {
      await press(d, card(d).locator('button', {hasText: 'Open the library'}).first(), 0);
      await d.page.waitForURL(/design-library\/\?library=before/, {waitUntil: 'load'});
    });
    const at = (v) => d.page.locator(`#v-${v.fp}`);
    need(await d.page.locator('#components .kinds li').first().textContent() === styles, 'the library says so itself', styles);
    const t4 = Date.now();
    await centre(d, at(book), 1500);
    await d.sleep(900);
    await centre(d, at(pay), 900); // the other row
    await d.sleep(500);
    await centre(d, at(book), 900);
    await until(d, t4, 5600); // "Take these two."
    for (const v of [book, reserve]) await d.label(at(v).locator('.stage'), `corners ${v.style.radius}`, {tone: 'warn'});
    await vo4;
    await d.clearLabels();

    d.beat('fonts');
    const t5 = Date.now(), vo5 = d.say('n5', {wait: false});
    const fell = d.page.locator('table.fonts tr.fell');
    await centre(d, fell, 1200);
    await until(d, t5, 3800); // "And the billing page asks for"
    await d.label(fell.locator('td').nth(1), 'brand font asked for, not drawn', {tone: 'bad', side: 'bottom'});
    await vo5;
    await d.clearLabels();

    d.beat('trace');
    const t6 = Date.now(), vo6 = d.say('n6', {wait: false});
    await centre(d, at(pay), 1100);
    const drawn = at(pay).locator('dd', {hasText: 'PayButton'}).first();
    need(/src\/billing\/PayButton\.jsx/.test(await drawn.textContent()), 'the file is shown', await drawn.textContent());
    await d.label(drawn, 'the component, and its file', {tone: 'good'});
    await until(d, t6, 4000);
    await d.clearLabels();
    await openTop(st, d, async () => {
      await d.click(at(pay).locator('a', {hasText: 'Show on the live page'}), {ms: 480, after: 0});
      await d.page.waitForURL(/design-library\/live\//, {waitUntil: 'load'});
    });
    await d.waitFor(() => {
      const f = document.getElementById('app'), m = document.getElementById('mark');
      const b = f?.contentDocument?.querySelector('button.pay');
      if (!b || !m || m.hidden) return false;
      const r = m.getBoundingClientRect(), q = b.getBoundingClientRect(), o = f.getBoundingClientRect();
      const k = o.width / f.contentWindow.innerWidth; // the film's zoom, which the app's own numbers leave out
      return Math.abs(r.left + r.width / 2 - o.left - k * (q.left + q.width / 2)) < 4 && Math.abs(r.top + r.height / 2 - o.top - k * (q.top + q.height / 2)) < 4;
    }, undefined, {timeout: 8000});
    await d.label('#mark', 'the exact button', {tone: 'good', outline: false, side: 'bottom'});
    await vo6;
    await d.clearLabels();
    await backToApp(st, d, d.env.PROXY_URL + 'billing');
    await heading(d, 'Billing');

    // Claude reads the same library, and edits the working copy.
    d.beat('fix');
    const t7 = Date.now(), vo7 = d.say('n7', {wait: false});
    // Scaled, not reflowed: both libraries must see the same window width.
    await d.lane(LANE, {ms: 600, fit: 'scale'});
    await show(d, {t: 'call', s: 'design_library summary before'}, {t: 'warn', s: '7 button styles, drawn separately by 7 components'},
      {t: 'warn', s: lost[0].fallback + ' is asked for on /billing and not drawn'});
    for (const [i, fix] of FIXES.entries()) {
      await until(d, t7, [6600, 8800][i] ?? 0); // "one shared button", "the brand font"
      for (const [name, text] of Object.entries(fix.write || {})) {
        fs.mkdirSync(path.dirname(path.join(APP, name)), {recursive: true});
        fs.writeFileSync(path.join(APP, name), text);
      }
      applyFix(APP, fix);
      await show(d, ...fix.hud.map((s) => ({t: 'ok', s})));
    }
    await vo7;

    // The same four pages again.
    d.beat('rerun');
    const vo8 = d.say('n8', {wait: false});
    // Rooms first: starting reads the open page, and Billing still runs the old code.
    await d.click('nav a[href="/"]', {frame: 'content', ms: 420});
    await heading(d, 'Rooms');
    await read(st, d, async () => {
      await library(st, {action: 'record', proxy_id: d.env.PROXY_ID, name: 'after'});
      await show(d, {t: 'call', s: 'design_library record after'});
    });
    await walk(st, d);
    await library(st, {action: 'stop', proxy_id: d.env.PROXY_ID});
    await vo8;

    const cmp = (await library(st, {action: 'compare', before: 'before', after: 'after'})).comparison;
    const count = (label) => cmp.counts.find((c) => c.label === label);
    const b = count('button styles'), f = count('font families'), miss = count('fonts not drawn as asked');
    need(!(cmp.warnings || []).length, 'the two walks cover the same pages', cmp.warnings);
    need(b.before === 7 && b.after === 2, 'button styles 7 to 2', b);
    need(f.before === 2 && f.after === 1 && miss.before === 1 && miss.after === 0, 'fonts 2 to 1, none missing', [f, miss]);
    d.beat('compare');
    const t9 = Date.now(), vo9 = d.say('n9', {wait: false});
    await show(d, {t: 'call', s: 'design_library compare before after'});
    await until(d, t9, 2300); // "two"
    await show(d, {t: 'ok', s: `button styles: ${b.before} → ${b.after}`});
    await d.badge(`${b.before} → ${b.after}`, 'button styles in the whole app', {tone: 'good', mode: 'stamp', at: 'middle', holdMs: 3000});
    await until(d, t9, 5600); // "every page is back"
    await show(d, {t: 'ok', s: `fonts: ${f.before} → ${f.after}, none missing`});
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
