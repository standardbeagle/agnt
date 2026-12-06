// Every temporary file the engine tests make goes under one sandbox per test
// process, and the sandbox is removed when the process exits: normally, on a failed
// assertion, or on SIGINT/SIGTERM/SIGHUP. Importing this module sets TMPDIR (and
// TMP/TEMP) to the sandbox. That covers os.tmpdir() in the tests, the engine code
// they call, and every child they start: Chromium's playwright_chromiumdev_profile-*
// and playwright-artifacts-*, which a killed browser never removes, and the
// harnesses procs.test.mjs kills on purpose. Before this, runs left agnt-audio-*,
// mm-*, ready-waits-*, agnt-procs-*, synth-test-* and Chromium profiles in /tmp
// (build3, 2026-12-06). Import it first, before the code under test.
//
// tempDir(t, prefix) is a directory inside the sandbox that is removed when test t
// ends, so a long suite does not keep every test's files until it exits.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OWNER = 'AGNT_ENGINE_TEST_TMP_PID';

function sandbox() {
  // Several test files imported into one process (index.mjs) share one sandbox.
  if (process.env[OWNER] === String(process.pid) && process.env.TMPDIR) return process.env.TMPDIR;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agnt-engine-test-'));
  process.env.TMPDIR = process.env.TMP = process.env.TEMP = root;
  process.env[OWNER] = String(process.pid);
  const clean = () => { try { fs.rmSync(root, {recursive: true, force: true}); } catch { /* best effort */ } };
  process.on('exit', clean);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(sig, () => { clean(); process.kill(process.pid, sig); });
  }
  return root;
}

export const tmpRoot = sandbox();

export function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, prefix));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
}
