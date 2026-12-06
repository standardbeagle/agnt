// MiniMax narration voice: request body, subtitle → SRT, cache identity, the
// missing-key failure and the gating decision. No network: the worker spawn is
// injected, and the one end-to-end case runs the real worker against a local
// stub server.
// First: every temp file this file makes goes in a sandbox removed at exit.
import {tempDir} from './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {minimaxBody, minimaxSettings, runMiniMaxTTS, stripPauses, subtitlesToSRT} from '../lib/tts-minimax.mjs';
import {spokenText} from '../lib/narration.mjs';
import {narrationTTS} from '../lib/assemble.mjs';
import {ttsKey} from '../lib/util.mjs';
import {resolveNarrationMode, narrationVoiceAvailable} from '../demo.mjs';
import {validateDemoSpec} from '../lib/schema.mjs';

const NARR = {provider: 'minimax', voice: 'English_captivating_female1',
  minimax: {model: 'speech-2.8-hd', speed: 1.15, pitch: -1, timbre: -10}};

test('minimaxBody carries the voice, speed, pitch and timbre; no voice_modify when neutral', () => {
  const b = minimaxBody(minimaxSettings(NARR), 'Hello.');
  assert.equal(b.model, 'speech-2.8-hd');
  assert.equal(b.text, 'Hello.');
  assert.deepEqual(b.voice_setting, {voice_id: 'English_captivating_female1', speed: 1.15, vol: 1, pitch: -1});
  assert.deepEqual(b.voice_modify, {timbre: -10, intensity: 0});
  assert.equal(b.subtitle_enable, true);
  const plain = minimaxBody(minimaxSettings({provider: 'minimax', voice: 'v'}), 'x');
  assert.equal(plain.voice_modify, undefined);
  assert.equal(plain.model, 'speech-2.8-hd');
});

test('subtitlesToSRT writes one cue per sentence entry, in SRT time', () => {
  const srt = subtitlesToSRT([
    {text: 'It looks finished.', time_begin: 0, time_end: 1250.4},
    {text: 'Then you click Incidents.', time_begin: 1700, time_end: 3723265.3},
  ], 'ignored', 0);
  assert.equal(srt, '1\n00:00:00,000 --> 00:00:01,250\nIt looks finished.\n\n2\n00:00:01,700 --> 01:02:03,265\nThen you click Incidents.\n');
});

test('subtitlesToSRT falls back to one cue spanning the line when entries are missing or junk', () => {
  assert.equal(subtitlesToSRT(null, ' Whole line. ', 2500), '1\n00:00:00,000 --> 00:00:02,500\nWhole line.\n');
  assert.equal(subtitlesToSRT([{text: '', time_begin: 0, time_end: 1}, {foo: 1}], 'X', 1000), '1\n00:00:00,000 --> 00:00:01,000\nX\n');
});

test('narrationTTS: edge keys on voice+rate; minimax keys on every sound setting', () => {
  const edge = narrationTTS({voice: 'en-US-AndrewNeural', rate: '+6%'}, {edge: 'E'});
  assert.deepEqual(edge, {voice: 'en-US-AndrewNeural', rate: '+6%', run: 'E'});
  const a = narrationTTS(NARR), b = narrationTTS({...NARR, minimax: {...NARR.minimax, timbre: -20}});
  assert.notEqual(ttsKey(a.voice, a.rate, 't'), ttsKey(b.voice, b.rate, 't'));
  assert.notEqual(ttsKey(a.voice, a.rate, 't'), ttsKey(edge.voice, edge.rate, 't'));
  let got;
  narrationTTS(NARR, {minimax: (...args) => { got = args; }}).run('ignored', 'ignored', 'Say this.', 'o.mp3', 'o.srt');
  assert.equal(got[0].speed, 1.15);
  assert.deepEqual(got.slice(1), ['Say this.', 'o.mp3', 'o.srt']);
});

