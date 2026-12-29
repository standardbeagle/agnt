// The person between the browser and the AI. A click crashes the page; while
// the voice lists the copy-and-paste chores, the error has already reached the
// AI's session through agnt. The digest, its file and line and its delay are
// read from the session's own stream (`agnt incidents watch`).
import {HOUSE, LANE, ON_CALL_FIX, appReady, applyEdits, call, clearCards, digestLines, guarded, hideButton, laneLog, lineOf, mapHeading, nextDigest, prepare,
  reload, tagline, workDir} from '../../intro/kit.mjs';
import {demoDir, reset} from '../upstream.mjs';

const WORK = workDir(demoDir);
const PIN = '#pins .pin:has-text("Harrow North")';

export async function setup(d) {
  reset();
  await prepare(d);
  await hideButton(d);
  // agnt's own error card would give the turn away while the voice complains.
  await d.page.evaluate(() => {
    const st = document.createElement('style');
    st.textContent = '#__devtool-agentloop{visibility:hidden}';
    window.__devtoolGetMountRoot().appendChild(st);
  });
}

export default guarded(async (d) => {
  const {show, fresh} = laneLog(d, "Claude's session · via agnt");
  const v0 = d.say('m0', {wait: false});
  await d.push('.map-card', {scale: 1.14, ms: 3600}); // up to "you click on Harrow North"
  const from = d.session.digests.length;
  const before = await mapHeading(d);
  const t0 = Date.now();
  const arriving = nextDigest(d, from, t0);
  arriving.catch(() => {});
  await d.click(PIN, {ms: 0, after: 300});
  await v0;
  if (await mapHeading(d) !== before) throw new Error('the voice says nothing happens on the click');
  const dg = await arriving;
  if (dg.ms > 1000) throw new Error(`the voice says under a second; the error took ${dg.ms} ms`);
  await clearCards(d);

  d.beat('chores');
  const v1 = d.say('m1', {wait: false});
  await d.push('.map-card', {scale: 1.2, ms: 2100}); // the list opens with "You open dev tools"
  await d.unfocus({ms: 500, wait: false}); // the opening zoom would crop the page beside the lane
  await d.lane(LANE, {fit: 'scale'});
  await d.hud([], {title: 'your job, apparently', pos: 'lane', maxLines: 10});
  const chores = [];
  for (const [s, ms] of [['open dev tools', 1200], ['copy the red text', 1200], ['switch windows', 700], ['paste', 1300], ['explain what you clicked', 1500]]) {
    chores.push({t: 'warn', s: `${chores.length + 1}  ${s}`});
    await d.hud(chores, {title: 'your job, apparently', pos: 'lane', maxLines: 10});
    await d.sleep(ms);
  }
  await v1;

  d.beat('already');
  const v2 = d.say('m2', {wait: false});
  await fresh({t: 'note', s: `${(dg.ms / 1000).toFixed(1)} s after the click`}, ...digestLines(dg.text));
  d.sfx('chime');
  await v2;
  const v3 = d.say('m3', {wait: false});
  await d.badge('agnt', HOUSE, {mode: 'stamp', at: 'bottom', holdMs: 3800, sfx: false});
  const line = lineOf(WORK, 'app.js', ON_CALL_FIX[0][1]);
  if (dg.loc !== `app.js:${line}`) throw new Error(`the error should name app.js:${line}; it says ${dg.loc}`);
  await d.sleep(1500);
  await v3;
  const v3b = d.say('m3b', {wait: false});
  await d.push('.map-card', {scale: 1.12, ms: 5000}); // the page keeps moving while the voice explains
  await v3b;

  d.beat('fix');
  const v4 = d.say('m4', {wait: false});
  await d.unfocus({ms: 600, wait: false});
  await show({t: 'note', s: ''}, call(`Read ${dg.loc}`));
  await d.label(PIN, 'no open incident here', {tone: 'warn', only: true});
  await v4;
  await d.clearLabels();
  const v4b = d.say('m4b', {wait: false});
  applyEdits(WORK, ON_CALL_FIX);
  await show(call(`Edit ${dg.loc}`), {t: 'add', s: "?? 'no open incident'"});
  await reload(d, appReady);
  const n = d.session.digests.length;
  await d.frame('.map-card', {pad: 20, ms: 600});
  await d.click(PIN, {ms: 500, after: 250});
  const head = await mapHeading(d);
  if (!/Harrow North · on call: no open incident/.test(head)) throw new Error('the same click should answer now: ' + head);
  await d.label('.map-card h2', 'same click · it answers', {tone: 'good'});
  await d.sleep(1800); // long enough for a new error to have arrived
  if (d.session.digests.length !== n) throw new Error('a new error arrived after the fix: ' + JSON.stringify(d.session.digests.slice(n)));
  await show({t: 'ok', s: 'same click · no new error'});
  await v4b;

  const v5 = d.say('m5', {wait: false});
  await d.clearLabels();
  await d.unhud();
  await d.unfocus({ms: 500});
  await d.lane(0, {ms: 500});
  await d.push('#map', {scale: 1.12, ms: 2400});
  await v5;
  await tagline(d, 'm6a', '#map', 1.12, 1.22);
});
