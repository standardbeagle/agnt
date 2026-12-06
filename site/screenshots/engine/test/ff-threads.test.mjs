// First: every temp file this file makes goes in a sandbox removed at exit.
import './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {ffThreads} from '../lib/util.mjs';

test('ffThreads caps encoder threads to the booked cores, before the output path', () => {
  assert.deepEqual(ffThreads(['-i', 'a.webm', 'out.webm'], '4'), ['-i', 'a.webm', '-threads', '4', 'out.webm']);
});
test('ffThreads leaves args alone outside a booked run or when threads are set', () => {
  // '' (no booking), not undefined: undefined selects the default, this run's
  // own FLEET_RUN_CORES, which is set when the suite itself runs under fleet-run.
  assert.deepEqual(ffThreads(['-i', 'a', 'o'], ''), ['-i', 'a', 'o']);
  assert.deepEqual(ffThreads(['-i', 'a', 'o'], '0'), ['-i', 'a', 'o']);
  assert.deepEqual(ffThreads(['-threads', '2', '-i', 'a', 'o'], '4'), ['-threads', '2', '-i', 'a', 'o']);
});
