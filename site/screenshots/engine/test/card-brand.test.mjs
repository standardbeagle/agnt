// The title-card wordmark comes from spec.cardBrand so demos of other products
// do not carry agnt's; a spec without one keeps the agnt wordmark unchanged.
// First: every temp file this file makes goes in a sandbox removed at exit.
import './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cardMotionHTML, coldOpenHTML, wordmarkHTML} from '../lib/cards.mjs';
import {FONT_DIR, LOOK, fontsConf, useEngineFonts} from '../lib/look.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {validateDemoSpec} from '../lib/schema.mjs';

const view = {width: 1440, height: 900};

const card = {title: 't', sub: 's', kicker: 'k'};

test('card without cardBrand keeps the agnt wordmark', () => {
  assert.match(cardMotionHTML(card, view), /<span class="name">agnt<\/span><small>k<\/small>/);
  // The wordmark already says agnt: a kicker does not repeat it.
  assert.match(cardMotionHTML({...card, kicker: 'agnt · incident inbox'}, view), /<small>incident inbox<\/small>/);
  assert.doesNotMatch(cardMotionHTML({...card, kicker: 'agnt'}, view), /<small>/);
});

test('card with cardBrand renders that wordmark, HTML-escaped', () => {
  const html = cardMotionHTML({title: 't', sub: 's'}, view, {name: 'mcp-tui', sub: 'standard <beagle>'});
  assert.match(html, /<span class="name">mcp-tui<\/span><small>standard &lt;beagle&gt;<\/small>/);
  assert.doesNotMatch(html, />agnt</);
});

test('cardBrand must name the product', () => {
  const spec = {name: 'd', cardBrand: {sub: 'x'}, segments: [{id: 'c', type: 'card', title: 't', sub: 's'}]};
  const {ok, errors} = validateDemoSpec(spec);
  assert.equal(ok, false);
  assert.ok(errors.some((e) => e.startsWith('cardBrand')), errors.join('\n'));
});

// The moving card (default): the film's last picture settles into the frame.
const cta = {cmd: 'npx @standardbeagle/agnt', url: 'github.com/x'};

test('a card shows its whole command at once, escapes text and keeps out of the caption band', () => {
  const seg = {title: 'Errors <find> you', sub: 's', kicker: 'k', chip: 'F → A', cta};
  const html = cardMotionHTML(seg, {width: 1920, height: 1080, band: 100});
  assert.match(html, /Errors &lt;find&gt; you/);
  assert.match(html, /<b>\$<\/b>npx @standardbeagle\/agnt<\/div>/);
  assert.match(html, /class="chip"><svg.*?<\/svg>F → A</);
  assert.match(cardMotionHTML({...seg, chip: 'Design · F → A'}, view), /<span>Design<\/span><b>F → A<\/b>/, 'the cause left, the result right');
  assert.match(html, /\.stage \{[^}]*bottom:75px/);           // 100 px band at 1920 → 75 logical px
  assert.doesNotMatch(html, /class="pic"/);
  assert.match(cardMotionHTML(seg, {width: 1920, height: 1080}, undefined, {fromImg: 'data:x'}), /<div class="pic"><img src="data:x"/);
  // Beside a picture: the wordmark, the line, the command and the result only.
  const beside = cardMotionHTML(seg, {width: 1920, height: 1080}, undefined, {fromImg: 'data:x'});
  assert.doesNotMatch(beside, /<small>|class="url"/);
  assert.match(html, /<small>k<\/small>/); assert.match(html, /class="url"/);
});

test('the picture recedes into the frame unless the card is still or dissolve:false', () => {
  const seg = {...card, cta}, from = {fromImg: 'data:x'};
  assert.match(cardMotionHTML(seg, view, undefined, from), /animation:recede/);
  assert.doesNotMatch(cardMotionHTML({...seg, dissolve: false}, view, undefined, from), /animation:recede/);
  assert.doesNotMatch(cardMotionHTML({...seg, animate: false}, view, undefined, from), /animation:/);
  assert.doesNotMatch(cardMotionHTML(seg, view), /animation:recede/, 'no picture, nothing to recede');
});

test('supporting text waits for a card long enough to read it', () => {
  assert.doesNotMatch(cardMotionHTML({...card, dur: 3}, view), /class="sub"/);
  assert.match(cardMotionHTML({...card, dur: 5}, view), /class="sub">s</);
  assert.match(cardMotionHTML({...card, dur: 5, large: true}, view), /\.sub \{[^}]*font-size:32px/);
});

test('cold-open type and the band wordmark escape their text and keep the capture id', () => {
  for (const html of [coldOpenHTML('a <b>', 0), coldOpenHTML('a <b>'), wordmarkHTML('a <b>')]) {
    assert.match(html, /id="el"/);
    assert.match(html, /a &lt;b&gt;/);
  }
});

test('the engine brings its own faces, so every machine sets the same type', () => {
  const files = fs.readdirSync(FONT_DIR);
  for (const f of ['InstrumentSans-Caption.ttf']) assert.ok(files.includes(f), f);
  assert.ok(fontsConf().includes(`<dir>${FONT_DIR}</dir>`));
  assert.equal(useEngineFonts({FONTCONFIG_FILE: '/mine'}), '/mine', "a caller's own config wins");
  const env = {};
  const file = useEngineFonts(env);
  if (process.platform === 'linux') { assert.equal(env.FONTCONFIG_FILE, file); assert.ok(fs.existsSync(file)); }
  assert.match(LOOK.mark, /^#[0-9a-f]{6}$/);
});

test('a frame taller than wide puts the picture above the words', () => {
  const box = (html, sel) => Object.fromEntries([...html.match(new RegExp(`\\.${sel} \\{([^}]*)`))[1].matchAll(/(left|top|bottom|width|height):(\d+)px/g)].map(([, k, v]) => [k, Number(v)]));
  const seg = {...card, cta: {url: 'example.com/a-page'}}, tall = {width: 1080, height: 1350, band: 100};
  for (const s of [seg, {...seg, chip: 'F → A'}]) {
    const html = cardMotionHTML(s, tall, undefined, {fromImg: 'data:x'});
    const pic = box(html, 'frame'), copy = box(html, 'copy');
    assert.ok(copy.top > pic.top + pic.height, 'the words start under the picture');
    assert.ok(copy.width > 900, 'and have the whole width');
    assert.ok(1350 - 100 - copy.bottom - copy.top > 250, 'with room for the line');
  }
  const wide = cardMotionHTML(seg, {width: 1920, height: 1080, band: 100}, undefined, {fromImg: 'data:x'});
  assert.equal(box(wide, 'copy').top, 0);
  assert.ok(box(wide, 'copy').width < box(wide, 'frame').left);
});

test('an address alone in the bar is large and fits it', () => {
  const px = (cta) => Number(cardMotionHTML({...card, cta}, view).match(/\.url \{ font-size:(\d+)px/)[1]);
  assert.equal(px({url: 'github.com/x'}), 58);
  assert.ok(px({url: 'dev.standardbeagle.com/statewalk/every-order'}) < 58);
  assert.equal(px({cmd: 'npx x', url: 'github.com/x'}), 24);
});
