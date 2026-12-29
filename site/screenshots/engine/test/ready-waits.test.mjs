// Readiness waits come from the demo (setup.*Ms), not hardcoded: an upstream
// that does a cold build before it answers needs minutes, and when a wait runs
// out the error names the setting that raises it.
// First: every temp file this file makes goes in a sandbox removed at exit.
import {tempDir} from './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {READY_WAIT_DEFAULTS, readyWaits, waitForURL} from '../lib/util.mjs';
import {validateDemoSpec} from '../lib/schema.mjs';
import {gotoReady, setupLiveStack} from '../lib/browser.mjs';

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const {port} = s.address(); s.close(() => resolve(port)); });
});
const spec = (setup) => ({name: 'x', viewport: {width: 1280, height: 720}, segments: [{id: 'c', type: 'card', title: 't', sub: 's', dur: 1}], setup});

test('readyWaits keeps the defaults and takes each setup.*Ms the demo sets', () => {
  assert.deepEqual(readyWaits(undefined), {...READY_WAIT_DEFAULTS});
  assert.equal(READY_WAIT_DEFAULTS.upstreamReadyMs, 20000);
  const w = readyWaits({upstreamReadyMs: 180000, pageLoadMs: 90000, vhsTimeoutMs: 'soon'});
  assert.equal(w.upstreamReadyMs, 180000);
  assert.equal(w.pageLoadMs, 90000);
  assert.equal(w.vhsTimeoutMs, READY_WAIT_DEFAULTS.vhsTimeoutMs, 'a non-number keeps the default');
  assert.equal(w.frameReadyMs, READY_WAIT_DEFAULTS.frameReadyMs);
});

test('the schema accepts positive waits and rejects zero, negative and non-number ones', () => {
  assert.equal(validateDemoSpec(spec({upstreamReadyMs: 120000, injectReadyMs: 30000})).ok, true);
  for (const bad of [0, -5, '120000']) {
    const r = validateDemoSpec(spec({upstreamReadyMs: bad}));
    assert.ok(r.errors.includes('setup.upstreamReadyMs: must be a positive number of ms'), JSON.stringify(r.errors));
  }
  for (const k of Object.keys(READY_WAIT_DEFAULTS)) {
    assert.ok(validateDemoSpec(spec({[k]: 0})).errors.includes(`setup.${k}: must be a positive number of ms`), k);
  }
});

test('waitForURL goes on waiting while the stage answers 503', async () => {
  const answers = [503, 503, 404];
  const server = http.createServer((req, res) => { res.writeHead(answers.shift()); res.end(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    await waitForURL(`http://127.0.0.1:${server.address().port}/`, 5000);
    assert.deepEqual(answers, []);
  } finally { server.close(); }
});

test('waitForURL gives up at its timeout and names the setting', async () => {
  const port = await freePort();
  const t0 = Date.now();
  await assert.rejects(waitForURL(`http://127.0.0.1:${port}/`, 300, 'upstreamReadyMs'),
    /still not answering after 300 ms \(raise "setup\.upstreamReadyMs" in demo\.json\)/);
  assert.ok(Date.now() - t0 < 3000, 'it stops near its own timeout, not a hardcoded one');
});

// The upstream starts listening after ~900 ms: a wait shorter than that fails
// naming upstreamReadyMs; a longer one brings the stack up.
test('setupLiveStack honours setup.upstreamReadyMs', async (t) => {
  const dir = tempDir(t, 'ready-waits-');
  const up = path.join(dir, 'slow-upstream.mjs');
  fs.writeFileSync(up, `import http from 'node:http';
setTimeout(() => http.createServer((q, r) => r.end('ok')).listen(Number(process.env.PORT), '127.0.0.1'), 900);
`);
  const short = await freePort();
  await assert.rejects(
    setupLiveStack(dir, {upstream: up, waitFor: `http://127.0.0.1:${short}/`, upstreamReadyMs: 250, stopGraceMs: 500}, {}),
    /raise "setup\.upstreamReadyMs"/);
  const long = await freePort();
  const stack = await setupLiveStack(dir, {upstream: up, waitFor: `http://127.0.0.1:${long}/`, upstreamReadyMs: 10000, stopGraceMs: 500}, {});
  await stack.stop();
});

test('gotoReady passes setup.pageLoadMs to the load and names it when the load fails', async () => {
  let seen = null;
  const pg = {goto: async (url, opts) => { seen = opts; throw new Error('Timeout exceeded'); }};
  await assert.rejects(gotoReady(pg, 'http://127.0.0.1:1/', readyWaits({pageLoadMs: 1234})),
    /page load http:\/\/127\.0\.0\.1:1\/ failed after 1234 ms \(raise "setup\.pageLoadMs" in demo\.json\): Timeout exceeded/);
  assert.deepEqual(seen, {waitUntil: 'load', timeout: 1234});
});

// Every Chromium the engine starts (the takes' and the card renderer's) takes
// its launch timeout from setup.browserLaunchMs, so none is left at
// Playwright's hardcoded 30 s.
test('every engine chromium.launch takes its timeout from setup.browserLaunchMs', () => {
  for (const rel of ['../lib/browser.mjs', '../lib/assemble.mjs']) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    const launches = src.match(/chromium\.launch\([^)]*\)/g) || [];
    assert.ok(launches.length > 0, rel);
    for (const call of launches) assert.match(call, /^chromium\.launch\(engineLaunch\(\w+, waits\.browserLaunchMs\)$/, `${rel}: ${call}`);
    assert.match(src, /raiseHint\('browserLaunchMs'/, `${rel}: a failed launch names the setting`);
  }
});
