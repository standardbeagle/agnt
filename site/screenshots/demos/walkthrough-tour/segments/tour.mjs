// Act 1, the live tour. The coding assistant has built "order ahead" for a
// coffee shop and walks you through it with agnt's walkthrough tool: the same
// PROXY EXEC of window.__devtool.walkthrough.start the MCP `walkthrough` tool
// sends. Each advance type is real: step 1 runs on a timer, step 2 waits for
// the click on its highlighted Add button (a gesture with a label shows it),
// step 3 waits for the app's URL to reach /checkout, and steps 4-5 run on
// timers. When the finished panel is closed, the overlay's replay launcher
// stays in the page (the started script stays registered). Then the tour is published as a
// public share (PUBLISH CREATE, the daemon verb behind the MCP `publish` tool)
// with a snapshot of the menu as the share's page; the share link goes to the
// next segment through out/.work, never to the log.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {CSS, SNAPSHOT} from '../upstream.mjs';
import {STEPS_LIVE, STEPS_SHARED, SHARE_FILE, decode} from './tour-steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const LANE = 640;
const log = [];
const show = async (d, ...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 14}); };
const count = (d) => d.cf().evaluate(() => document.querySelector('.cart-count').textContent.trim());
const status = (d) => d.page.evaluate(() => window.__devtool_walkthrough_host && window.__devtool_walkthrough_host.status());
const launcher = (d) => d.page.locator('#__wt_launcher');

export async function setup(d) {
  await d.cf().waitForSelector('.menu', {timeout: 15000});
  await d.moveTo(1100, 880, {ms: 0});
}

export default async function run(d) {
  // Context first, on a slow drift.
  const vo0 = d.say('n0', {wait: false});
  await d.push('.menu', {scale: 1.12, ms: 10500});
  await vo0;

  // agnt, in plain words.
  const vo1 = d.say('n1', {wait: false});
  await d.unfocus({ms: 800, wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 4200, sfx: false});
  await vo1;

  // Claude calls the walkthrough tool; the tour starts in the page.
  d.beat('tour');
  const vo2 = d.say('n2', {wait: false});
  await d.lane(LANE, {ms: 600});
  await show(d, {t: 'note', s: 'Built order ahead. Let me show you.'});
  await d.sleep(1300);
  await show(d, {t: 'call', s: 'walkthrough start · "Order ahead" · 5 steps'},
    {t: 'out', s: 'timer · click · wait for /checkout · timer · timer'});
  await d.sleep(1700);
  await d.lane(0, {ms: 600});
  await d.walkthrough(STEPS_LIVE, {id: 'order-ahead', title: 'Order ahead'});
  await vo2;

  // Step 2: the gesture with its label; the tour waits for the click.
  await d.walkthroughStep(2);
  d.beat('gesture');
  const vo3 = d.say('n3', {wait: false});
  await d.sleep(6000); // the click comes as the voice asks for it
  await d.click('.add-flat');
  await d.walkthroughStep(3);
  if ((await count(d)) !== '1') throw new Error('Add did not reach the cart: ' + await count(d));
  await vo3;

  // Step 3: waits on the app (the URL reaching /checkout).
  d.beat('wait');
  const vo4 = d.say('n4', {wait: false});
  await d.sleep(4300);
  const st3 = await status(d);
  if (!st3 || st3.stepIndex !== 2) throw new Error('step 3 moved on before checkout: ' + JSON.stringify(st3));
  await d.click('.cart');
  await d.walkthroughStep(4);
  const url = await d.cf().evaluate(() => location.pathname);
  if (url !== '/checkout') throw new Error('step 4 without checkout: ' + url);
  await vo4;

  // Steps 4-5 on timers.
  d.beat('timer');
  // The line runs over the step change, so wait for the step first.
  const vo5 = d.say('n5', {wait: false});
  await d.walkthroughStep(5);
  await vo5;
  await d.waitFor(() => {
    const h = window.__devtool_walkthrough_host;
    return h && !h.status().running;
  }, undefined, {frame: 'chrome', timeout: 15000});

  // Close the finished panel; the replay launcher stays in the page.
  await d.sleep(500);
  await d.click(d.page.locator('#__wt_panel [data-act="stop"]'));
  await launcher(d).waitFor({state: 'visible', timeout: 5000});
  d.beat('replay');
  const vo6 = d.say('n6', {wait: false});
  await d.label(launcher(d), 'replay the tour any time', {tone: 'good', frame: 'chrome'});
  await vo6;
  await d.clearLabels();

  // Publish: the same tour as a share link, over a snapshot of the menu.
  d.beat('publish');
  const vo7 = d.say('n7', {wait: false});
  const res = decode(await d.session.conn.req('PUBLISH CREATE', {walkthrough: {
    version: 'v1', id: 'order-ahead', title: 'Order ahead', board: {html: SNAPSHOT, css: CSS}, steps: STEPS_SHARED}}));
  if (!res.id || !/^\/s\/[A-Za-z0-9_-]{20,}$/.test(res.share_url || '')) throw new Error('PUBLISH CREATE gave no share link');
  fs.mkdirSync(path.dirname(path.join(here, SHARE_FILE)), {recursive: true});
  fs.writeFileSync(path.join(here, SHARE_FILE), JSON.stringify({id: res.id, url: res.share_url}), {mode: 0o600});
  console.log('  share created', res.id);
  await d.sleep(3700);
  await d.lane(LANE, {ms: 600}); // not before there is something in it
  await show(d, {t: 'note', s: ''},
    {t: 'call', s: 'publish create · "Order ahead" · 3 steps + page snapshot'});
  await d.sleep(3600);
  await show(d, {t: 'ok', s: 'share link /s/•••••• (token shown once)'},
    {t: 'out', s: 'viewers: the tour + feedback · no dev setup'});
  await vo7;
  await d.say('n7b');
  d.mark('tour-end');
  await d.sleep(400);
}
