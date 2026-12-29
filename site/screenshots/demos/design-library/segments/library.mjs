// "Four pixels off" (design-library, Pro). Larkfield, a seven-page music school
// site with 14 spacing slips, is read by agnt's design library. Claude's calls
// are the real `design_library` MCP tool through `agnt mcp`, licence gate
// included; the library and the "live page" are the ones the proxy serves, and
// they are pressed for real. Claude is scripted: its edits are real edits to
// the working copy, one for each fix the tool lists. The take throws when a
// number the narration says does not hold: 14 differences, three price cards
// at 20px against 24px, "Merged in your code", and none at the end.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {CSS, resetApp} from '../upstream.mjs';
import {startMCP} from '../../flow-history/segments/mcp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// The project of the proxy (setup.proxy.path) and of the AI's calls: they share one library.
const PROJECT = path.resolve(here, '../out/.work/larkfield');
const LANE = 700;
const LIBRARY = '__agnt/design-library/';

const need = (ok, what, got) => { if (!ok) throw new Error(`proof failed: ${what}; got ${JSON.stringify(got)}`); };
const until = (d, t0, ms) => d.sleep(Math.max(0, t0 + ms - Date.now()));
const heading = (d, text) => d.waitFor((t) => document.querySelector('h1')?.textContent === t, text, {timeout: 15000});

