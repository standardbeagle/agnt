// Process lifetime for everything the engine starts: the upstream, the
// browsers, vhs, the agent session's watcher.
//
// Every child is started in its own process group (detached) and stopped as a
// group, so a child's own children (an upstream's dotnet hosts and Vite
// servers, Chromium's renderers) go with it. The teardown is leader-first:
// SIGTERM to the leader alone, so it can tear down in order (drop its
// databases, stop its servers); after `graceMs` whatever is left of the group
// gets SIGTERM, then SIGKILL.
//
// Exit paths, all covered:
//   - normal exit and a thrown take: the caller's finally awaits stop();
//   - SIGINT / SIGTERM / SIGHUP: one handler runs every registered cleanup
//     (browser.close(), proxy stops), stops every tracked group, then exits
//     128+signal. A second signal skips straight to SIGKILL;
//   - any other exit (an uncaught error, process.exit elsewhere): the 'exit'
//     handler sends SIGTERM to each tracked leader;
//   - the engine itself killed outright (SIGKILL, OOM): a small detached
//     reaper (reaper.mjs) holds a pipe from the engine; when the pipe closes
//     it stops every group still tracked, the same leader-first way.
import {execFileSync, spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// How long a leader gets to exit on SIGTERM before its group is killed.
export const DEFAULT_STOP_GRACE_MS = 10000;
// How long signal-time cleanups (browser.close, proxy stops) may take.
const CLEANUP_CEILING_MS = 8000;
const SIGNALS = {SIGHUP: 1, SIGINT: 2, SIGTERM: 15};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A timer that never holds the process open (a race's losing side).
const idle = (ms) => new Promise((r) => setTimeout(r, ms).unref());
const waitUntil = async (pred, ms, step = 50) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(step); }
  return pred();
};

