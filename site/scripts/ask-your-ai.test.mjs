// node --test scripts/ask-your-ai.test.mjs   (npm run test:ask-your-ai)
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PROMPT} from '../src/components/AskYourAI/prompt.mjs';
import {READMES, fileOf, withBlock} from './ask-your-ai.mjs';

test('the prompt survives double quotes in bash, zsh, PowerShell and cmd.exe', () => {
  assert.doesNotMatch(PROMPT, /["'`$%!\\\n\r]/);
  assert.match(PROMPT, /^[\x20-\x7e]+$/);
});

for (const name of READMES) {
  test(`${name} shows the current prompt and commands`, () => {
    const text = readFileSync(fileOf(name), 'utf8');
    assert.equal(text, withBlock(text, name), 'run: node site/scripts/ask-your-ai.mjs');
  });
}
