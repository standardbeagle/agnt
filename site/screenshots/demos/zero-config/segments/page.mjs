// Three layers break while the AI tool sits in its terminal. The page is the
// real one, through the proxy agnt made; the lane on the left is the SAME
// terminal session as the launch take (ttyd attached to its tmux). Every
// message shown there was typed into the session by agnt, and is checked
// against the stand-in's log of its own input. Raw sizes are measured from the
// dev server's output and the browser's own error events.
import fs from 'node:fs';
import {state, until, devOutput, lineCount, sayOver, TTY} from './shared.mjs';

const PROJECT = '/tmp/zc-world/home/updraft-kites';
const LANE = 840;
const msgs = async () => (await state()).ai.filter((x) => x.msg);
// What agnt types is one message per ping: "[agnt] …", then a pull: line. An
// error it has told the AI about must never be in a second one.
const toldOnce = async (what, re) => {
  const hits = (await msgs()).filter((x) => /^\[agnt\]/.test(x.msg) && re.test(x.msg));
  if (hits.length !== 1) throw new Error(`${what}: told ${hits.length} times, not once: ` + JSON.stringify(hits.map((x) => x.msg)));
  return hits[0];
};
const CAUSE = {build: /Expected "\)" but found ";"/, server: /POST \/api\/checkout|reading 'zip'/, page: /reading 'off'/};
const inFrame = (d, sel) => d.cf().locator(sel);

// agnt's in-page incident cards sit over the form; close them between acts.
const closeCards = (d) => d.page.evaluate(() => {
  const l = window.__devtool_agentloop;
  for (const c of l.cards()) l.dismiss(c.fp);
});

export async function setup(d) {
  const st = {pageErrors: []};
  d.page.on('pageerror', (e) => st.pageErrors.push({at: Date.now(), message: e.message, stack: e.stack || ''}));
  await d.cf().waitForSelector('#items li', {timeout: 15000});
  // The running terminal, beside the page.
  await d.page.evaluate(([src, w, z]) => {
    const t = document.createElement('iframe');
    t.id = '__zc_term'; t.name = '__zc_term'; t.src = src;
    t.style.cssText = `position:fixed;left:0;top:0;width:${w / z}px;height:100%;border:0;border-right:1px solid #232a38;background:#0b0e14;z-index:2147483601;`; // over the engine's lane panel (2147483600), which would hide it
    document.documentElement.appendChild(t);
  }, [TTY, LANE, d.uiZoom]);
  await d.page.frameLocator('#__zc_term').locator('.xterm-screen').waitFor({timeout: 15000});
  await d.lane(LANE, {ms: 0, fit: 'reflow'});
  await d.sleep(1500);
  await d.moveTo(1500, 880, {ms: 0});
  // The take starts from a quiet session.
  const m = await msgs();
  if (m.length) throw new Error('unexpected messages before the first bug: ' + JSON.stringify(m));
  return st;
}

// agnt's own delivery time varies by seconds. Once the line has been said, the
// rest of the wait lies between two marks and demo.json's keep ranges cut it.
const cutWait = async (d, name, line, event) => {
  event.catch(() => {});
  await line;
  d.mark(`${name}-a`);
  const got = await event;
  await d.sleep(250); // the terminal paints the message before the cut lands
  d.mark(`${name}-b`);
  return got;
};

