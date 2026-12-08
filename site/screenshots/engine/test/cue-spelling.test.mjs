// Captions are rewritten back to the script's spelling ("agnt", voiced as
// "agent"). MiniMax sometimes drops the space after a full stop; that must not
// leave the captions saying "agent".
import './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {restoreCueSpelling} from '../lib/assemble.mjs';

const script = 'agnt wraps your AI tools, and gives them a live view of your browser. This launch page has <#0.3#> a button.';

test('cues get the script spelling back', () => {
  const cues = [{start: 0, end: 2, text: 'agent wraps your AI tools, and gives them'}, {start: 2, end: 4, text: 'a live view of your browser. This launch page has a button.'}];
  const out = restoreCueSpelling(cues, script);
  assert.equal(out[0].text, 'agnt wraps your AI tools, and gives them');
  assert.equal(out[1].text, 'a live view of your browser. This launch page has a button.');
});

test('a full stop run into the next sentence still restores the spelling', () => {
  const cues = [{start: 0, end: 4, text: "agent wraps your AI tools, and gives them a live view of your browser.This launch page has a button."}];
  let warned = '';
  const out = restoreCueSpelling(cues, script, (m) => { warned = m; });
  assert.equal(warned, '');
  assert.equal(out[0].text, 'agnt wraps your AI tools, and gives them a live view of your browser. This launch page has a button.');
});

test('a real word-count mismatch keeps the voice text and reports it', () => {
  const cues = [{start: 0, end: 4, text: 'agent wraps tools'}];
  let warned = '';
  const out = restoreCueSpelling(cues, script, (m) => { warned = m; });
  assert.equal(out, cues);
  assert.match(warned, /3 spoken words vs 20 in the script/);
});

test('lowercase after a dot (a domain) is not split', () => {
  const out = restoreCueSpelling([{start: 0, end: 1, text: 'see github.com now'}], 'see github.com now');
  assert.equal(out[0].text, 'see github.com now');
});
