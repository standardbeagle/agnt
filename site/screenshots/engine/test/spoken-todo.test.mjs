// "TODO" is spoken "to do": MiniMax reads the capitals as "toe do".
import test from 'node:test';
import assert from 'node:assert/strict';
import {speakWord, spokenText} from '../lib/narration.mjs';
import {restoreCueSpelling} from '../lib/assemble.mjs';

test('TODO is spoken as two words, in the plural too', () => {
  for (const [w, said] of [['TODO', 'to do'], ['TODOs,', "to do's,"], ['"Todo."', '"to do."'], ['todos', "to do's"], ['ID', 'I D']]) {
    assert.equal(speakWord(w), said, w);
  }
});

test('words and code that only contain it are left alone', () => {
  for (const w of ['mastodon', 'TODO:', 'todo.md', 'show-todos', 'todo()']) assert.equal(speakWord(w), w, w);
});

test('the captions keep the written form', () => {
  const line = "it counts 3 TODOs. <#0.2#> I'm done with the TODO check.";
  const spoken = spokenText(line, 'minimax');
  assert.equal(spoken, "it counts 3 to do's. <#0.2#> I'm done with the to do check.");
  const cues = [{start: 0, end: 2, text: "it counts 3 to do's."}, {start: 2, end: 4, text: "I'm done with the to do check."}];
  let warned = '';
  const out = restoreCueSpelling(cues, line, (m) => { warned = m; });
  assert.deepEqual(out.map((c) => c.text), ['it counts 3 TODOs.', "I'm done with the TODO check."]);
  assert.equal(warned, '');
});
