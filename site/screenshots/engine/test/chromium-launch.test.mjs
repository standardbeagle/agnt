// Pins the two launch corrections that keep headless Chromium producing
// compositor frames on GPU-less hosts (see CHROMIUM_LAUNCH_OPTIONS in util.mjs).
// Without them a recorded take flatlines at ~24 frames regardless of length
// and Page.captureScreenshot never returns. The engine's own launch sites are
// checked by source so a stray `chromium.launch()` cannot regress it silently.
// First: every temp file this file makes goes in a sandbox removed at exit.
import './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {CHROMIUM_LAUNCH_OPTIONS, ENGINE_CHROMIUM_LAUNCH_OPTIONS, engineLaunch} from '../lib/util.mjs';

const screenshotsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const launchSites = ['engine/lib/browser.mjs', 'engine/lib/assemble.mjs',
  'narrate-assemble.mjs', 'record-live.mjs', 'capture.mjs'];

test('launch options drop swiftshader and disable the GPU', () => {
  assert.ok(CHROMIUM_LAUNCH_OPTIONS.ignoreDefaultArgs.includes('--enable-unsafe-swiftshader'));
  assert.ok(CHROMIUM_LAUNCH_OPTIONS.args.includes('--disable-gpu'));
  assert.ok(Object.isFrozen(CHROMIUM_LAUNCH_OPTIONS));
});

// The engine's own launches use the shared options plus Playwright's signal
// handlers off (the engine's teardown owns the signals, lib/procs.mjs), and
// are tracked so a signal or a dead engine takes the browser's group down.
test('engine launch options extend the shared ones and leave the signals to the engine', () => {
  for (const [k, v] of Object.entries(CHROMIUM_LAUNCH_OPTIONS)) assert.deepEqual(ENGINE_CHROMIUM_LAUNCH_OPTIONS[k], v, k);
  assert.equal(ENGINE_CHROMIUM_LAUNCH_OPTIONS.handleSIGINT, false);
  assert.equal(ENGINE_CHROMIUM_LAUNCH_OPTIONS.handleSIGTERM, false);
  assert.equal(ENGINE_CHROMIUM_LAUNCH_OPTIONS.handleSIGHUP, false);
  assert.ok(Object.isFrozen(ENGINE_CHROMIUM_LAUNCH_OPTIONS));
  for (const scale of [1, 2]) {
    const {args, timeout, ...rest} = engineLaunch(scale, 7);
    const {args: shared, ...sharedRest} = ENGINE_CHROMIUM_LAUNCH_OPTIONS;
    assert.deepEqual(rest, sharedRest, `scale ${scale}`);
    assert.deepEqual(args.slice(0, shared.length), [...shared], `scale ${scale}: every shared flag is kept`);
    assert.equal(timeout, 7);
  }
});

test('every chromium.launch in the screenshots tree passes the shared options', () => {
  for (const rel of launchSites) {
    const src = fs.readFileSync(path.join(screenshotsDir, rel), 'utf8');
    const launches = src.match(/chromium\.launch\([^)]*\)/g) || [];
    assert.ok(launches.length > 0, `${rel}: expected a chromium.launch call`);
    const engine = rel.startsWith('engine/');
    for (const call of launches) {
      // An engine launch goes through engineLaunch, which builds on the shared
      // options (checked above). The match stops at the helper's own bracket.
      const ok = engine
        ? /^chromium\.launch\(engineLaunch\([\w.]+, [\w.]+\)$/.test(call)
        : call === 'chromium.launch(CHROMIUM_LAUNCH_OPTIONS)';
      assert.ok(ok, `${rel}: ${call}`);
    }
    if (engine) {
      const tracked = src.match(/launchTracked\(\(\) => chromium\.launch\(/g) || [];
      assert.equal(tracked.length, launches.length, `${rel}: every launch goes through launchTracked`);
    }
  }
});
