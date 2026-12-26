// "Spec in, narrated video out." The scripted AI has just built a team filter
// for Harbor's release notes and writes a demo for it: a real demo.json (from
// release-filter.demo.json) and a browser segment (release-filter-tour.mjs),
// written under out/release-filter/. agnt's demo engine then records that demo
// for real, during this take: its own proxy (demo-vb-inner) in front of the
// same upstream, its own browser, the house voice. The draft's closing card is
// too long, so the strict pacing lint stops the render; the take shows the
// engine's own report lines. The AI shortens the card, re-runs the assembly
// only (same takes, cached voice), the lint comes back clean, and the finished
// video plays on /player. Every engine line on screen is the engine's own
// output; nothing is replayed. The two waits (recording, assembling) are cut
// with keep ranges in demo.json at the rec-*/asm-* marks.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnGroup} from '../../../engine/lib/procs.mjs';
import {INNER} from '../upstream.mjs';
import {fitWords} from '../../../engine/lib/util.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOTS = path.resolve(here, '../../..');
const ENGINE = path.join(SCREENSHOTS, 'engine', 'demo.mjs');
const DRAFT = JSON.parse(fs.readFileSync(path.join(here, 'release-filter.demo.json'), 'utf8'));
const LANE = 780;

const log = [];
const show = async (d, ...lines) => { log.push(...lines); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 9}); };
const waitFor = async (pred, ms, step = 150) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = pred(); if (v) return v; await new Promise((r) => setTimeout(r, step)); }
  return pred();
};

// Run the engine on the inner demo; collect its stdout/stderr lines.
function runEngine(extra = []) {
  const run = {lines: [], code: null};
  const rel = path.relative(SCREENSHOTS, INNER);
  const {child} = spawnGroup('node', [ENGINE, rel, ...extra], {tag: 'inner', cwd: SCREENSHOTS});
  for (const s of [child.stdout, child.stderr]) {
    let buf = '';
    s.on('data', (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { run.lines.push(buf.slice(0, i).replace(/\s+$/, '')); buf = buf.slice(i + 1); }
    });
  }
  const exited = new Promise((res) => child.on('exit', (code) => { run.code = code; res(code); }));
  // A stuck inner run fails the take instead of holding the runner for hours.
  run.within = (ms) => Promise.race([exited, new Promise((_, rej) => setTimeout(() => {
    child.kill('SIGTERM');
    rej(new Error(`inner engine ${extra.join(' ') || 'record'} still running after ${ms} ms:\n` + run.lines.slice(-15).join('\n')));
  }, ms).unref())]);
  return run;
}
const has = (run, re) => run.lines.find((l) => re.test(l));
// Absolute paths off the engine's lines, so they fit the lane.
const plain = (l) => l.split(INNER + path.sep).join('').split(SCREENSHOTS + path.sep).join('').trim();

export async function setup(d) {
  fs.rmSync(path.join(path.dirname(INNER), 'release-filter'), {recursive: true, force: true});
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForSelector('#list li', {timeout: 15000});
  await d.moveTo(1500, 760, {ms: 0});
  return {};
}

