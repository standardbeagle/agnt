// The engine leaves nothing running: every child (the upstream and the
// processes it starts, Chromium and its renderers, the reaper) is gone after
// every exit path: a normal exit, a thrown take, SIGINT, SIGTERM, and the
// engine killed outright. Each run tags its processes with a unique
// environment variable (every descendant inherits it, even one reparented to
// init), so "nothing left" is checked by scanning /proc for the tag.
//
// The upstream fixture exits on SIGTERM without stopping its own child: the
// old engine (SIGTERM to the upstream's pid only) orphaned that child.
// First: every temp file this file makes goes in a sandbox removed at exit.
import {tempDir} from './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {stopGroup, groupAlive} from '../lib/procs.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, 'fixtures', 'procs');
const linux = process.platform === 'linux';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Every process on the box: pid → {ppid, start, cmd}.
const procs = () => {
  const out = new Map();
  for (const e of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(e)) continue;
    try {
      const st = fs.readFileSync(`/proc/${e}/stat`, 'utf8');
      const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
      if (f[0] === 'Z') continue; // a zombie is already dead
      let cmd = '';
      try { cmd = fs.readFileSync(`/proc/${e}/cmdline`, 'utf8').split('\0').join(' ').slice(0, 90); } catch { /* gone */ }
      out.set(Number(e), {ppid: Number(f[1]), start: f[19], cmd});
    } catch { /* gone */ }
  }
  return out;
};
// pids whose environment carries KEY=tag (Chromium's own processes are not
// readable this way: they are non-dumpable).
const tagged = (key, tag) => {
  const out = [];
  for (const [pid, p] of procs()) {
    if (pid === process.pid) continue;
    let env;
    try { env = fs.readFileSync(`/proc/${pid}/environ`, 'utf8'); } catch { continue; }
    if (env.split('\0').includes(`${key}=${tag}`)) out.push(`${pid} ${p.cmd}`);
  }
  return out;
};
// Every descendant of `root` now, with its start time (so a reused pid is
// never mistaken for a survivor).
const descendants = (root) => {
  const all = procs();
  const out = new Map();
  const walk = (pid) => { for (const [c, p] of all) if (p.ppid === pid && !out.has(c)) { out.set(c, p); walk(c); } };
  walk(root);
  return out;
};
// Of `tree` (plus anything still carrying the tag), what is still running.
const survivors = (tree, key, tag) => {
  const all = procs();
  const left = [...tree].filter(([pid, p]) => all.get(pid)?.start === p.start).map(([pid, p]) => `${pid} ${p.cmd}`);
  for (const t of tagged(key, tag)) if (!left.some((l) => l.split(' ')[0] === t.split(' ')[0])) left.push(t);
  return left;
};
const waitGone = async (tree, key, tag, ms) => {
  const end = Date.now() + ms;
  let left = survivors(tree, key, tag);
  while (left.length && Date.now() < end) { await sleep(200); left = survivors(tree, key, tag); }
  return left;
};
const waitNone = (key, tag, ms) => waitGone(new Map(), key, tag, ms);
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

// The package alone is not enough: CI installs it with
// PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1, so the Chromium binary must exist too.
let havePlaywright = false;
try { const {chromium} = await import('playwright'); havePlaywright = fs.existsSync(chromium.executablePath()); } catch { /* skipped below */ }

test('the old teardown (SIGTERM to the upstream pid) orphans its child', {skip: !linux && 'Linux only'}, async () => {
  const tag = crypto.randomUUID();
  const up = spawn(process.execPath, [path.join(fixtures, 'upstream.mjs')], {stdio: ['ignore', 'pipe', 'ignore'], env: {...process.env, PORT: '0', AGNT_PROCS_TEST: tag}});
  await new Promise((r) => up.stdout.once('data', r));
  up.kill('SIGTERM');
  await new Promise((r) => up.once('exit', r));
  await sleep(300);
  const left = tagged('AGNT_PROCS_TEST', tag);
  assert.equal(left.length, 1, 'the upstream\'s child outlives a pid-only SIGTERM');
  process.kill(Number(left[0].split(' ')[0]), 'SIGKILL');
});

