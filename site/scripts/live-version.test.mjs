import assert from 'node:assert/strict';
import {cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {versionLiveDemos} from './live-version.mjs';

const live = path.join(path.dirname(fileURLToPath(import.meta.url)), '../static/live');
function build(t, change = () => {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'live-version-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  cpSync(live, path.join(dir, 'live'), {recursive: true, filter: (f) => !f.endsWith('.bin')});
  change(path.join(dir, 'live'));
  return {dir, page: () => readFileSync(path.join(dir, 'live/mocks.html'), 'utf8')};
}

test('a demo page loads every module and its styles with the version', (t) => {
  const b = build(t);
  const {v, pages} = versionLiveDemos(b.dir);
  assert.equal(pages, readdirSync(live).filter((f) => f.endsWith('.html') && f !== 'index.html').length);
  const html = b.page();
  const {imports} = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)[1]);
  for (const f of ['engine.js', 'demos.js', 'demos/mocks.js', 'demos/panel.js']) assert.equal(imports['./' + f], './' + f + v);
  assert.ok(html.includes(`src="live.js${v}"`) && html.includes(`href="live.css${v}"`));
  assert.ok(html.indexOf('importmap') < html.indexOf('type="module"'));
});

test('the version changes with any script and not otherwise', (t) => {
  const v = (change) => versionLiveDemos(build(t, change).dir).v;
  assert.equal(v(), v());
  assert.notEqual(v(), v((d) => writeFileSync(path.join(d, 'demos/mocks.js'), 'changed')));
});

test('a page that loads its scripts another way stops the build', (t) => {
  const b = build(t, (d) => writeFileSync(path.join(d, 'mocks.html'), '<p>no script'));
  assert.throws(() => versionLiveDemos(b.dir), /mocks\.html/);
});
