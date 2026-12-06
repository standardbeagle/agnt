// The sandbox tmp.mjs sets up is gone after the process ends, however it ends.
import {tempDir} from './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const helper = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tmp.mjs');

// A child that imports tmp.mjs, makes a file the way a test or Chromium would, prints the
// sandbox and then ends as `how` says.
function child(t, how) {
  const parent = tempDir(t, 'tmp-test-');
  const code = `import {tmpRoot} from ${JSON.stringify(helper)};
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
fs.mkdirSync(path.join(os.tmpdir(), 'playwright_chromiumdev_profile-x'));
fs.writeFileSync(path.join(os.tmpdir(), 'playwright_chromiumdev_profile-x', 'f'), 'x');
console.log(tmpRoot);
${how === 'fail' ? "throw new Error('a failed test');" : how === 'signal' ? 'setInterval(() => {}, 1000);' : ''}`;
  const c = spawn(process.execPath, ['--input-type=module', '-e', code], {
    env: {...process.env, TMPDIR: parent, TMP: parent, TEMP: parent, AGNT_ENGINE_TEST_TMP_PID: ''},
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return new Promise((resolve) => {
    let out = '';
    c.stdout.on('data', (d) => {
      out += d;
      if (how === 'signal' && out.includes('\n')) c.kill('SIGTERM');
    });
    c.on('exit', (code, signal) => resolve({root: out.trim(), parent, code, signal}));
  });
}

for (const how of ['exit', 'fail', 'signal']) {
  test(`the sandbox is removed when the process ends (${how})`, async (t) => {
    const r = await child(t, how);
    assert.ok(r.root.startsWith(path.join(r.parent, 'agnt-engine-test-')), `sandbox under the inherited TMPDIR: ${r.root}`);
    if (how === 'signal') assert.equal(r.signal, 'SIGTERM');
    assert.equal(fs.existsSync(r.root), false, `${r.root} was left behind`);
    assert.deepEqual(fs.readdirSync(r.parent), [], 'nothing left in the inherited TMPDIR');
  });
}

test('tempDir is inside the sandbox and gone when its test ends', async (t) => {
  let dir;
  await t.test('inner', (t2) => { dir = tempDir(t2, 'inner-'); fs.writeFileSync(path.join(dir, 'f'), 'x'); });
  assert.equal(path.dirname(dir), process.env.TMPDIR);
  assert.equal(fs.existsSync(dir), false);
});
