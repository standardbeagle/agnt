// The cut back from the cold open: the same page before anything was drawn or
// built, with a small label, so it reads as "earlier".
import {reload} from './ai.mjs';
import {seed} from '../seed.mjs';
import {closePanel} from './hand.mjs';

export async function setup(d) {
  seed();
  await reload(d);
  await closePanel(d);
  await d.sleep(400);
}

export default async function run(d) {
  if (await d.cf().evaluate(() => window.__devtool_board.isOpen())) throw new Error('the board is already open');
  await d.badge('Earlier', '', {mode: 'stamp', at: 'middle', holdMs: 2000, sfx: false});
  await d.sleep(1250); // the first line runs a little past the cold open
  const vo = d.say('n1b', {wait: false});
  await d.push('h1', {scale: 1.05, ms: 4200, pad: 60});
  await d.unfocus({ms: 900});
  await vo;
  d.mark('cut');
  await d.sleep(500);
}
