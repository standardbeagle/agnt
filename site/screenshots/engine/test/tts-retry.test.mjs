// A transient TTS failure partway through narration must not fail the render:
// MiniMax and edge-tts retry 5xx, 429 (honouring Retry-After), resets and
// timeouts with bounded backoff, and fail at once on auth, quota and request
// errors, naming the line. The MiniMax cases run the real worker against a
// local fake server that fails, then succeeds.
// First: every temp file this file makes goes in a sandbox removed at exit.
import {tempDir} from './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {TTS_ATTEMPTS, edgeTTSVerdict, minimaxVerdict, retryDelayMs} from '../lib/retry.mjs';
import {minimaxSettings, runMiniMaxTTS} from '../lib/tts-minimax.mjs';
import {runEdgeTTS} from '../lib/assemble.mjs';

const NARR = {provider: 'minimax', voice: 'English_captivating_female1', minimax: {model: 'speech-2.8-hd'}};
const OK = () => JSON.stringify({base_resp: {status_code: 0}, extra_info: {audio_length: 500},
  data: {audio: Buffer.from('ID3ok').toString('hex')}});

test('retryDelayMs: doubling backoff, capped; Retry-After seconds or date wins, also capped', () => {
  assert.deepEqual([2, 3, 4].map((n) => retryDelayMs(n, {baseMs: 2000})), [2000, 4000, 8000]);
  assert.equal(retryDelayMs(9, {baseMs: 2000}), 30000, 'capped');
  assert.equal(retryDelayMs(2, {baseMs: 2000, retryAfter: '5'}), 5000);
  assert.equal(retryDelayMs(2, {baseMs: 2000, retryAfter: '600'}), 30000, 'a huge Retry-After cannot park the render');
  const now = Date.parse('2026-12-06T12:00:00Z');
  assert.equal(retryDelayMs(2, {retryAfter: 'Sun, 06 Dec 2026 12:00:07 GMT', now}), 7000);
  assert.equal(retryDelayMs(3, {baseMs: 2000, retryAfter: 'soon'}), 4000, 'junk Retry-After falls back to backoff');
});

test('minimaxVerdict: transient is retried, auth/quota/request errors are not', () => {
  const v = (o) => minimaxVerdict({hasAudio: false, ...o}).verdict;
  assert.equal(minimaxVerdict({httpStatus: 200, code: 0, hasAudio: true}).verdict, 'ok');
  for (const o of [{httpStatus: 0}, {httpStatus: 500}, {httpStatus: 502}, {httpStatus: 503}, {httpStatus: 429}, {httpStatus: 408},
    {httpStatus: 200, code: 1000}, {httpStatus: 200, code: 1001}, {httpStatus: 200, code: 1002}, {httpStatus: 200, code: 1013}, {httpStatus: 200, code: 1039}]) {
    assert.equal(v(o), 'retry', JSON.stringify(o));
  }
  for (const o of [{httpStatus: 401}, {httpStatus: 403}, {httpStatus: 400}, {httpStatus: 404},
    {httpStatus: 200, code: 1004}, {httpStatus: 200, code: 1008}, {httpStatus: 200, code: 2013}, {httpStatus: 200, code: 1026},
    {httpStatus: 200, code: 0}]) {
    assert.equal(v(o), 'fatal', JSON.stringify(o));
  }
  assert.match(minimaxVerdict({httpStatus: 200, code: 1008}).reason, /insufficient balance/);
  assert.match(minimaxVerdict({httpStatus: 401}).reason, /MINIMAX_API_KEY/);
});

