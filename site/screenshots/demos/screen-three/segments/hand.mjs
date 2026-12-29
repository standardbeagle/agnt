// By hand. The visible pointer walks to screen 3 and presses the promo code
// box, which stays dead. Then the desk (desk.js) shows six copies of the app
// walked to the same screen again and again, faster and faster: as reported,
// with three fixes really applied, and with other answers. Every press lands
// on whatever is on top there, and the take throws if one of them reaches the
// box. A record scratch stops it all.
import {PATH} from '../tries.mjs';

const until = (d, t0, ms) => d.sleep(Math.max(0, t0 + ms - d.now()));
const need = (ok, what, got) => { if (!ok) throw new Error(`proof failed: ${what}; got ${JSON.stringify(got)}`); };
const report = (d, on) => d.page.evaluate((v) => { document.getElementById('report').hidden = !v; }, on);

export async function setup(d) {
  await d.page.waitForFunction(() => window.desk, undefined, {timeout: 15000});
  await d.page.evaluate(() => window.desk.ready);
  await d.moveTo(1240, 700, {ms: 0});
}

export default async function run(d) {
  const t1 = d.now(), vo1 = d.say('h1', {wait: false});
  await d.push('.picks', {scale: 1.03, ms: 3000, frame: 'content'});
  await until(d, t1, 3300); // "This morning a bug report came in"
  await report(d, true);
  d.sfx('pop');
  await vo1;
  await d.hold('read the report', 1100);
  await report(d, false);

  d.beat('walk');
  const t2 = d.now(), vo2 = d.say('h2', {wait: false});
  await d.unfocus({ms: 700});
  // When each click is spoken, as a share of the line.
  const words = [0.50, 0.57, 0.63, 0.69, 0.74, 0.79, 0.84, 0.93];
  for (const [i, [action, sel, text]] of PATH.entries()) {
    await d.cf().locator(sel).waitFor();
    await until(d, t2, d.sayDurs.h2 * 1000 * words[i] - 420);
    await d.click(sel, {ms: 300, after: 40});
    if (action === 'type') await d.page.keyboard.type(text, {delay: 35});
  }
  await vo2;
  await d.waitFor(() => document.body.dataset.step === '3');

  d.beat('dead');
  const t3 = d.now(), vo3 = d.say('h3', {wait: false});
  await until(d, t3, d.sayDurs.h3 * 600);
  await d.click('#promo', {ms: 700, after: 150});
  await d.click('#promo', {ms: 60, after: 150});
  const focused = await d.cf().evaluate(() => document.activeElement.id);
  need(focused !== 'promo', 'the promo code box is dead', focused);
  await d.label('#promo', 'clicked · nothing happens', {tone: 'bad'});
  await vo3;
  await d.clearLabels();

  d.beat('again');
  const vo4 = d.say('h4', {wait: false, breathMs: 0});
  await d.hideCursor();
  d.sfx('whoosh');
  // What the pointer did above counts: one trip, its clicks and two presses.
  await d.page.evaluate((clicks) => window.desk.grid({trips: 1, clicks, dead: 1}), PATH.length + 2);
  await d.sleep(800);
  await d.page.evaluate(() => window.desk.start());
  await vo4;
  d.sfx('scratch');
  const c = await d.page.evaluate(() => window.desk.scratch());
  console.log('  by hand:', JSON.stringify(c));
  need(c.alive === 0, 'no attempt revived the box', c);
  need(c.trips >= 20 && c.dead >= 18, 'at least twenty trips to screen 3', c);
  await d.sleep(950);
}
