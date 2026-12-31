// The page half of the film: a berth card on the live page is picked in
// Inspect and sent with Design > Send to Figma. setup() starts the real `agnt
// run claude` (session.mjs), so the panel's message goes to its terminal.
// The take throws unless
//  - the dialog lists the canvas as something that does not map;
//  - agnt saved the export in the project's .agnt/figma/ and it holds this card;
//  - the message Claude received names that export.
// It then keeps the export in out/export/: that same folder is what gets built
// in Figma for the second half.
//
// FIGMA_FILE_URL is the design file to send to. The film never shows it: the
// field is blurred before the link goes in.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {startSession, aiLog, until} from '../session.mjs';
import {PROJECT} from '../upstream.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXPORT = path.join(here, '..', 'out', 'export');
const CARD = '#north-quay-14';
const speak = (d, id, o = {}) => {
  const t0 = d.now(), done = d.say(id, {wait: false, breathMs: 220, ...o});
  done.catch(() => {});
  return {done, at: (s) => d.sleep(Math.max(0, t0 + s * 1000 - d.now()))};
};
const bug = (d) => d.page.locator('[aria-label="Toggle agnt developer panel"]');
const panelOpen = (d) => d.page.evaluate(() => {
  const r = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
  const p = r.querySelector('#__devtool-panel');
  if (!p) return false;
  const b = p.getBoundingClientRect(), cs = getComputedStyle(p);
  return b.width > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
});
const togglePanel = async (d, open) => {
  if ((await panelOpen(d)) === open) return;
  await d.click(bug(d), {ms: 450, after: 100});
  await until(`agnt's panel ${open ? 'opening' : 'closing'}`, async () => (await panelOpen(d)) === open, 4000, 50);
};

