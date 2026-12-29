// node --test scripts/ask-your-ai.test.mjs   (npm run test:ask-your-ai)
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {REVIEW, INSTALL} from '../src/components/AskYourAI/prompt.mjs';
import {READMES, fileOf, withBlock} from './ask-your-ai.mjs';

for (const [name, prompt] of Object.entries({REVIEW, INSTALL})) {
  test(`${name} survives double quotes in bash, zsh, PowerShell and cmd.exe`, () => {
    assert.doesNotMatch(prompt, /["'`$%!\\]/);
    assert.match(prompt, /^[\x20-\x7e]+$/);
  });

  test(`${name} links to a file in this repo`, () => {
    const [, file] = prompt.match(/\/agnt\/main\/(\S+)/);
    assert.ok(existsSync(fileOf(file)), file);
  });
}

for (const name of READMES) {
  test(`${name} shows the current prompt and commands`, () => {
    const text = readFileSync(fileOf(name), 'utf8');
    assert.equal(text, withBlock(text, name), 'run: node site/scripts/ask-your-ai.mjs');
  });
}