// Does process `pid` / process group `pgid` still exist? (EPERM: it exists
// but belongs to someone else.)
export const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
export const groupAlive = (pgid) => { try { process.kill(-pgid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const signal = (target, sig) => { try { process.kill(target, sig); } catch { /* gone */ } };

// Stop process group `pgid` (its leader's pid): SIGTERM the leader, give it
// graceMs to exit, then SIGTERM the rest of the group, then SIGKILL it.
// `leaderGone` overrides the leader check (a parent must use its child's exit
// event: an unreaped leader still answers kill(pid, 0)). Resolves to whether
// the group is gone.
export async function stopGroup(pgid, {graceMs = DEFAULT_STOP_GRACE_MS, leaderGone} = {}) {
  if (process.platform === 'win32') { signal(pgid, 'SIGTERM'); return true; }
  const gone = leaderGone || (() => !pidAlive(pgid));
  if (!gone()) {
    signal(pgid, 'SIGTERM');
    await waitUntil(gone, graceMs);
  }
  if (groupAlive(pgid)) { signal(-pgid, 'SIGTERM'); await waitUntil(() => !groupAlive(pgid), 2000); }
  if (groupAlive(pgid)) { signal(-pgid, 'SIGKILL'); await waitUntil(() => !groupAlive(pgid), 2000); }
  return !groupAlive(pgid);
}

// --- registry -------------------------------------------------------------------

const groups = new Map();     // pgid → {tag, leaderGone, graceMs}
const cleanups = new Set();   // async () => void, run on a signal
let reaper = null;
let installed = false;
let stopping = false;

const tell = (line) => {
  if (!reaper || reaper.exitCode !== null || !reaper.stdin.writable) return;
  try { reaper.stdin.write(line + '\n'); } catch { /* reaper gone */ }
};

const startReaper = () => {
  if (reaper || process.platform === 'win32') return;
  try {
    reaper = spawn(process.execPath, [path.join(here, 'reaper.mjs')], {detached: true, stdio: ['pipe', 'ignore', 'ignore']});
    reaper.on('error', () => { reaper = null; });
    reaper.unref();
    reaper.stdin.on('error', () => { /* reaper gone */ });
    reaper.stdin.unref?.();
  } catch { reaper = null; }
};

// Track process group `pgid` until untrack(pgid).
export function track(pgid, {tag = 'child', leaderGone, graceMs = DEFAULT_STOP_GRACE_MS} = {}) {
  if (!pgid) return;
  installTeardown();
  startReaper();
  groups.set(pgid, {tag, leaderGone, graceMs});
  tell(`+${pgid} ${graceMs}`);
}
export function untrack(pgid) {
  if (!groups.delete(pgid)) return;
  tell(`-${pgid}`);
}
export const tracked = () => [...groups.keys()];
export const isStopping = () => stopping;

// Register an async cleanup to run on a signal; returns the unregister fn.
export function onSignalCleanup(fn) {
  installTeardown();
  cleanups.add(fn);
  return () => cleanups.delete(fn);
}

// Stop a tracked group and forget it.
export async function stopTracked(pgid) {
  const g = groups.get(pgid);
  const ok = await stopGroup(pgid, g || {});
  untrack(pgid);
  return ok;
}

// Install the signal and exit handlers (idempotent). Called by everything that
// starts a child; demo.mjs calls it up front.
export function installTeardown() {
  if (installed) return;
  installed = true;
  for (const [sig, n] of Object.entries(SIGNALS)) {
    process.on(sig, () => {
      const code = 128 + n;
      if (stopping) {
        for (const pgid of groups.keys()) signal(-pgid, 'SIGKILL');
        process.exit(code);
      }
      stopping = true;
      // From here the teardown owns the exit. Work it interrupts (a browser
      // call, a take's promise, the entry module's top-level await) may now
      // throw; that must not exit first with code 1 and cut the teardown.
      process.on('uncaughtException', (e) => process.stderr.write(`  (stopping) ${e?.message || e}\n`));
      process.on('unhandledRejection', (e) => process.stderr.write(`  (stopping) ${e?.message || e}\n`));
      process.stderr.write(`\n${sig}: stopping ${groups.size} process group(s) the engine started…\n`);
      (async () => {
        await Promise.race([Promise.allSettled([...cleanups].map((f) => Promise.resolve().then(f))), idle(CLEANUP_CEILING_MS)]);
        // Any other group this process leads a child of (e.g. Playwright's
        // video encoder) goes too.
        for (const p of childGroups()) if (!groups.has(p) && p !== reaper?.pid) track(p, {tag: 'child', graceMs: 2000});
        await Promise.allSettled([...groups.keys()].map((pgid) => stopTracked(pgid)));
        process.exit(code);
      })();
    });
  }
  process.on('exit', () => {
    // No time to wait here: TERM each leader; the reaper (which outlives us)
    // escalates for any group that does not go. Without a reaper, KILL.
    for (const pgid of groups.keys()) signal(reaper ? pgid : -pgid, reaper ? 'SIGTERM' : 'SIGKILL');
    for (const p of childGroups()) if (!groups.has(p) && p !== reaper?.pid) signal(p, 'SIGTERM');
  });
}

// --- starting children ------------------------------------------------------------

// Start a long-running child in its own process group with its output
// prefixed into ours, tracked until stopped. Returns {child, stop()}.
export function spawnGroup(cmd, args, {tag = path.basename(cmd), env, cwd, graceMs = DEFAULT_STOP_GRACE_MS, log = process.stdout} = {}) {
  const child = spawn(cmd, args, {
    detached: process.platform !== 'win32', cwd,
    stdio: ['ignore', 'pipe', 'pipe'], ...(env ? {env: {...process.env, ...env}} : {}),
  });
  const leaderGone = () => child.exitCode !== null || child.signalCode !== null;
  child.stdout.on('data', (d) => log.write(`  [${tag}] ${d}`));
  child.stderr.on('data', (d) => log.write(`  [${tag}!] ${d}`));
  child.on('error', (e) => log.write(`  [${tag}!] ${e.message}\n`));
  if (child.pid) track(child.pid, {tag, leaderGone, graceMs});
  return {child, stop: () => (child.pid ? stopTracked(child.pid) : Promise.resolve(true))};
}

// Run a command to completion in its own process group, tracked while it
// runs: a signal to the engine stops it at once (the event loop is free,
// unlike execFileSync/spawnSync, which hold every signal until the child
// ends). stdio is inherited; {capture: true} collects stderr instead and
// resolves to it; {output: true} collects stdout and resolves to that. Once the engine is stopping on a signal the promise never
// settles: the signal handler owns the exit and its code.
export function runGroup(cmd, args, {cwd, timeoutMs = 0, tag = path.basename(cmd), env, capture = false, output = false, graceMs = 3000} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      detached: process.platform !== 'win32', cwd, stdio: ['ignore', output ? 'pipe' : 'inherit', capture ? 'pipe' : 'inherit'],
      ...(env ? {env: {...process.env, ...env}} : {}),
    });
    let stderr = '', stdout = '';
    if (output) child.stdout.on('data', (d) => { stdout += d; });
    if (capture) child.stderr.on('data', (d) => { stderr += d; });
    const leaderGone = () => child.exitCode !== null || child.signalCode !== null;
    if (child.pid) track(child.pid, {tag, leaderGone, graceMs});
    let timedOut = false;
    const timer = timeoutMs ? setTimeout(() => { timedOut = true; stopTracked(child.pid); }, timeoutMs) : null;
    child.on('error', (e) => { clearTimeout(timer); untrack(child.pid); reject(e); });
    child.on('close', (code, sig) => {
      clearTimeout(timer);
      if (stopping) return;
      // The leader is done; anything it left behind in its group goes too.
      stopTracked(child.pid).finally(() => {
        if (stopping) return;
        // A capture run resolves on any exit, as spawnSync did (its caller parses
        // stderr); only a signal or a timeout rejects it.
        if (code === 0 || (capture && !sig && !timedOut)) resolve(capture ? stderr : output ? stdout : undefined);
        else reject(new Error(`${tag} ${timedOut ? `timed out after ${timeoutMs} ms` : sig ? `killed by ${sig}` : `exited ${code}`}`));
      });
    });
  });
}

