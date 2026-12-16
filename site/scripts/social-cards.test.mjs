// node --test scripts/social-cards.test.mjs   (npm run test:social-cards)
//
// Every doc has a 1200x630 social card at the path the DocItem/Metadata
// wrapper points to, and, when a build exists, every built page's og:image
// names a file that is in the build.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {collectDocs, cardPath, fallbackCard} from './social-cards.mjs';

const site = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const docs = collectDocs();

function pngSize(file) {
  const b = readFileSync(file);
  assert.equal(b.toString('latin1', 1, 4), 'PNG', `${file} is not a PNG`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

test('the doc index finds every doc once', () => {
  assert.ok(docs.length > 100, `only ${docs.length} docs found`);
  assert.equal(new Set(docs.map((d) => d.id)).size, docs.length, 'duplicate doc ids');
  const chaos = docs.find((d) => d.id === 'features/chaos-engineering');
  assert.equal(chaos.poster, 'chaos-testing-poster.webp');
  assert.equal(chaos.video, 'video/chaos-testing.webm');
  assert.equal(docs.find((d) => d.id === 'intro').section, 'Introduction');
  for (const d of docs) assert.ok(d.title && d.description, `${d.id}: no title or description`);
});

test('every doc has a 1200x630 card where the Metadata wrapper looks', () => {
  const wrapper = readFileSync(path.join(site, 'src/theme/DocItem/Metadata/index.tsx'), 'utf8');
  assert.match(wrapper, /`\/img\/social\/\$\{metadata\.id\}\.png`/);
  const missing = [];
  for (const d of docs) {
    if (d.image) continue;
    const file = cardPath(d.id);
    if (!existsSync(file)) { missing.push(d.id); continue; }
    assert.deepEqual(pngSize(file), [1200, 630], d.id);
  }
  assert.deepEqual(missing, [], `run: node scripts/social-cards.mjs --only ${missing.join(',')}`);
  assert.deepEqual(pngSize(fallbackCard), [1200, 630], 'site-wide card');
});

test('no card is left over from a removed or renamed doc', () => {
  const want = new Set(docs.map((d) => cardPath(d.id)));
  const walk = (dir) => readdirSync(dir, {withFileTypes: true}).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  const extra = walk(path.dirname(cardPath('x'))).filter((f) => !want.has(f));
  assert.deepEqual(extra, []);
});

const build = path.join(site, 'build');
test('every built page has an og:image that resolves', {skip: !existsSync(build) && 'no build/ (run npm run build)'}, () => {
  const pages = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, {withFileTypes: true})) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.html')) pages.push(p);
    }
  };
  walk(build);
  const bad = [];
  const used = new Set();
  for (const page of pages) {
    const html = readFileSync(page, 'utf8');
    if (/http-equiv="refresh"/i.test(html)) continue; // client redirect stubs
    const og = [...html.matchAll(/<meta[^>]*property="og:image"[^>]*content="([^"]+)"/g)].map((m) => m[1]);
    const rel = path.relative(build, page);
    if (og.length !== 1) { bad.push(`${rel}: ${og.length} og:image tags`); continue; }
    const m = /^https:\/\/dev\.standardbeagle\.com\/agnt\/(.+)$/.exec(og[0]);
    if (!m) { bad.push(`${rel}: og:image ${og[0]} is not on dev.standardbeagle.com/agnt`); continue; }
    if (!existsSync(path.join(build, m[1]))) { bad.push(`${rel}: ${m[1]} is not in the build`); continue; }
    if (m[1].startsWith('img/social/')) {
      used.add(m[1]);
      const alts = [...html.matchAll(/<meta[^>]*property="og:image:alt"[^>]*content="([^"]+)"/g)].map((x) => x[1]);
      if (alts.length !== 1 || /superpowers/.test(alts[0])) bad.push(`${rel}: og:image:alt ${JSON.stringify(alts)}`);
    }
  }
  assert.deepEqual(bad, []);
  const unused = docs.filter((d) => !d.image && !used.has(`img/social/${d.id}.png`)).map((d) => d.id);
  assert.deepEqual(unused, [], 'docs whose built page does not use their card');
});