export default async function run(d) {
  const cf = d.cf();

  // 0s: context first, on motion. The feature itself, used once.
  const vo0 = d.say('n0', {wait: false});
  const moving = d.push('main', {scale: 1.03, ms: 9500});
  await d.sleep(3600);
  await d.click('[data-team="platform"]');
  await vo0;
  await moving;

  // The spec, written for real. The line starts as the lane opens: no gap.
  const vo1 = d.say('n1', {wait: false});
  await d.unfocus({ms: 600, wait: false}); // the page whole beside the lane
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3800, sfx: false});
  await vo1;
  d.beat('spec');
  const vo1b = d.say('n1b', {wait: false});
  fs.mkdirSync(INNER, {recursive: true});
  fs.writeFileSync(path.join(INNER, 'demo.json'), JSON.stringify(DRAFT, null, 2) + '\n');
  fs.copyFileSync(path.join(here, 'release-filter-tour.mjs'), path.join(INNER, 'tour.mjs'));
  const card = DRAFT.segments.find((s) => s.type === 'card');
  const tour = DRAFT.segments.find((s) => s.type === 'browser');
  // Each part of the plan shows as the voice names it.
  await d.sleep(4500);
  await d.lane(LANE, {ms: 600}); // not before there is something in it
  await show(d, {t: 'call', s: 'Write release-filter/demo.json'});
  await d.sleep(1300);
  await show(d, {t: 'out', s: `${tour.id} · browser · drives this page`});
  await d.sleep(2300);
  await show(d, {t: 'out', s: `narration · ${DRAFT.narration.segments.length} lines · captions on marks`});
  await d.sleep(1700);
  await show(d, {t: 'out', s: `${card.id} · card · ${card.dur} s`},
    {t: 'out', s: `lint · strict: ${DRAFT.lint.strict}`});
  await vo1b;

  // Record: the engine's own output in the lane terminal.
  d.beat('record');
  const vo2 = d.say('n2', {wait: false});
  await show(d, {t: 'call', s: 'demo record · release-filter'});
  await d.term('demo engine · release-filter', {height: 460});
  await d.termLine('$ node engine/demo.mjs release-filter', {tone: 'prompt', keep: 6});
  const rec = runEngine();
  const shown = new Set();
  const pump = async (run, re) => {
    for (const l of run.lines) {
      if (shown.has(l) || !re.test(l)) continue;
      shown.add(l);
      await d.termLine(fitWords(plain(l), 90), {tone: /FAIL|failed/.test(l) ? 'bad' : /clean|assembled/.test(l) ? 'good' : 'mut', keep: 6,
        id: /FAIL/.test(l) ? 'vb-fail' : /lint: clean/.test(l) ? 'vb-clean' : undefined});
    }
  };
  const LIVE = /^narration:|^segment |cache miss tts/;
  // Whatever the engine has said by the end of the line goes on screen now;
  // the wait for the take itself is cut (rec-a … rec-b), so it never reads
  // as dead air however slow the runner is.
  await waitFor(() => has(rec, LIVE), 4000);
  await pump(rec, LIVE);
  await vo2;
  await pump(rec, LIVE);
  await d.sleep(300);
  d.mark('rec-a');   // keep cuts from here …
  await rec.within(240000);
  if (!has(rec, /^segment tour/)) throw new Error('inner record never reached its take:\n' + rec.lines.slice(-20).join('\n'));
  const fails = rec.lines.filter((l) => /^\s*FAIL /.test(l));
  console.log('  inner record exit', rec.code, '| findings:', fails.join(' / '));
  if (rec.code === 0 || !fails.length) throw new Error('expected the draft to fail the strict lint:\n' + rec.lines.slice(-30).join('\n'));
  if (!fails.some((l) => /outro-long/.test(l))) throw new Error('the draft failed on something other than the long card: ' + fails.join(' / '));
  d.mark('rec-b');   // … to here
  await d.sleep(300);

  // The lint stops it: the engine's own report lines.
  d.beat('lint');
  const vo3 = d.say('n3', {wait: false});
  await pump(rec, LIVE);
  await d.sleep(3600); // the finding lands as the voice names the card
  await pump(rec, /^\s*FAIL /);
  await d.termMark('vb-fail', 'strict lint · render stopped', {tone: 'bad'});
  const codes = [...new Set(fails.map((l) => l.trim().split(/\s+/)[1]))];
  await d.badge('pacing lint', `${codes.join(', ')} · no video written`, {tone: 'bad', mode: 'stamp', at: 'bottom', holdMs: 2600});
  await vo3;

  // Fix: the card the lint named, then assemble only.
  d.beat('fix');
  const vo4 = d.say('n4', {wait: false});
  const fixed = JSON.parse(fs.readFileSync(path.join(INNER, 'demo.json'), 'utf8'));
  const c = fixed.segments.find((s) => s.type === 'card');
  const was = c.dur;
  c.dur = 3;
  fs.writeFileSync(path.join(INNER, 'demo.json'), JSON.stringify(fixed, null, 2) + '\n');
  await d.unterm();
  await show(d, {t: 'call', s: 'Edit release-filter/demo.json'}, {t: 'err', s: `- "dur": ${was}`}, {t: 'ok', s: `+ "dur": ${c.dur}`});
  await d.sleep(2400);
  await show(d, {t: 'call', s: 'demo assemble · release-filter'});
  await d.term('demo engine · release-filter', {height: 460});
  await d.termLine('$ node engine/demo.mjs release-filter --assemble-only', {tone: 'prompt', keep: 6});
  const asm = runEngine(['--assemble-only']);
  await waitFor(() => has(asm, /^\s*seg /), 3000);
  await pump(asm, /^\s*seg /);
  await vo4;
  await pump(asm, /^\s*seg /);
  await d.sleep(300);
  d.mark('asm-a');
  await asm.within(180000);
  if (!has(asm, /^\s*seg tour/)) throw new Error('assemble never read the takes:\n' + asm.lines.slice(-20).join('\n'));
  console.log('  inner assemble exit', asm.code);
  if (asm.code !== 0 || !has(asm, /lint: clean/)) throw new Error('the fixed demo did not assemble clean:\n' + asm.lines.slice(-30).join('\n'));
  d.mark('asm-b');
  await d.sleep(300);
  d.beat('clean');
  const vo4b = d.say('n4b', {wait: false});
  await pump(asm, /^\s*seg /);
  await pump(asm, /lint: clean|^assembled/);
  await d.termMark('vb-clean', 'lint clean', {tone: 'good'});
  d.sfx('chime');
  await vo4b;
  await d.sleep(500);

  // The finished video, served back through the proxy.
  await d.unterm();
  await d.unhud();
  await d.lane(0, {ms: 500});
  await d.goto(new URL('player', d.env.PROXY_URL).href);
  const pf = d.cf();
  await pf.waitForFunction(() => { const v = document.getElementById('v'); return v && v.readyState >= 3; }, undefined, {timeout: 20000});
  await pf.evaluate(() => document.getElementById('v').play());
  await pf.waitForFunction(() => document.getElementById('v').currentTime > 0.2, undefined, {timeout: 10000});
  d.mark('play');
  d.beat('play');
  const vo5 = d.say('n5', {wait: false});
  const meta = await pf.evaluate(() => document.getElementById('meta').textContent);
  await d.badge('release-filter.webm', meta, {tone: 'good', mode: 'stamp', at: 'bottom', holdMs: 3200, sfx: false});
  await vo5;
  const vo5b = d.say('n5b', {wait: false});
  await vo5b;
  // The tagline lands on the last seconds of the finished video.
  await pf.waitForFunction(() => { const v = document.getElementById('v'); return v.ended || v.currentTime > v.duration - 2.4; }, undefined, {timeout: 60000});
  const vo6 = d.say('n6a', {wait: false, breathMs: 0}).then((r) => { d.mark('tagline'); return r; });
  await vo6;
  await d.sleep(700);
}