export async function setup(d) {
  if (!/^https:\/\/www\.figma\.com\/design\//.test(process.env.FIGMA_FILE_URL || '')) throw new Error('set FIGMA_FILE_URL to the Figma design file to send to');
  const st = await startSession(d.env);
  await d.goto(d.env.PROXY_URL);
  const live = () => window.__devtool_core && window.__devtool_core.isConnected();
  await d.cf().waitForFunction(live, undefined, {timeout: 15000});
  await d.page.waitForFunction(live, undefined, {timeout: 15000});
  await d.cf().waitForFunction(() => document.documentElement.dataset.ready === '1' && [...document.images].every((i) => i.complete), undefined, {timeout: 10000});
  await d.cf().evaluate(() => { try { localStorage.removeItem('__devtool_style_editor_pos'); } catch (e) { /* none */ } });
  await d.sleep(1200);
  await d.moveTo(1500, 90, {ms: 0});
  return st;
}

export default async function run(d) {
  try { await film(d); } finally { d.prep.stop(); }
}

async function film(d) {
  const cf = d.cf();
  // ── The card, and what the design file never got.
  d.push(CARD, {scale: 1.12, ms: 5200});
  const s1 = speak(d, 's1');
  await s1.at(5.2);
  for (const part of ['.berth-chart', '.berth-price', '.berth-fact:nth-child(2)']) {
    await d.moveTo(`${CARD} ${part}`, {ms: 550});
    await d.sleep(350);
  }
  await s1.done;
  const s2 = speak(d, 's2');
  await d.focus(CARD, {scale: 1.25, ms: 900});
  await s2.at(5.3);
  await d.label(`${CARD} .berth-facts`, '', {tone: 'warn'});
  await s2.at(6.7);
  await d.label(`${CARD} .berth-tide`, '', {tone: 'warn'});
  await s2.at(8.0);
  await d.label(`${CARD} .berth-price`, '', {tone: 'warn'});
  await s2.at(9.4);
  await d.label(CARD, 'the design file has none of this', {tone: 'warn', side: 'bottom', outline: false});
  await s2.done;
  await d.clearLabels();
  const s3 = speak(d, 's3');
  await d.unfocus({ms: 900});
  d.push(CARD, {scale: 1.08, ms: 6000});
  await s3.done;

  // ── Inspect, the card, Send to Figma.
  const s4 = speak(d, 's4');
  await d.unfocus({ms: 500});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 4200, sfx: false});
  await s4.at(4.9);
  await togglePanel(d, true);
  await d.click(d.page.locator('.__devtool-compose-bar .__devtool-inspect-btn'), {ms: 450, after: 200});
  await togglePanel(d, false);
  await s4.done;
  const s5 = speak(d, 's5');
  // The card's own border: anywhere else the click picks something inside it.
  const c = await d.boxOf(CARD);
  await d.click({x: c.x, y: c.y + c.height * 0.62, width: d.uiZoom, height: 1}, {ms: 500, after: 300});
  await until('Inspect opening', () => cf.evaluate(() => !!window.__devtool_style_editor?.getState().selector), 5000);
  const sel = await cf.evaluate(() => window.__devtool_style_editor.getState().selector);
  if (sel !== CARD) throw new Error('Inspect selected ' + sel);
  await d.click(cf.locator('#__devtool-style-design-menu-btn'), {ms: 450, after: 350});
  await d.click(cf.locator('#__devtool-style-figma-btn'), {ms: 400, after: 100});
  const dialog = cf.locator('#__devtool-figma-dialog'), input = dialog.locator('input[type=url]');
  await input.waitFor({timeout: 15000});
  await input.evaluate((e) => { e.style.filter = 'blur(7px)'; });
  await s5.done;

  // ── What goes, and what does not.
  d.beat('review');
  const s6 = speak(d, 's6');
  const body = dialog.locator('section');
  const scroll = (to, ms) => body.evaluate((e, {to, ms}) => new Promise((done) => {
    const from = e.scrollTop, end = to === 'losses' ? [...e.querySelectorAll('h3')].at(-1).offsetTop - e.offsetTop : to, t0 = performance.now();
    const step = (t) => { const k = Math.min(1, (t - t0) / ms); e.scrollTop = from + (end - from) * (k < 0.5 ? 2 * k * k : 1 - 2 * (1 - k) ** 2); if (k < 1) requestAnimationFrame(step); else done(); };
    requestAnimationFrame(step);
  }), {to, ms});
  await d.focus(body, {ms: 700, scale: 1.2});
  const words = await body.innerText();
  console.log('  dialog\n' + words.replace(/^/gm, '    '));
  for (const part of ['North Quay 14', 'Shore power', 'High 21:40, 4.1 m', '--note', '--gap-card', 'Name: berth-card']) if (!words.includes(part)) throw new Error('the dialog does not list ' + part);
  await s6.at(3.4);
  await scroll(260, 1800);
  await s6.at(6.0);
  await scroll(520, 1500);
  await s6.done;
  d.beat('limits');
  const s7 = speak(d, 's7');
  await scroll('losses', 700);
  const canvas = body.locator('details', {hasText: 'canvas'}).last();
  if (!(await canvas.count())) throw new Error('the dialog does not list the canvas');
  await d.click(canvas.locator('summary'), {ms: 500, after: 150});
  await canvas.evaluate((e) => e.scrollIntoView({block: 'center'}));
  await d.label(canvas, '', {tone: 'warn'});
  await s7.done;
  await d.clearLabels();

  // ── The link, the request, Send.
  d.beat('link');
  const s8 = speak(d, 's8');
  await d.focus(dialog, {ms: 500, scale: 1.05});
  await d.click(input, {ms: 450, after: 100});
  await input.fill(process.env.FIGMA_FILE_URL);
  await d.sleep(350);
  await d.click(dialog.locator('button', {hasText: 'Prepare request'}), {ms: 450, after: 100});
  await until('the request in the panel', () => panelOpen(d), 15000);
  await d.unfocus({ms: 400});
  await d.sleep(500);
  await d.click(d.page.locator('.__devtool-compose-bar .__devtool-send'), {ms: 500, after: 200});
  d.sfx('whoosh');
  const got = await until('the request reaching Claude', () => aiLog().find((e) => /Build the component/.test(e.msg || '')), 15000);

  const dir = path.join(PROJECT, '.agnt', 'figma'), slugs = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  if (slugs.length !== 1) throw new Error('expected one export, found ' + slugs.length);
  const slug = slugs[0];
  if (!got.msg.includes(`export ${slug}.`)) throw new Error('Claude got another export:\n' + got.msg);
  const files = fs.readdirSync(path.join(dir, slug));
  if (!files.includes('limits.json')) throw new Error('the export is incomplete: ' + files);
  fs.rmSync(EXPORT, {recursive: true, force: true});
  fs.cpSync(dir, EXPORT, {recursive: true});
  console.log('  export', slug, files.join(' '));
  await s8.done;
  d.beat('sent');
  const s9 = speak(d, 's9');
  await togglePanel(d, false);
  await d.click(cf.locator('#__devtool-style-panel').locator('[title="Close"], [aria-label="Close"]').first(), {ms: 400, after: 100});
  await until('Inspect closing', () => cf.evaluate(() => !window.__devtool_style_editor.getState().isOpen), 4000, 50);
  await d.lane(720, {ms: 500, fit: 'scale'});
  const needs = (...ls) => d.hud([{t: 'user', s: got.msg.split('\n')[0]}, ...ls], {pos: 'lane', title: 'Claude · via agnt run', dim: false});
  await needs();
  await s9.at(3.2);
  await needs({t: 'note', s: 'needs: Figma\u2019s MCP server, connected'});
  await s9.at(5.4);
  await needs({t: 'note', s: 'needs: Figma\u2019s MCP server, connected'}, {t: 'note', s: 'needs: a Full seat, on a paid plan'});
  await s9.done;
  await d.sleep(300);
}
