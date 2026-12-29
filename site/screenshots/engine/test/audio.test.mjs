// The synthesized soundtrack: deterministic, loop-seamless, original. And the
// effect-event tidy-up the mix relies on.
// First: every temp file this file makes goes in a sandbox removed at exit.
import {tempDir} from './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {SFX, SFX_NAMES, audioSettings, bedSeconds, encodeWav, ensureAudioAssets, peakOf, renderBed, tidySfx} from '../lib/audio.mjs';

const SR = 8000; // low rate keeps the tests fast; the shapes are rate-independent

test('the bed is exactly 8 bars at 96 bpm and loops without a seam', () => {
  assert.equal(bedSeconds(), 20);
  const [L, R] = renderBed(SR);
  assert.equal(L.length, 20 * SR);
  assert.equal(R.length, L.length);
  // Seamless: the step across the loop point is no bigger than a typical
  // sample-to-sample step inside the bed.
  const seam = Math.abs(L[0] - L[L.length - 1]);
  let maxStep = 0;
  for (let i = 1; i < L.length; i++) maxStep = Math.max(maxStep, Math.abs(L[i] - L[i - 1]));
  assert.ok(seam <= maxStep, `seam ${seam} > max inner step ${maxStep}`);
  assert.ok(Math.abs(peakOf([L, R]) - 0.5) < 1e-6, 'bed is peak-normalized to -6 dBFS');
});

test('the bed is deterministic (byte-identical renders)', () => {
  const a = encodeWav(renderBed(SR), SR), b = encodeWav(renderBed(SR), SR);
  assert.ok(a.equals(b));
});

test('every effect renders short, stereo and quiet (felt more than heard)', () => {
  for (const name of SFX_NAMES) {
    const ch = SFX[name](SR);
    assert.equal(ch.length, 2, name);
    assert.ok(ch[0].length / SR <= 1.5, `${name} too long`);
    assert.ok(peakOf(ch) <= 0.3 + 1e-6, `${name} too loud: ${peakOf(ch)}`);
  }
});

test('scratch: a record dragged back and forth, silent where the hand turns it', () => {
  const [L, R] = SFX.scratch(SR);
  const rms = (from, to) => {
    let sum = 0;
    const a = Math.round(from * SR), b = Math.round(to * SR);
    for (let i = a; i < b; i++) sum += L[i] * L[i];
    return Math.sqrt(sum / (b - a));
  };
  assert.ok(L.length / SR <= 0.8, 'over before the next line starts');
  // Each stroke is heard; the record stands still at both turns and at the end.
  const strokes = [rms(0.04, 0.10), rms(0.20, 0.32), rms(0.44, 0.54)];
  const turns = [rms(0.138, 0.142), rms(0.378, 0.382), rms(0.69, 0.70)];
  for (const t of turns) assert.ok(t < Math.min(...strokes) / 4, `turn ${t} against strokes ${strokes}`);
  // It interrupts, so it is the one effect as loud as they get.
  assert.ok(Math.abs(peakOf([L, R]) - 0.3) < 1e-6);
  assert.deepEqual([...SFX.scratch(SR)[0]], [...L], 'deterministic');
});

test('encodeWav writes a valid 16-bit PCM header', () => {
  const buf = encodeWav([new Float32Array([0, 1, -1]), new Float32Array([0, 0.5, -0.5])], SR);
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf.toString('ascii', 8, 12), 'WAVE');
  assert.equal(buf.readUInt16LE(22), 2);       // channels
  assert.equal(buf.readUInt32LE(24), SR);
  assert.equal(buf.readUInt16LE(34), 16);
  assert.equal(buf.readUInt32LE(40), 3 * 2 * 2);
  assert.equal(buf.readInt16LE(44 + 4), 32767); // L[1] = 1
});

test('ensureAudioAssets writes the bed and every effect once, versioned', (t) => {
  const dir = tempDir(t, 'agnt-audio-');
  let writes = 0;
  const write = (f, b) => { writes++; fs.writeFileSync(f, b); };
  const a = ensureAudioAssets(dir, {sr: SR, write});
  assert.ok(fs.existsSync(a.bed));
  assert.deepEqual(Object.keys(a.sfx).sort(), [...SFX_NAMES].sort());
  assert.equal(writes, 1 + SFX_NAMES.length);
  ensureAudioAssets(dir, {sr: SR, write});
  assert.equal(writes, 1 + SFX_NAMES.length, 'second call reuses the files');
});

test('tidySfx sorts, collapses bursts of the same effect and drops out-of-range ones', () => {
  const out = tidySfx([
    {name: 'click', at: 2}, {name: 'click', at: 2.05}, {name: 'whoosh', at: 2.05},
    {name: 'chime', at: -1}, {name: 'thud', at: 9.99}, {name: 'click', at: 1},
  ], 10);
  assert.deepEqual(out, [{name: 'click', at: 1}, {name: 'click', at: 2}, {name: 'whoosh', at: 2.05}]);
  assert.throws(() => tidySfx([{name: 'airhorn', at: 1}], 10), /unknown sound effect/);
});

test('audioSettings: defaults on, audio:false is voice only, overrides honoured', () => {
  assert.deepEqual(audioSettings({}), {music: true, sfx: true, musicLufs: -30, duckDb: 10, sfxGainDb: 0});
  assert.deepEqual(audioSettings({audio: false}), {music: false, sfx: false});
  const o = audioSettings({audio: {music: false, musicLufs: -28, duckDb: 14}});
  assert.equal(o.music, false); assert.equal(o.sfx, true); assert.equal(o.musicLufs, -28); assert.equal(o.duckDb, 14);
});
