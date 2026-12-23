// The scripted AI's two CSS edits to the working copy, shared by the take and
// the probe. Each old text must match exactly once, so a drifted stylesheet
// fails the take instead of filming an edit that did not happen.
import fs from 'node:fs';
import path from 'node:path';
import {WORK} from './upstream.mjs';

// Fix 1, for the two findings release_qa recorded: the banner may not be
// wider than the screen, and the cookie panel becomes a slim one-line bar
// with its OK button pinned to the right. The one-line message is the
// regression: on a phone it runs off the side of the screen.
export const FIX1 = [
  ['.promo {\n  min-width: 560px;', '.promo {\n  max-width: 100%;'],
  ['  min-height: 200px;\n  padding: 20px;', '  padding: 10px 64px 10px 16px;'],
  ['.consent-msg { display: block; margin-bottom: 14px; font-size: 21px; }',
    '.consent-msg { display: inline-block; white-space: nowrap; line-height: 44px; font-size: 21px; }'],
  ['.consent-ok {\n  min-width: 96px;', '.consent-ok {\n  position: absolute;\n  right: 10px;\n  top: 10px;\n  min-width: 44px;'],
];

// Fix 2, for what the release gate found: let the message wrap.
export const FIX2 = [
  ['.consent-msg { display: inline-block; white-space: nowrap; line-height: 44px; font-size: 21px; }',
    '.consent-msg { display: block; line-height: 1.4; padding: 7px 0; font-size: 21px; }'],
];

export function applyEdits(edits) {
  const p = path.join(WORK, 'styles.css');
  let s = fs.readFileSync(p, 'utf8');
  for (const [from, to] of edits) {
    const n = s.split(from).length - 1;
    if (n !== 1) throw new Error(`edit matched ${n} times: ${from.slice(0, 60)}`);
    s = s.replace(from, () => to);
  }
  fs.writeFileSync(p, s);
}
