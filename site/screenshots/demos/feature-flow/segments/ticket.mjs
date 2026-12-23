// Act 1, the request: the ticket in the team's tracker, filed by the product
// lead. Plain page (raw segment), no agnt on it.
import {seed} from '../seed.mjs';

export async function setup(d) {
  seed();
  await d.page.reload({waitUntil: 'load'});
  await d.page.waitForSelector('.ask li', {timeout: 10000});
  await d.moveTo(1500, 760, {ms: 0});
  return {};
}

export default async function run(d) {
  d.beat('ticket');
  const drift = d.push('main.card', {scale: 1.04, ms: 5000, pad: 40});
  drift.catch(() => {});
  const vo1 = d.say('n1', {wait: false});
  await d.sleep(600);
  await d.label('#title', 'the request · LUM-42', {tone: 'info'});
  await d.sleep(1400);
  await d.label('.ask', 'three things to build', {tone: 'good', only: true, side: 'bottom'});
  await vo1;
  await drift;
  await d.clearLabels();
  const vo2 = d.say('n2', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'middle', holdMs: 3000, sfx: false});
  await vo2;
  d.mark('ticket-end');
}
