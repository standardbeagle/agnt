import test from 'node:test';
import assert from 'node:assert/strict';
import {fitWords} from '../lib/util.mjs';

test('fitWords ends on a whole word', () => {
  assert.equal(fitWords('short', 20), 'short');
  assert.equal(fitWords('no error within 2s — possible swallowed error', 37), 'no error within 2s — possible…');
  assert.equal(fitWords('one two three', 7), 'one two…', 'a cut that falls on a space keeps the last word');
  assert.equal(fitWords('one · two', 5), 'one…', 'no separator dangles before the ellipsis');
  assert.equal(fitWords('abcdefghij', 4), 'abcd…', 'one long word has no space to end on');
});
