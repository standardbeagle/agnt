// node --test scripts/trailing-slash.test.mjs   (npm run test:trailing-slash)
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {addTrailingSlashes} from './trailing-slash.mjs';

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

function withTempBuild(files, fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'trailing-slash-'));
  try {
    for (const [rel, body] of Object.entries(files)) {
      const p = path.join(dir, rel);
      mkdirSync(path.dirname(p), {recursive: true});
      writeFileSync(p, body);
    }
    fn(dir);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

test('addTrailingSlashes copies Docusaurus pages with a top-of-head redirect and stubs plain HTML', () => {
  const docPage = [
    '<!doctype html><html><head>',
    '<meta charset="UTF-8">',
    '<meta name="generator" content="Docusaurus v3.9.2">',
    '<link rel="canonical" href="https://dev.standardbeagle.com/agnt/demos">',
    '<meta property="og:image" content="https://dev.standardbeagle.com/agnt/img/social/demos/index.png">',
    '</head><body><h1>Demos</h1></body></html>',
  ].join('\n');
  const staticPage = [
    '<!doctype html><html><head>',
    '<link rel="canonical" href="https://dev.standardbeagle.com/agnt/live/demo">',
    '<link rel="stylesheet" href="live.css">',
    '<script type="module" src="live.js"></script>',
    '</head><body>demo</body></html>',
  ].join('\n');

  withTempBuild({
    'index.html': docPage,
    '404.html': docPage,
    'demos.html': docPage,
    'demos/flow-history.html': docPage,
    'live/index.html': '<meta http-equiv="refresh" content="0; url=../live-demos">',
    'live/demo.html': staticPage,
    'existing.html': docPage,
    'existing/index.html': 'keep me',
    'file-collision.html': docPage,
    'file-collision': 'plain file',
  }, (dir) => {
    assert.equal(addTrailingSlashes(dir), 3);

    const demosSlash = readFileSync(path.join(dir, 'demos/index.html'), 'utf8');
    assert.match(demosSlash, /<head>\s*<script>/);
    assert.match(demosSlash, /rel="canonical" href="https:\/\/dev\.standardbeagle\.com\/agnt\/demos"/);
    assert.match(demosSlash, /property="og:image"/);
    assert.match(demosSlash, /<h1>Demos<\/h1>/);
    assert.equal(
      runHeadScript(demosSlash, {pathname: '/agnt/demos/', search: '?q=1', hash: '#sec'}),
      '/agnt/demos?q=1#sec',
    );
    assert.equal(
      runHeadScript(demosSlash, {pathname: '/agnt/demos///', search: '?q=1', hash: '#sec'}),
      '/agnt/demos?q=1#sec',
    );
    assert.equal(runHeadScript(demosSlash, {pathname: '/agnt/demos'}), null);
    assert.equal(runHeadScript(demosSlash, {pathname: '/'}), null);
    assert.ok(existsSync(path.join(dir, 'demos/flow-history/index.html')));

    const liveSlash = readFileSync(path.join(dir, 'live/demo/index.html'), 'utf8');
    assert.match(liveSlash, /<meta http-equiv="refresh" content="0; url=\.\.\/demo">/);
    assert.match(liveSlash, /rel="canonical" href="https:\/\/dev\.standardbeagle\.com\/agnt\/live\/demo"/);
    assert.doesNotMatch(liveSlash, /live\.css|live\.js/);
    assert.equal(
      runHeadScript(liveSlash, {pathname: '/agnt/live/demo/', search: '?a=2', hash: '#b'}),
      '/agnt/live/demo?a=2#b',
    );

    assert.equal(existsSync(path.join(dir, 'index/index.html')), false);
    assert.equal(existsSync(path.join(dir, '404/index.html')), false);
    assert.equal(readFileSync(path.join(dir, 'live/index.html'), 'utf8'), '<meta http-equiv="refresh" content="0; url=../live-demos">');
    assert.equal(readFileSync(path.join(dir, 'existing/index.html'), 'utf8'), 'keep me');
    assert.equal(readFileSync(path.join(dir, 'file-collision'), 'utf8'), 'plain file');
    assert.equal(addTrailingSlashes(dir), 0, 'second run overwrites nothing');
  });
});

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
