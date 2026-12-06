// runEdgeTTS must surface edge-tts's own stderr, status and signal, not a bare throw.
// First: every temp file this file makes goes in a sandbox removed at exit.
import './tmp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {runEdgeTTS} from '../lib/assemble.mjs';

const run = (result) => () => runEdgeTTS('v', '+0%', 'hello world', 'a.mp3', 'a.srt', () => result, {sleep: () => {}, log: () => {}});

test('success → no throw', () => {
  assert.doesNotThrow(run({status: 0, stderr: ''}));
});

test('nonzero exit (every attempt) → error carries exit code, line, stderr and the attempts', () => {
  assert.throws(run({status: 1, stderr: '403 Invalid response status\n'}),
    (e) => /exit 1/.test(e.message) && /gave up after 4 attempts/.test(e.message) && /hello world/.test(e.message) && /403 Invalid response status/.test(e.message));
});

test('killed by signal → error names the signal', () => {
  assert.throws(run({status: null, signal: 'SIGKILL', stderr: ''}), /signal SIGKILL/);
});

test('spawn failure → error says edge-tts could not start', () => {
  assert.throws(run({error: new Error('ENOENT')}), /could not start: ENOENT/);
});