// The real worker, run asynchronously (spawnSync would starve the in-process
// fake server), with millisecond backoff.
const runWorker = async (t, handler) => {
  const dir = tempDir(t, 'mm-retry-');
  let hits = 0;
  const srv = http.createServer((req, res) => {
    let buf = ''; req.on('data', (c) => { buf += c; });
    req.on('end', () => { hits++; handler(hits, req, res); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const mp3 = path.join(dir, 'a.mp3'), srt = path.join(dir, 'a.srt');
  let pending, logged = '';
  const t0 = Date.now();
  let thrown = null;
  try {
    runMiniMaxTTS(minimaxSettings(NARR), 'The line that failed.', mp3, srt, {
      env: {...process.env, MINIMAX_API_KEY: 'k', MINIMAX_API_URL: `http://127.0.0.1:${srv.address().port}/t2a`,
        MINIMAX_RETRY_BASE_MS: '20', MINIMAX_REQUEST_TIMEOUT_MS: '2000'},
      spawn: (exe, args, opts) => {
        pending = new Promise((resolve) => {
          const c = spawn(exe, args, {env: opts.env}); let stderr = '';
          c.stderr.on('data', (d) => { stderr += d; }); c.on('close', (status) => resolve({status, stderr}));
          c.stdin.end(opts.input);
        });
        return {status: 0};
      },
      log: (m) => { logged += m; },
    });
  } catch (e) { thrown = e; }
  assert.equal(thrown, null);
  const r = await pending;
  return {...r, hits: () => hits, ms: Date.now() - t0, mp3, logged};
};

test('worker: a reset, a 502 page and a 429 with Retry-After are retried, then the line succeeds', async (t) => {
  const r = await runWorker(t, (n, req, res) => {
    if (n === 1) { req.socket.destroy(); return; }                                         // connection reset
    if (n === 2) { res.writeHead(502, {'Content-Type': 'text/html'}); res.end('<html>Bad Gateway</html>'); return; }
    if (n === 3) { res.writeHead(429, {'Retry-After': '1'}); res.end('{}'); return; }        // honour 1 s
    res.end(OK());
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.hits(), 4);
  assert.equal(TTS_ATTEMPTS, 4);
  assert.equal(fs.readFileSync(r.mp3, 'utf8'), 'ID3ok');
  assert.ok(r.ms >= 900, `Retry-After: 1 was honoured (${r.ms} ms)`);
  assert.match(r.stderr, /attempt 1: .*no response/);
  assert.match(r.stderr, /attempt 2: HTTP 502/);
  assert.match(r.stderr, /attempt 3: HTTP 429.*retrying in 1000 ms/);
});

test('worker: an auth failure is not retried and names the key', async (t) => {
  const r = await runWorker(t, (n, req, res) => {
    res.end(JSON.stringify({base_resp: {status_code: 1004, status_msg: 'login fail'}}));
  });
  assert.equal(r.status, 1);
  assert.equal(r.hits(), 1, 'one request only');
  assert.match(r.stderr, /not retried, authentication failed: check MINIMAX_API_KEY/);
  assert.match(r.stderr, /status 1004 \(login fail\)/);
});

test('worker: a server that keeps failing gives up after the bounded attempts', async (t) => {
  const r = await runWorker(t, (n, req, res) => { res.writeHead(503); res.end('{}'); });
  assert.equal(r.status, 1);
  assert.equal(r.hits(), TTS_ATTEMPTS);
  assert.match(r.stderr, /gave up after 4 attempts, server error \(HTTP 503\)/);
});

test('runMiniMaxTTS names the line when the worker fails', () => {
  assert.throws(() => runMiniMaxTTS(minimaxSettings(NARR), 'The line that failed.', 'a.mp3', 'a.srt',
    {env: {MINIMAX_API_KEY: 'k'}, spawn: () => ({status: 1, stderr: 'gave up after 4 attempts, server error (HTTP 503)'})}),
  (e) => /The line that failed\./.test(e.message) && /gave up after 4 attempts/.test(e.message));
});

test('edgeTTSVerdict: signals and bad arguments are fatal, service errors are transient', () => {
  assert.equal(edgeTTSVerdict({status: 0}), 'ok');
  assert.equal(edgeTTSVerdict({status: null, signal: 'SIGKILL'}), 'fatal');
  assert.equal(edgeTTSVerdict({status: 1, stderr: 'Invalid voice "xx"'}), 'fatal');
  assert.equal(edgeTTSVerdict({status: 2, stderr: 'usage: edge-tts [-h]'}), 'fatal');
  assert.equal(edgeTTSVerdict({status: 1, stderr: 'aiohttp.client_exceptions.WSServerHandshakeError: 503'}), 'retry');
  assert.equal(edgeTTSVerdict({status: 1, stderr: 'NoAudioReceived'}), 'retry');
});

test('runEdgeTTS: fails twice, then succeeds, with backoff between', () => {
  const results = [{status: 1, stderr: '503'}, {status: 1, stderr: 'reset'}, {status: 0}];
  const waits = [];
  let calls = 0;
  runEdgeTTS('v', '+0%', 'hello', 'a.mp3', 'a.srt', () => results[calls++], {sleep: (ms) => waits.push(ms), log: () => {}, baseMs: 100});
  assert.equal(calls, 3);
  assert.deepEqual(waits, [100, 200]);
});

test('runEdgeTTS: a bad voice is not retried', () => {
  let calls = 0;
  assert.throws(() => runEdgeTTS('xx', '+0%', 'hello', 'a.mp3', 'a.srt', () => { calls++; return {status: 1, stderr: 'Invalid voice'}; },
    {sleep: () => {}, log: () => {}}), /not retried/);
  assert.equal(calls, 1);
});