async function library(st, args) {
  const r = await st.mcp.call('design_library', args);
  if (r.isError) throw new Error(`design_library ${args.action} failed: ${r.text}`);
  return r.structured.result;
}
async function differences(st) {
  const groups = (await library(st, {action: 'summary', section: 'differences', limit: 100})).differences || [];
  return groups.flatMap((g) => g.versions.map((v) => ({group: g.id, selector: g.selector, prop: g.prop, usual: g.usual_value, ...v})));
}
// Counted as the library counts them: versions with no usual one among them are
// one difference fewer than there are versions.
const count = (slips) => slips.length - new Set(slips.filter((v) => !v.instead_of).map((v) => v.group)).size;
async function read(st, d) {
  const crawl = (await library(st, {action: 'crawl', proxy_id: d.env.PROXY_ID, wait_seconds: 0})).crawl;
  need(!crawl?.error, 'the library starts reading', crawl);
}
async function readDone(st) {
  for (const t0 = Date.now(); ;) {
    const {crawl} = await library(st, {action: 'status'});
    if (!crawl.running) { need(!crawl.error, 'the library was read', crawl); return; }
    if (Date.now() - t0 > 240000) throw new Error('the library was not read in 4 minutes');
    await new Promise((r) => setTimeout(r, 500));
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
// A long page, scrolled so that `sel` is under the page's header.
const glide = (d, sel, ms) => d.page.evaluate(async ([s, dur]) => {
  const bar = document.querySelector('.top').getBoundingClientRect().height;
  const from = scrollY, to = from + document.querySelector(s).getBoundingClientRect().top - bar - 16, t0 = performance.now();
  await new Promise((done) => (function step() {
    const t = Math.min(1, (performance.now() - t0) / dur);
    scrollTo(0, from + (to - from) * (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2));
    if (t < 1) requestAnimationFrame(step); else done();
  })());
}, [sel, ms]);

export async function setup(d) {
  resetApp();
  fs.rmSync(path.join(PROJECT, '.agnt'), {recursive: true, force: true});
  fs.mkdirSync(PROJECT, {recursive: true});
  const mcp = startMCP({cwd: PROJECT, env: {AGNT_PROJECT_PATH: PROJECT}});
  await mcp.init();
  await d.goto(d.env.PROXY_URL);
  await heading(d, 'Learn an instrument near home');
  await d.waitFor(() => window.__devtool_core && window.__devtool_core.isConnected(), undefined, {timeout: 15000});
  await d.moveTo(1500, 820, {ms: 0});
  return {mcp};
}

export default async function run(d) {
  const st = d.prep, log = [];
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 15}); };
  const by = (vo, f) => until(d, vo.t0, d.sayDurs[vo.id] * 1000 * f);
  const say = (id, opts) => { const vo = {id, t0: Date.now(), done: d.say(id, {wait: false, ...opts})}; vo.done.catch(() => {}); return vo; };
  try {
    // ---- the site ----------------------------------------------------------
    const v0 = say('n0');
    d.push('.hero', {scale: 1.06, ms: 4200, frame: 'content'}).catch(() => {});
    await by(v0, 0.45);
    await d.unfocus({ms: 500});
    await d.click('nav a[href="/lessons"]', {frame: 'content', ms: 500});
    await heading(d, 'Lessons');
    await v0.done;

    // ---- what agnt is, and the first reading -------------------------------
    d.beat('agnt');
    const v1 = say('n1');
    await d.click('nav a[href="/pricing"]', {frame: 'content', ms: 500});
    await heading(d, 'Prices');
    await d.badge('agnt', 'wraps your AI coding tools · gives them an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3400, sfx: false});
    await by(v1, 0.72);
    await d.lane(LANE, {ms: 500, fit: 'scale'});
    await read(st, d);
    await show({t: 'call', s: 'design_library crawl'});
    await v1.done;
    d.mark('w1-a');
    await readDone(st);
    const slips = await differences(st);
    console.log('  differences:', JSON.stringify(slips.map((v) => [v.selector, v.prop, v.value, v.instead_of, v.uses, v.fix])));
    need(count(slips) === 14, '14 spacing differences', count(slips));
    const overview = await library(st, {action: 'summary'});
    need(overview.pages === 7, 'seven pages', overview.pages);
    d.mark('w1-b');
    await show({t: 'ok', s: '7 pages read'});
    await d.sleep(700);

    // ---- the library -------------------------------------------------------
    d.beat('library');
    const v2 = say('n2');
    await d.unhud();
    await d.lane(0, {ms: 0});
    await openTop(st, d, () => d.page.goto(d.env.PROXY_URL + LIBRARY, {waitUntil: 'load'}));
    await by(v2, 0.3);
    await glide(d, '#colors', 900);
    await by(v2, 0.52);
    await glide(d, '#type', 900);
    await by(v2, 0.74);
    await glide(d, '#components', 1100);
    await v2.done;

    // ---- one difference, side by side --------------------------------------
    d.beat('differences');
    const card = slips.find((v) => /price-card/.test(JSON.stringify([v.fix, v.css, v.examples])) && v.prop === 'padding');
    need(card && card.value === '20px' && card.instead_of === '24px' && card.uses === 3, 'three price cards at 20px instead of 24px', card);
    const group = d.page.locator(`#g-${card.group}`), odd = d.page.locator(`#d-${card.fp}`), usual = group.locator('.copy.usual');
    const v3 = say('n3');
    await glide(d, `#g-${card.group}`, 1300);
    await by(v3, 0.26);
    await d.label(usual.locator('.frame'), 'usually 24px', {tone: 'good', side: 'bottom'});
    await by(v3, 0.45);
    await d.label(odd.locator('.frame'), 'here, 20px', {tone: 'bad', side: 'bottom'});
    await by(v3, 0.74);
    const line = odd.locator('pre .add', {hasText: 'padding'}).first(); // + is the rule here, - the usual one
    need(/padding/.test(await line.textContent()), 'the line that causes it is marked', await line.textContent());
    await d.label(line, 'the line that does it', {tone: 'warn', only: true});
    await v3.done;
    await d.clearLabels();

    // ---- on the running site -----------------------------------------------
    d.beat('live');
    const v4 = say('n4');
    await openTop(st, d, () => d.click(odd.locator('a.go'), {ms: 500, after: 100}));
    const said = d.page.locator('#said');
    const hears = (re) => d.waitFor((s) => new RegExp(s).test(document.getElementById('said')?.textContent || ''), re.source, {timeout: 15000})
      .catch(async (e) => need(false, `the page says ${re}`, [d.page.url(), await said.textContent({timeout: 1000}).catch(() => e.message)]));
    await hears(/^3 of 6 here have 20px\. The usual is 24px\.$/);
    await d.stage();
    const priceCard = d.page.frameLocator('#app').locator('.price-card').first();
    const padding = () => priceCard.evaluate((e) => getComputedStyle(e).paddingTop);
    await by(v4, 0.42);
    const merged = d.page.locator('#pick button', {hasText: 'Merged: 24px'});
    await d.click(merged, {ms: 500});
    await hears(/^Preview: 3 of 6 here changed from 20px to 24px/);
    need(await padding() === '24px', 'the preview is on the page', await padding());
    need(fs.readFileSync(CSS, 'utf8').includes('.price-card{padding:20px}'), 'the preview left the code alone', null);
    await by(v4, 0.72);
    await d.label(said, 'only a preview', {tone: 'info', side: 'bottom'});
    await v4.done;
    await d.clearLabels();

    // ---- Claude makes the change -------------------------------------------
    d.beat('fix');
    const v5 = say('n5');
    await d.click(d.page.locator('#pick button').first(), {ms: 420});
    await by(v5, 0.25);
    await d.hud([{t: 'call', s: 'design_library differences'}, {t: 'ok', s: card.fix}], {title: 'Claude · via agnt', pos: 'bottom-left'});
    // Each fix is the line of pages.css that names the element.
    const drop = (from) => {
      const css = fs.readFileSync(CSS, 'utf8');
      need(css.split(from).length === 2, 'the line is in pages.css once', from);
      fs.writeFileSync(CSS, css.replace(from, ''));
    };
    await by(v5, 0.5);
    drop('@media (min-width:1100px){.price-card{padding:20px}}\n');
    await hears(/^Merged in your code\./);
    need(await padding() === '24px', 'the site itself has 24px now', await padding());
    await d.label(said, '', {tone: 'good'});
    d.sfx('chime');
    await v5.done;
    await d.clearLabels();
    await d.unhud();

    // ---- the other thirteen ------------------------------------------------
    d.beat('rest');
    await backToApp(st, d, d.env.PROXY_URL + 'teachers');
    await d.lane(LANE, {ms: 0, fit: 'scale'});
    const v6 = say('n6');
    const rest = fs.readFileSync(CSS, 'utf8').split('\n').filter(Boolean);
    need(rest.length === 13, 'thirteen lines left', rest);
    const has = (word) => (l) => l.includes(word);
    const stops = [['teachers', 'Teachers', [has('teacher'), has('lesson'), has('price')]], ['events', 'Events', [has('event')]], ['contact', 'Contact', [has('contact'), has('about')]]];
    let fixed = 0;
    for (const [i, [route, title, mine]] of stops.entries()) {
      if (i) {
        await by(v6, i / 3);
        await d.click(`nav a[href="/${route}"]`, {frame: 'content', ms: 420});
      }
      await heading(d, title);
      for (const l of rest.filter((x) => mine.some((m) => m(x)))) { drop(l + '\n'); fixed++; }
      await show({t: 'call', s: `Edit pages.css (${title})`}, {t: 'ok', s: `${1 + fixed} of 14 fixed`});
    }
    need(fixed === 13 && !fs.readFileSync(CSS, 'utf8').trim(), 'every line is gone', fixed);
    await v6.done;

    // ---- read again --------------------------------------------------------
    await show({t: 'call', s: 'design_library crawl'});
    await read(st, d);
    await d.sleep(900);
    d.mark('w2-a');
    await readDone(st);
    const left = await differences(st);
    need(left.length === 0, 'no differences left', left.map((v) => [v.selector, v.prop, v.value, v.instead_of]));
    d.mark('w2-b');
    d.beat('again');
    const v7 = say('n7');
    await d.unhud();
    await d.lane(0, {ms: 0});
    await openTop(st, d, () => d.page.goto(d.env.PROXY_URL + LIBRARY + '#differences', {waitUntil: 'load'}));
    const none = d.page.locator('#differences .empty');
    need(/^No differences: every kind of element/.test(await none.textContent()), 'the library says so itself', await none.textContent());
    await by(v7, 0.5);
    await d.badge('14 → 0', 'spacing differences on seven pages', {tone: 'good', mode: 'stamp', at: 'middle', holdMs: 2600});
    await v7.done;

    // The tagline: its first words on the last shot, the cut is the pause.
    const v8 = say('n8a', {breathMs: 0});
    await d.push('#differences', {scale: 1.05, ms: 2200});
    await v8.done;
    d.mark('tagline');
    await d.sleep(650);
  } finally {
    st.mcp?.close();
  }
}