test('stopGroup takes a leader\'s orphaned child with it', {skip: !linux && 'process groups: Linux only'}, async () => {
  const tag = crypto.randomUUID();
  const up = spawn(process.execPath, [path.join(fixtures, 'upstream.mjs')], {detached: true, stdio: ['ignore', 'pipe', 'ignore'], env: {...process.env, PORT: '0', AGNT_PROCS_TEST: tag}});
  await new Promise((r) => up.stdout.once('data', r));
  assert.equal(tagged('AGNT_PROCS_TEST', tag).length, 2, 'leader + its child running');
  const ok = await stopGroup(up.pid, {graceMs: 2000, leaderGone: () => up.exitCode !== null || up.signalCode !== null});
  assert.ok(ok);
  assert.deepEqual(await waitNone('AGNT_PROCS_TEST', tag, 3000), []);
});

test('stopGroup escalates to SIGKILL when the leader ignores SIGTERM', {skip: !linux && 'process groups: Linux only'}, async () => {
  const tag = crypto.randomUUID();
  const up = spawn(process.execPath, [path.join(fixtures, 'upstream.mjs')], {detached: true, stdio: ['ignore', 'pipe', 'ignore'],
    env: {...process.env, PORT: '0', STUBBORN: '1', AGNT_PROCS_TEST: tag}});
  await new Promise((r) => up.stdout.once('data', r));
  const t0 = Date.now();
  await stopGroup(up.pid, {graceMs: 500, leaderGone: () => up.exitCode !== null || up.signalCode !== null});
  assert.ok(Date.now() - t0 >= 500, 'waited the grace first');
  assert.equal(groupAlive(up.pid), false);
  assert.deepEqual(await waitNone('AGNT_PROCS_TEST', tag, 3000), []);
});

// Exit paths through the real engine code (setupLiveStack + recordBrowser,
// as demo.mjs runs them), with a real Chromium.
const exitPath = (name, {mode, signal, code, stubborn = false}) =>
  test(`exit path: ${name} leaves no process behind`, {skip: (!linux && 'Linux only') || (!havePlaywright && 'playwright\'s Chromium is not installed'), timeout: 90000}, async (t) => {
    const tag = crypto.randomUUID();
    const work = tempDir(t, 'agnt-procs-');
    const port = await freePort();
    const h = spawn(process.execPath, [path.join(fixtures, 'harness.mjs'), mode, work, String(port)], {
      stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env, AGNT_PROCS_TEST: tag, ...(stubborn ? {STUBBORN: '1'} : {})},
    });
    t.after(() => { if (h.exitCode === null && h.signalCode === null) h.kill('SIGKILL'); });
    let log = '';
    h.stdout.on('data', (d) => { log += d; });
    h.stderr.on('data', (d) => { log += d; });
    const exited = new Promise((r) => h.on('exit', (c, s) => r({c, s})));
    const end = Date.now() + 45000;
    while (!fs.existsSync(path.join(work, 'ready')) && Date.now() < end && h.exitCode === null) await sleep(100);
    assert.ok(fs.existsSync(path.join(work, 'ready')), `take never started:\n${log}`);
    // The whole tree the engine started, listed while the take runs.
    const tree = descendants(h.pid);
    const cmds = [...tree.values()].map((p) => p.cmd);
    assert.ok(cmds.some((c) => /chrom/i.test(c)), `a browser is running:\n${cmds.join('\n')}`);
    assert.ok(cmds.some((c) => /^sleep 600/.test(c)), `the upstream's child is running:\n${cmds.join('\n')}`);
    if (signal) h.kill(signal);
    else fs.writeFileSync(path.join(work, 'go'), '');
    const {c, s} = await exited;
    if (code !== undefined) assert.equal(c, code, `exit code (signal ${s}):\n${log}`);
    if (signal === 'SIGKILL') assert.equal(s, 'SIGKILL');
    const left = await waitGone(tree, 'AGNT_PROCS_TEST', tag, 20000);
    if (left.length) h.kill('SIGKILL');
    assert.deepEqual(left, [], `left running after ${name}:\n${left.join('\n')}\n--- harness log ---\n${log}`);
    if (mode === 'normal') assert.ok(fs.existsSync(path.join(work, 'done')), log);
    fs.rmSync(work, {recursive: true, force: true});
  });

exitPath('normal exit', {mode: 'normal', code: 0});
exitPath('a thrown take', {mode: 'throw', code: 1});
exitPath('SIGINT', {mode: 'signal', signal: 'SIGINT', code: 130});
exitPath('SIGTERM', {mode: 'signal', signal: 'SIGTERM', code: 143});
exitPath('SIGTERM with an upstream that ignores SIGTERM', {mode: 'signal', signal: 'SIGTERM', code: 143, stubborn: true});
exitPath('SIGTERM while the take waits in a Playwright call', {mode: 'signal-sleep', signal: 'SIGTERM', code: 143});
exitPath('SIGKILL of the engine (the reaper stops the groups)', {mode: 'signal', signal: 'SIGKILL'});