export default async function run(d) {
  const st = d.prep;
  // ---- build ---------------------------------------------------------------
  d.beat('build');
  const vo3 = sayOver(d, 'n3');
  await d.push('#total', {scale: 1.06, ms: 2600}).catch(() => {});
  const raw0 = await devOutput();
  const cart = `${PROJECT}/src/cart.ts`;
  const good = fs.readFileSync(cart, 'utf8');
  if (!good.includes('l.price * l.qty, 0);')) throw new Error('cart.ts is not the planted source');
  fs.writeFileSync(cart, good.replace('l.price * l.qty, 0);', 'l.price * l.qty, 0;'));
  const build = await cutWait(d, 'w1', vo3, until('the build failure reached the AI', (s) => s.ai.find((x) => /Build failed: Expected "\)" but found ";".*src\/cart\.ts:10/.test(x.msg || '')), 15000));
  console.log('  build msg:', JSON.stringify(build.msg));
  await d.cf().waitForSelector('vite-error-overlay', {timeout: 1500}).catch(() => console.log('  (no vite overlay)'));
  const rawBuild = lineCount((await devOutput()).slice(raw0.length));
  const gotBuild = (await msgs()).filter((x) => x.at <= build.at);
  if (rawBuild < 20) throw new Error(`narration says a wall of output; the dev server printed ${rawBuild} lines`);
  console.log(`  build: raw ${rawBuild} lines -> ${gotBuild.length} messages, ${lineCount(gotBuild.map((x) => x.msg).join('\n'))} lines`);
  d.beat('build-told');
  const vo4 = sayOver(d, 'n4');
  await d.badge(`${rawBuild} lines → ${lineCount(gotBuild.map((x) => x.msg).join('\n'))}`, 'build output, then what your AI was sent', {tone: 'good', mode: 'stamp', at: 'bottom', holdMs: 3600});
  await until('the build fix', (s) => s.ai.some((x) => x.fixed === 'src/cart.ts'), 15000);
  await d.cf().waitForSelector('#items li', {timeout: 15000});
  await vo4;

  await closeCards(d);
  await d.unfocus({ms: 400});

  // ---- server --------------------------------------------------------------
  d.beat('server');
  const n0 = (await msgs()).length;
  const vo5 = sayOver(d, 'n5');
  await d.click('#place');
  await inFrame(d, '#status.bad').waitFor({timeout: 8000});
  await d.label('#status', 'the page names no cause', {tone: 'bad', side: 'bottom'});
  await vo5;
  const srv = await until('the server error reached the AI', (s) => s.ai.filter((x) => x.msg).slice(n0).find((x) => /^\[agnt\][^\n]*POST \/api\/checkout → 500[^\n]*reading 'zip'/.test(x.msg)), 15000);
  d.beat('server-told');
  const vo6 = sayOver(d, 'n6');
  await d.clearLabels();
  console.log('  server:', JSON.stringify(srv.msg));
  // Only the checkout failed here; the build's failed request was read and fixed.
  if (/other requests? failed too/.test(srv.msg)) throw new Error('the checkout message counts a failure the AI already read: ' + srv.msg);
  await until('the AI is at work on the server bug', (s) => s.ai.some((x) => x.working === 'server/checkout.ts'), 8000);

  // ---- browser, while the AI is busy ---------------------------------------
  await closeCards(d);
  const before = st.pageErrors.length;
  await vo6;
  d.beat('browser');
  const vo7 = sayOver(d, 'n7');
  for (let i = 0; i < 5; i++) { await d.click('#apply'); await d.sleep(90); }
  const thrown = st.pageErrors.slice(before).filter((e) => /reading 'off'/.test(e.message));
  if (thrown.length !== 5) throw new Error(`five clicks should throw five errors; the page threw ${thrown.length}`);
  const told = await cutWait(d, 'w2', vo7, until('the page error reached the AI', (s) => s.ai.find((x) => /^\[agnt\][\s\S]*reading 'off'/.test(x.msg || '')), 30000));
  console.log('  page:', JSON.stringify(told.msg));
  console.log('  thrown at:', JSON.stringify(thrown.map((e) => e.at)), 'told:', JSON.stringify((await state()).ai.map(({msg, ...x}) => (msg ? {...x, msg: msg.slice(0, 160)} : x))));
  if (!/reading 'off'\)[^\n]*\(×5\)/.test(told.msg)) throw new Error('the message does not count the five errors: ' + told.msg);
  const ai = (await state()).ai;
  const done = ai.find((x) => x.fixed === 'server/checkout.ts');
  if (!done || done.at < thrown[0].at) throw new Error('the AI was not busy when the page errors were thrown');
  if (!(told.rx > done.at)) throw new Error('the page error was delivered while the AI was busy');
  d.beat('browser-told');
  const vo8 = sayOver(d, 'n8');
  await d.badge('5 errors → 1 message', 'held until your AI was idle', {tone: 'good', mode: 'stamp', at: 'bottom', holdMs: 3200});
  await until('the page fix', (s) => s.ai.some((x) => x.fixed === 'src/main.ts'), 15000);
  await toldOnce('the five page errors', CAUSE.page);
  await vo8;

  await closeCards(d);

  // ---- audit ---------------------------------------------------------------
  await d.cf().waitForSelector('#items li', {timeout: 15000});
  d.beat('audit');
  const vo9 = sayOver(d, 'n9');
  const root = d.page;
  await root.evaluate(() => window.__devtool_indicator.togglePanel(true));
  await d.sleep(700);
  const n1 = (await msgs()).length;
  await d.click(root.getByRole('button', {name: 'Tools'}).first(), {frame: 'chrome'});
  await d.sleep(350);
  await d.click(root.locator('#__devtool-audit-btn'), {frame: 'chrome'});
  await d.sleep(450);
  await d.click(root.getByText('Full Page Audit', {exact: true}).first(), {frame: 'chrome'});
  // The chip names the audit; the grade is in the summary it carries.
  const att = await d.page.waitForFunction(() => {
    const a = (window.__devtool_indicator.state.attachments || []).find((x) => x.type === 'audit');
    return a ? (a.data && a.data.summary) || a.summary || null : null;
  }, undefined, {timeout: 25000, polling: 150});
  const summary = await att.jsonValue();
  const grade = (summary.match(/^\[([A-F][+-]?)\]|Grade: ([A-F][+-]?)/) || []).slice(1).find(Boolean);
  if (!grade) throw new Error('no grade in the audit summary: ' + summary);
  console.log('  audit:', summary);
  await vo9;
  d.beat('grade');
  const vo10 = sayOver(d, 'n10');
  await d.badge(`Grade ${grade}`, 'full page audit, read live', {mode: 'stamp', at: 'top', holdMs: 2600});
  await d.sleep(900);
  await d.click(root.locator('.__devtool-send'), {frame: 'chrome'});
  const got = await until('the audit reached the AI', (s) => s.ai.filter((x) => x.msg).slice(n1).find((x) => /audit/i.test(x.msg)), 45000);
  console.log('  audit msg:', JSON.stringify(got.msg).slice(0, 2400));
  if (!got.msg.includes(grade)) throw new Error(`the panel says grade ${grade}; the AI's message does not`);
  await vo10;
  await d.sleep(600);
  // The whole take: three layers broke, and each error was told exactly once.
  for (const [layer, re] of Object.entries(CAUSE)) await toldOnce(`the ${layer} error`, re);
  console.log('  messages in the take:', (await msgs()).length);

  await d.say('n11a', {breathMs: 0});
  d.mark('tagline');
  await d.sleep(700);
}
