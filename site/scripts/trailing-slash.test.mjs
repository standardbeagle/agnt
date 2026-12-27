// node --test scripts/trailing-slash.test.mjs   (npm run test:trailing-slash)
import assert from 'node:assert/strict';
import {existsSync, readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

const site = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const build = path.join(site, 'build');
const BASE = '/agnt';
const ORIGIN = 'https://dev.standardbeagle.com';

// GitHub Pages lookup: /x/ needs x/index.html; /x checks x then x.html.
function ghPagesFile(dir, route) {
  const rel = route.replace(/^\/+/, '');
  if (!rel || route.endsWith('/')) {
    const idx = path.join(dir, rel, 'index.html');
    return statSync(idx, {throwIfNoEntry: false})?.isFile() ? idx : null;
  }
  for (const file of [path.join(dir, rel), path.join(dir, `${rel}.html`)]) {
    if (statSync(file, {throwIfNoEntry: false})?.isFile()) return file;
  }
  return null;
}

function runHeadScript(html, {pathname, search = '', hash = ''}) {
  const m = /<script>([\s\S]*?)<\/script>/i.exec(html);
  assert.ok(m, 'expected an inline redirect script');
  let replaced = null;
  vm.runInNewContext(m[1], {
    location: {pathname, search, hash, replace: (u) => { replaced = u; }},
  });
  return replaced;
}

const DOC_ROUTES = [
  '/demos',
  '/demos/flow-history',
  '/guides/debug-browser-errors-ai',
];

for (const route of DOC_ROUTES) {
  test(`built site resolves both ${route} and ${route}/`, () => {
    assert.ok(existsSync(build), 'site/build missing; run npm run build first');
    const plainFile = ghPagesFile(build, route);
    const slashFile = ghPagesFile(build, `${route}/`);
    assert.ok(plainFile, `${route} did not resolve`);
    assert.ok(slashFile, `${route}/ did not resolve (404 on GitHub Pages)`);

    const plainHtml = readFileSync(plainFile, 'utf8');
    const slashHtml = readFileSync(slashFile, 'utf8');
    const wantUrl = `${ORIGIN}${BASE}${route}`;

    assert.match(plainHtml, new RegExp(`<link[^>]*rel="canonical"[^>]*href="${wantUrl}"`));
    assert.match(slashHtml, new RegExp(`<link[^>]*rel="canonical"[^>]*href="${wantUrl}"`));
    assert.match(slashHtml, new RegExp(`<meta[^>]*property="og:url"[^>]*content="${wantUrl}"`));
    assert.match(slashHtml, /<head(?:\s[^>]*)?>\s*<script>/i, 'redirect script must sit at top of <head>');
    assert.doesNotMatch(plainHtml, /<head(?:\s[^>]*)?>\s*<script>/i, 'no-slash page must not redirect');

    assert.equal(
      runHeadScript(slashHtml, {pathname: `${BASE}${route}/`, search: '?a=1', hash: '#top'}),
      `${BASE}${route}?a=1#top`,
    );
    assert.equal(
      runHeadScript(slashHtml, {pathname: `${BASE}${route}`, search: '?a=1', hash: '#top'}),
      null,
    );
  });
}

test('built static live page resolves /live/chaos-testing/ with a meta-refresh stub', () => {
  assert.ok(existsSync(build), 'site/build missing; run npm run build first');
  const plainFile = ghPagesFile(build, '/live/chaos-testing');
  const slashFile = ghPagesFile(build, '/live/chaos-testing/');
  assert.ok(plainFile, '/live/chaos-testing did not resolve');
  assert.ok(slashFile, '/live/chaos-testing/ did not resolve (404 on GitHub Pages)');

  const slashHtml = readFileSync(slashFile, 'utf8');
  assert.match(slashHtml, /<meta[^>]*http-equiv="refresh"[^>]*content="0;\s*url=\.\.\/chaos-testing"/i);
  assert.doesNotMatch(slashHtml, /href="live\.css"|src="live\.js"/);
  assert.equal(
    runHeadScript(slashHtml, {pathname: `${BASE}/live/chaos-testing/`, search: '?x=1', hash: '#h'}),
    `${BASE}/live/chaos-testing?x=1#h`,
  );
});

test('built site keeps sitemap canonical without trailing slashes and skips index/404', () => {
  assert.ok(existsSync(build), 'site/build missing; run npm run build first');
  const sitemap = readFileSync(path.join(build, 'sitemap.xml'), 'utf8');
  for (const route of DOC_ROUTES) {
    assert.ok(sitemap.includes(`<loc>${ORIGIN}${BASE}${route}</loc>`), `sitemap missing ${route}`);
    assert.ok(!sitemap.includes(`<loc>${ORIGIN}${BASE}${route}/</loc>`), `sitemap must not list ${route}/`);
  }
  assert.equal(existsSync(path.join(build, '404', 'index.html')), false);
  assert.equal(existsSync(path.join(build, 'index', 'index.html')), false);
  assert.match(readFileSync(path.join(build, 'live', 'index.html'), 'utf8'), /url=\.\.\/live-demos/);
});
