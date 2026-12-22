// The title-card wordmark comes from spec.cardBrand so demos of other products
// do not carry agnt's; a spec without one keeps the agnt wordmark unchanged.
// First: every temp file this file makes goes in a sandbox removed at exit.
import './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cardHTML} from '../lib/assemble.mjs';
import {validateDemoSpec} from '../lib/schema.mjs';

const view = {width: 1440, height: 900};

test('card without cardBrand keeps the agnt wordmark', () => {
  const html = cardHTML('k', 't', 's', view);
  assert.match(html, /<div class="brand"><b>agnt<\/b><span>·<\/span>dev<\/div>/);
});

test('card with cardBrand renders that wordmark, HTML-escaped', () => {
  const html = cardHTML('k', 't', 's', view, {name: 'mcp-tui', sub: 'standard <beagle>'});
  assert.match(html, /<div class="brand"><b>mcp-tui<\/b><span>·<\/span>standard &lt;beagle&gt;<\/div>/);
  assert.doesNotMatch(html, /<b>agnt<\/b>/);
});

test('cardBrand must name the product', () => {
  const spec = {name: 'd', cardBrand: {sub: 'x'}, segments: [{id: 'c', type: 'card', title: 't', sub: 's'}]};
  const {ok, errors} = validateDemoSpec(spec);
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('cardBrand')), errors.join('\n'));
});

// The animated card (default): wordmark, typed command, chip, nothing in the band.
import {cardMotionHTML} from '../lib/assemble.mjs';

test('animated card types the command, escapes text and keeps out of the caption band', () => {
  const seg = {title: 'Errors <find> you', sub: 's', kicker: 'k', chip: 'F → A', footer: 'open source',
    cta: {cmd: 'npx @standardbeagle/agnt', url: 'github.com/x'}};
  const html = cardMotionHTML(seg, {width: 1920, height: 1080, band: 100});
  assert.match(html, /Errors &lt;find&gt; you/);
  assert.match(html, /"npx @standardbeagle\/agnt"/);       // typed by the script
  assert.match(html, /class="chip">F → A</);
  assert.match(html, /class="foot rise r4">open source</);
  assert.match(html, /\.stage \{[^}]*bottom:75px/);           // 100 px band at 1920 → 75 logical px
  assert.doesNotMatch(html, /class="from"/);
  assert.match(cardMotionHTML(seg, {width: 1920, height: 1080}, undefined, {fromImg: 'data:x'}), /<img class="from" src="data:x">/);
  assert.match(cardMotionHTML(seg, {width: 1920, height: 1080}, {name: 'mcp-tui'}), /<i><\/i>mcp-tui/);
});

test('cta.typed:false shows the whole command at once, with no caret and no copied flash', () => {
  const seg = {title: 't', sub: 's', cta: {cmd: 'npx -y @standardbeagle/agnt', typed: false}};
  const html = cardMotionHTML(seg, {width: 1280, height: 720, band: 72});
  assert.match(html, /<span id="t">npx -y @standardbeagle\/agnt<\/span>/);
  assert.doesNotMatch(html, /class="caret"/);
  assert.doesNotMatch(html, /id="cp"/);
  assert.match(html, /const cmd = "";/);                       // the typing script has nothing to type
  assert.match(cardMotionHTML({...seg, cta: {cmd: 'x'}}, {width: 1280, height: 720}), /<span id="t"><\/span><span class="caret">/);
});

test('large:true sets bigger type; other cards keep theirs', () => {
  const seg = {title: 't', sub: 's', cta: {cmd: 'npx x', url: 'u'}}, view = {width: 1280, height: 720};
  assert.match(cardMotionHTML({...seg, large: true}, view), /\.cmd \{ font-size:42px/);
  assert.doesNotMatch(cardMotionHTML(seg, view), /font-size:42px/);
});
