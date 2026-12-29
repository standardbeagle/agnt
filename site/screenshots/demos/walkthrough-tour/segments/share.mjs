// Act 2, the share link. A viewer opens the public share act 1 created: the
// daemon's token-gated public plane (AGNT_PUBLIC_ADDR, loopback here) serves
// the menu snapshot with the same walkthrough player and agnt's feedback
// widget, and nothing from the dev surface. The viewer takes the tour, clicks
// the highlighted Add, and sends feedback; the feedback row is then read back
// over the owner-scoped control plane (PUBLISH FEEDBACK, the daemon verb behind
// the MCP `publish` tool's feedback action) and the share is revoked.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {SHARE_FILE, decode} from './tour-steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const LANE = 640;
const MESSAGE = 'Love it. Can I save my usual order?';
// The film's uiZoom is CSS zoom on <html>. The public walkthrough player
// positions its highlight (a fixed element) from getBoundingClientRect, so
// under a zoomed <html> the highlight is zoomed twice and lands off target.
// For this page, the zoom moves from <html> onto its children instead (the
// app, the player card, the feedback widget, the engine's stage), leaving the
// player's highlight and gesture unzoomed: the same picture, highlights on
// target. CSSOM only, so the share's CSP is untouched.
const ZOOM_CSS = (z) => `html{zoom:1 !important}
html>:not(head):not(body),body>:not(#__wt_player_highlight):not(#__wt_player_gesture){zoom:${z}}`;
const moveZoom = (d) => d.page.evaluate((css) => {
  const s = new CSSStyleSheet();
  s.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, s];
}, ZOOM_CSS(d.uiZoom));
const waitStep = (d, n, timeout = 15000) =>
  d.waitFor((k) => document.body.innerText.includes('Step ' + k + ' of 3'), n, {frame: 'content', timeout});

export async function setup(d) {
  const share = JSON.parse(fs.readFileSync(path.join(here, SHARE_FILE), 'utf8'));
  await d.page.goto(d.env.PUBLIC_URL + share.url, {waitUntil: 'load', timeout: 30000});
  await d.cf().waitForSelector('.menu', {timeout: 15000});
  await waitStep(d, 1);
  await d.stage();
  await moveZoom(d);
  await d.moveTo(1500, 700, {ms: 0});
  return share;
}

export default async function run(d) {
  const share = d.prep;
  // The viewer: no dev setup, just the link.
  d.beat('viewer');
  const vo8 = d.say('n8', {wait: false});
  await d.label('.menu', 'the share link · a snapshot of the page', {tone: 'good'});
  await waitStep(d, 2);
  await d.clearLabels();
  await d.sleep(2400);
  await d.click('.add-flat');
  await waitStep(d, 3);
  await vo8;

  // Feedback from the viewer.
  d.beat('form');
  const vo8b = d.say('n8b', {wait: false});
  const toggle = d.page.locator('#__agnt_feedback button', {hasText: 'Feedback'});
  await d.click(toggle);
  await d.type('#__agnt_feedback_message', MESSAGE);
  await d.click(d.page.locator('#__agnt_feedback_panel button', {hasText: 'Send'}));
  await d.waitFor(() => /feedback was sent/i.test(document.body.innerText), undefined, {frame: 'content', timeout: 8000});
  await vo8b;

  // Claude reads it back over the control plane.
  const fb = decode(await d.session.conn.req('PUBLISH FEEDBACK', {id: share.id}));
  const row = (fb.rows || []).map((r) => JSON.parse(r.body)).find((b) => b.message === MESSAGE);
  if (!row) throw new Error('the feedback never reached the owner: ' + JSON.stringify(fb).slice(0, 300));
  await d.lane(LANE, {ms: 600});
  d.beat('feedback');
  const vo9 = d.say('n9', {wait: false});
  const log = [];
  const show = async (...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 12}); };
  await show({t: 'call', s: 'publish feedback · "Order ahead"'}, {t: 'ok', s: `"${row.message}"`});
  await d.sleep(2200);
  await show({t: 'out', s: `${fb.total} row · step "${row.stepId}"`});
  await d.sleep(4200);
  await show({t: 'note', s: ''}, {t: 'note', s: 'A saved usual order. On it.'});
  await vo9;

  // Tagline as the lane closes (no camera move: a transform on the page
  // would move the player's unzoomed highlight off target again).
  const vo10 = d.say('n10a', {wait: false, breathMs: 0});
  await d.sleep(500);
  await d.lane(0, {ms: 900});
  await vo10;
  d.mark('tagline');
  await d.sleep(700);
  await d.session.conn.req('PUBLISH REVOKE', {id: share.id}).catch((e) => console.log('  revoke:', e.message));
  fs.rmSync(path.join(here, SHARE_FILE), {force: true});
}
