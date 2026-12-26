// Act 1, the request: the ticket in the team's tracker, filed by the product
// lead. Plain page (raw segment), no agnt on it.
import fs from 'node:fs';
import {seed} from '../seed.mjs';

// A narration line that plays while the script acts. Its hold is caught, so a
// take that throws reports its own error instead of the hold's rejection.
// `await line.at('phrase')` holds until the voice gets to that phrase (by its
// place in the text), so a result lands with its words.
const LINES = Object.fromEntries(JSON.parse(fs.readFileSync(new URL('../demo.json', import.meta.url), 'utf8')).narration.segments.map((s) => [s.id, s.text]));
const pauses = (s) => [...s.matchAll(/<#([\d.]+)#>/g)].reduce((a, m) => a + Number(m[1]), 0);
const weight = (s) => { const t = s.replace(/<#[\d.]+#>/g, ''); return t.length + 5 * (t.match(/[.?!]/g) || []).length + 2 * (t.match(/,/g) || []).length; };
const sayOver = (d, id, o = {}) => {
  const t0 = Date.now();
  const p = d.say(id, {wait: false, ...o});
  p.catch(() => {});
  p.at = (phrase, leadMs = 150) => {
    const text = LINES[id], i = text.indexOf(phrase);
    if (i < 0) throw new Error(`${id} never says "${phrase}"`);
    const head = text.slice(0, i), sec = pauses(head) + (d.sayDurs[id] - pauses(text)) * weight(head) / weight(text);
    return d.sleep(Math.max(0, t0 + sec * 1000 - leadMs - Date.now()));
  };
  return p;
};
const HOOK = JSON.parse(fs.readFileSync(new URL('../demo.json', import.meta.url), 'utf8')).segments[0].dur;

export async function setup(d) {
  seed();
  await d.page.reload({waitUntil: 'load'});
  await d.page.waitForSelector('.ask li', {timeout: 10000});
  await d.moveTo(1500, 760, {ms: 0});
  return {};
}

export default async function run(d) {
  d.beat('ticket');
  // The hook's line runs on over the first moments of the ticket.
  await d.sleep(Math.max(300, (0.4 + d.sayDurs.n0 - HOOK) * 1000 + 350));
  const vo1 = sayOver(d, 'n1');
  const drift = d.push('main.card', {scale: 1.04, ms: 5000, pad: 40});
  drift.catch(() => {});
  await vo1.at("and she'd like three");
  await drift;
  await d.label('.ask', 'three things to build', {tone: 'info', only: true, side: 'bottom'});
  await vo1;
  await d.clearLabels();
  const vo1b = sayOver(d, 'n1b');
  await d.unfocus({ms: 1200});
  await vo1b;
  const vo2 = sayOver(d, 'n2');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'middle', holdMs: 3900, sfx: false});
  await vo2;
  d.mark('ticket-end');
}