// --- finding the browser's group without /proc (macOS) --------------------------

test('parsePsGroups: group leaders among a parent\'s children, BSD and procps layouts', async () => {
  const {parsePsGroups} = await import('../lib/procs.mjs');
  // macOS right-aligns the columns; procps pads the same way.
  const ps = ['    1     1     0', '  500   500     1', '  777   777   500', '  778   777   777',
    '  779   500   500', '  901   901   500', 'garbage line', ''].join('\n');
  assert.deepEqual([...parsePsGroups(ps, 500)].sort(), [777, 901], 'children of 500 that lead their own group');
  assert.deepEqual([...parsePsGroups(ps, 42)], []);
});

test('childGroups falls back to ps without /proc and finds the same groups', {skip: !linux && 'compares against /proc: Linux only'}, async () => {
  const {childGroups} = await import('../lib/procs.mjs');
  const kids = [0, 1].map(() => spawn('sleep', ['30'], {detached: true, stdio: 'ignore'}));
  const plain = spawn('sleep', ['30'], {stdio: 'ignore'}); // same group as us: not a leader
  try {
    const viaProc = childGroups(process.pid);
    const viaPs = childGroups(process.pid, {procDir: '/nonexistent-proc'});
    for (const k of kids) {
      assert.ok(viaProc.has(k.pid), 'proc path finds the detached child');
      assert.ok(viaPs.has(k.pid), 'ps path finds the detached child');
    }
    assert.ok(!viaPs.has(plain.pid), 'a child in our own group is not a group leader');
    assert.deepEqual([...viaPs].sort(), [...viaProc].sort());
    // Neither /proc nor ps: empty, not a throw.
    assert.deepEqual([...childGroups(process.pid, {procDir: '/nonexistent-proc', ps: () => { throw new Error('no ps'); }})], []);
  } finally {
    for (const k of [...kids, plain]) k.kill('SIGKILL');
  }
});

// --- a signal during an ffmpeg step ------------------------------------------------

const haveFfmpeg = linux && spawnSyncOk('ffmpeg', ['-version']);
function spawnSyncOk(cmd, args) { try { return spawnSync(cmd, args, {stdio: 'ignore'}).status === 0; } catch { return false; } }

const ffmpegRun = async (t, mode, sig) => {
  const work = tempDir(t, 'agnt-ff-');
  const h = spawn(process.execPath, [path.join(fixtures, 'ffmpeg-harness.mjs'), mode, work], {stdio: ['ignore', 'ignore', 'pipe']});
  let log = '';
  h.stderr.on('data', (d) => { log += d; });
  const exited = new Promise((r) => h.on('exit', (c, s) => r({c, s})));
  while (!fs.existsSync(path.join(work, 'ready'))) await sleep(20);
  await sleep(400); // ffmpeg is encoding (the run takes 4 s at -re)
  const tree = descendants(h.pid);
  assert.ok([...tree.values()].some((p) => /^ffmpeg/.test(p.cmd)), 'ffmpeg is running');
  const t0 = Date.now();
  h.kill(sig);
  const {c} = await exited;
  const took = Date.now() - t0;
  const left = await waitGone(tree, 'none', 'none', 5000);
  const done = fs.existsSync(path.join(work, 'done'));
  fs.rmSync(work, {recursive: true, force: true});
  return {c, took, left, done, log};
};

test('the old synchronous ff holds a signal until the encode ends (the cause)', {skip: !haveFfmpeg && 'ffmpeg: Linux with ffmpeg only', timeout: 30000}, async (t) => {
  const r = await ffmpegRun(t, 'sync', 'SIGTERM');
  assert.ok(r.took > 2500, `the signal waited for ffmpeg (${r.took} ms)`);
});

for (const [sig, code] of [['SIGTERM', 143], ['SIGINT', 130]]) {
  test(`${sig} during an assembly ffmpeg step stops it at once and exits ${code}`, {skip: !haveFfmpeg && 'ffmpeg: Linux with ffmpeg only', timeout: 30000}, async (t) => {
    const r = await ffmpegRun(t, 'async', sig);
    assert.equal(r.c, code, r.log);
    assert.ok(r.took < 1500, `exited in ${r.took} ms`);
    assert.equal(r.done, false, 'the step did not run to the end');
    assert.deepEqual(r.left, [], 'ffmpeg is gone');
  });
}