// --- browsers --------------------------------------------------------------------

// `ps -A -o pid=,pgid=,ppid=` output → the process-group leaders whose parent
// is `ppid`. The same keywords work on Linux (procps) and macOS (BSD ps).
export const parsePsGroups = (text, ppid) => {
  const out = new Set();
  for (const line of String(text).split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/);
    if (!m) continue;
    const [pid, pgid, parent] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (parent === ppid && pgid === pid) out.add(pid);
  }
  return out;
};
const runPs = () => execFileSync('ps', ['-A', '-o', 'pid=,pgid=,ppid='], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']});

// Process-group leaders whose parent is `ppid`: from /proc where there is
// one (Linux), otherwise from ps (macOS and other BSDs). Empty if neither works.
export function childGroups(ppid = process.pid, {procDir = '/proc', ps = runPs} = {}) {
  let ents = null;
  try { ents = fs.readdirSync(procDir); } catch { /* no /proc */ }
  if (!ents) {
    try { return parsePsGroups(ps(), ppid); } catch { return new Set(); }
  }
  const out = new Set();
  for (const e of ents) {
    if (!/^\d+$/.test(e)) continue;
    let stat;
    try { stat = fs.readFileSync(`${procDir}/${e}/stat`, 'utf8'); } catch { continue; }
    // pid (comm) state ppid pgrp ...: comm may hold spaces and parens.
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const pid = Number(e), parent = Number(f[1]), pgrp = Number(f[2]);
    if (parent === ppid && pgrp === pid) out.add(pid);
  }
  return out;
}

// Launch a Playwright browser and track it: Playwright starts Chromium as its
// own process-group leader, which is found here (a new child group leader of
// this process) and tracked, so a signal or a dead engine takes the whole
// browser tree down. `launch` is the call that starts it, e.g.
// `() => chromium.launch(ENGINE_CHROMIUM_LAUNCH_OPTIONS)`.
export async function launchTracked(launch) {
  installTeardown();
  const before = childGroups();
  const browser = await launch();
  const fresh = [...childGroups()].filter((p) => !before.has(p) && !groups.has(p) && p !== reaper?.pid);
  for (const p of fresh) track(p, {tag: 'browser', graceMs: 3000});
  const close = () => Promise.race([browser.close().catch(() => {}), idle(5000)]);
  const unregister = onSignalCleanup(close);
  browser.on('disconnected', () => { unregister(); for (const p of fresh) untrack(p); });
  return browser;
}

// Track the process groups started since `before` (a childGroups() snapshot):
// e.g. Playwright's video encoder, which it starts as its own group when a
// recording page opens. Returns them.
export function trackNewGroups(before, tag = 'child') {
  const fresh = [...childGroups()].filter((p) => !before.has(p) && !groups.has(p) && p !== reaper?.pid);
  for (const p of fresh) track(p, {tag, graceMs: 3000});
  return fresh;
}

// Close a browser and its context without letting one failure skip the other.
// A context close that never settles (a hung page finalizing its video) is
// abandoned after a minute so the browser still closes.
export async function closeBrowser(browser, ctx) {
  try {
    if (ctx) await Promise.race([ctx.close(), idle(60000).then(() => { throw new Error('timed out after 60 s'); })]);
  } catch (e) { console.warn('  context close failed:', e.message); }
  try { await browser.close(); } catch (e) { console.warn('  browser close failed:', e.message); }
}