test('runMiniMaxTTS fails loud without MINIMAX_API_KEY and never spawns', () => {
  let spawned = false;
  assert.throws(() => runMiniMaxTTS(minimaxSettings(NARR), 'x', 'a.mp3', 'a.srt', {env: {}, spawn: () => { spawned = true; }}), /MINIMAX_API_KEY is not set/);
  assert.equal(spawned, false);
});

test('runMiniMaxTTS surfaces the worker\'s stderr and status, never the key', () => {
  const err = assert.throws.bind(null, () => runMiniMaxTTS(minimaxSettings(NARR), 'hello world', 'a.mp3', 'a.srt',
    {env: {MINIMAX_API_KEY: 'sekret'}, spawn: () => ({status: 1, stderr: 'HTTP 200, status 1008: insufficient balance'})}));
  err((e) => /exit 1/.test(e.message) && /insufficient balance/.test(e.message) && /hello world/.test(e.message) && !/sekret/.test(e.message));
});

test('worker end to end against a stub API: mp3 bytes and SRT from the subtitle file', async (t) => {
  const dir = tempDir(t, 'mm-');
  let auth, body;
  const srv = http.createServer((req, res) => {
    if (req.url === '/subs') { res.end(JSON.stringify([{text: 'Hi there.', time_begin: 0, time_end: 900}])); return; }
    let buf = ''; req.on('data', (c) => { buf += c; }); req.on('end', () => {
      auth = req.headers.authorization; body = JSON.parse(buf);
      res.end(JSON.stringify({base_resp: {status_code: 0}, extra_info: {audio_length: 900},
        data: {audio: Buffer.from('ID3fake').toString('hex'), subtitle_file: `http://127.0.0.1:${srv.address().port}/subs`}}));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const mp3 = path.join(dir, 'a.mp3'), srt = path.join(dir, 'a.srt');
  // spawnSync would block this process's event loop and starve the stub server,
  // so the injected spawn runs the same worker asynchronously.
  const {spawn} = await import('node:child_process');
  const run = (exe, args, opts) => new Promise((resolve) => {
    const c = spawn(exe, args, {env: opts.env}); let stderr = '';
    c.stderr.on('data', (d) => { stderr += d; }); c.on('close', (status) => resolve({status, stderr}));
    c.stdin.end(opts.input);
  });
  let pending;
  runMiniMaxTTS(minimaxSettings(NARR), 'Hi there.', mp3, srt, {
    env: {...process.env, MINIMAX_API_KEY: 'k1', MINIMAX_API_URL: `http://127.0.0.1:${srv.address().port}/t2a`},
    spawn: (exe, args, opts) => { pending = run(exe, args, opts); return {status: 0}; },
  });
  const r = await pending; srv.close();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(auth, 'Bearer k1');
  assert.equal(body.voice_setting.voice_id, 'English_captivating_female1');
  assert.equal(fs.readFileSync(mp3, 'utf8'), 'ID3fake');
  assert.equal(fs.readFileSync(srt, 'utf8'), '1\n00:00:00,000 --> 00:00:00,900\nHi there.\n');
});

test('gating: minimax needs MINIMAX_API_KEY, not edge-tts', () => {
  const spec = {narration: NARR};
  assert.equal(narrationVoiceAvailable(spec, {env: {}, hasEdge: () => true}), false);
  assert.equal(narrationVoiceAvailable(spec, {env: {MINIMAX_API_KEY: 'k'}, hasEdge: () => false}), true);
  assert.equal(narrationVoiceAvailable({narration: {voice: 'v'}}, {env: {MINIMAX_API_KEY: 'k'}, hasEdge: () => false}), false);
  const r = resolveNarrationMode(spec, false);
  assert.equal(r.mode, 'abort');
  assert.match(r.error, /MINIMAX_API_KEY/);
  assert.doesNotMatch(r.error, /pip install/);
});

test('schema: provider and minimax settings are validated', () => {
  const spec = (narration) => ({name: 's', segments: [{id: 'c', type: 'card', dur: 2, title: 't', sub: 's'}], narration});
  assert.deepEqual(validateDemoSpec(spec(NARR)).errors, []);
  const bad = validateDemoSpec(spec({voice: 'v', provider: 'eleven', minimax: {speed: 9, colour: 1}})).errors.join('\n');
  assert.match(bad, /narration.provider: must be edge or minimax/);
  assert.match(bad, /narration.minimax: set narration.provider/);
  assert.match(bad, /narration.minimax.colour: unknown setting/);
  assert.match(bad, /narration.minimax.speed: must be a number from 0.5 to 2/);
});

test('pauses: MiniMax hears <#sec#>, edge-tts and captions never see it', () => {
  const line = 'agnt. <#0.5#> Give your AI <#0.8#> eyes.';
  assert.equal(spokenText(line, 'minimax'), 'agent. <#0.5#> Give your AI <#0.8#> eyes.');
  assert.equal(spokenText(line, 'edge'), 'agent. Give your AI eyes.');
  assert.equal(spokenText(line), 'agent. Give your AI eyes.');
  assert.equal(stripPauses(line), 'agnt. Give your AI eyes.');
  assert.equal(subtitlesToSRT([{text: 'agent. <#0.5#> Give your AI <#0.8#> eyes.', time_begin: 0, time_end: 3000}], '', 0),
    '1\n00:00:00,000 --> 00:00:03,000\nagent. Give your AI eyes.\n');
});

test('vol defaults to 1 and a line can raise it', () => {
  assert.equal(minimaxBody(minimaxSettings(NARR), 'x').voice_setting.vol, 1);
  assert.equal(minimaxBody(minimaxSettings(NARR, {minimax: {vol: 1.4}}), 'x').voice_setting.vol, 1.4);
  assert.match(validateDemoSpec({name: 's', segments: [{id: 'c', type: 'card', dur: 2, title: 't', sub: 's'}],
    narration: {...NARR, segments: [{id: 'n', at: 'c', text: 'x', minimax: {vol: 20}}]}}).errors.join(), /minimax.vol: must be a number from 0.1 to 10/);
});

test('a line\'s own minimax settings override the demo\'s, and change its cache key', () => {
  const line = {id: 'n14', text: 'x', minimax: {speed: 0.95}};
  assert.equal(minimaxSettings(NARR, line).speed, 0.95);
  assert.equal(minimaxSettings(NARR, line).timbre, -10);
  const a = narrationTTS(NARR), b = narrationTTS(NARR, {}, line);
  assert.notEqual(ttsKey(a.voice, a.rate, 't'), ttsKey(b.voice, b.rate, 't'));
});

test('schema: pause markers and per-line minimax are validated', () => {
  const spec = (segs, provider = 'minimax') => ({name: 's', segments: [{id: 'c', type: 'card', dur: 2, title: 't', sub: 's'}],
    narration: {...NARR, provider, ...(provider === 'minimax' ? {} : {minimax: undefined}), segments: segs}});
  assert.deepEqual(validateDemoSpec(spec([{id: 'n', at: 'c', text: 'Give your AI <#0.8#> eyes.', minimax: {speed: 0.95}}])).errors, []);
  const bad = validateDemoSpec(spec([{id: 'n', at: 'c', text: 'a <#long#> b <#30#>', minimax: {speed: 5}}])).errors.join('\n');
  assert.match(bad, /pause <#long#> must be/);
  assert.match(bad, /pause <#30#> must be/);
  assert.match(bad, /segments\[0\].minimax.speed: must be a number/);
  const edge = validateDemoSpec({name: 's', segments: [{id: 'c', type: 'card', dur: 2, title: 't', sub: 's'}],
    narration: {voice: 'v', segments: [{id: 'n', at: 'c', text: 'x', minimax: {speed: 1}}]}}).errors.join('\n');
  assert.match(edge, /segments\[0\].minimax: set narration.provider/);
});
