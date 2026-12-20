// @vitest-environment node
// The shared source map reader in isolation: what the states crawl relies on
// to show a source line only after the map and the source agree.
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const SCRIPTS_DIR = join(import.meta.dirname, '..');

function load() {
  const window = {};
  vm.runInNewContext(readFileSync(join(SCRIPTS_DIR, 'source-map.js'), 'utf8'),
    { window, location: { origin: 'http://app.test' }, URL, Blob, TextDecoder, atob });
  return window.__devtool_source_map;
}

const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function vlq(n) {
  let v = n < 0 ? (-n << 1) | 1 : n << 1, out = '';
  do {
    let d = v & 31;
    v >>>= 5;
    if (v) d |= 32;
    out += digits[d];
  } while (v);
  return out;
}
// lines: one array per generated line of [column, source, line, column].
function mappings(lines) {
  let src = 0, row = 0, col = 0;
  return lines.map((segments) => {
    let x = 0;
    return segments.map(([c, s, l, oc]) => {
      const out = vlq(c - x) + vlq(s - src) + vlq(l - row) + vlq(oc - col);
      x = c; src = s; row = l; col = oc;
      return out;
    }).join(',');
  }).join(';');
}

// Check one served rule the way the crawl does: the generated position,
// then the rule's mapping, then each declaration's mapping.
function check(sm, css, map, served, file = 'src/card.scss') {
  const gen = sm.generated(css, { tree: sm.tree(css, false), ...served });
  if (gen.reason) return { rule: gen.reason };
  const hit = sm.lookup(map, gen.rule.at.line, gen.rule.at.column);
  const rule = hit ? sm.original(map.sourcesContent[hit.index], file, hit, gen.rule, '') : { reason: sm.reasons.unmapped };
  const decls = gen.decls.map((d) => {
    const h = d.reason ? null : sm.lookup(map, d.at.line, d.at.column);
    const r = h && sm.original(map.sourcesContent[h.index], file, h, gen.rule, d.property);
    return r && r.line ? r.line : null;
  });
  return { rule: rule.line || rule.reason, decls };
}

it('composes nested selectors from Sass, native nesting and selector lists', () => {
  const sm = load();
  const source = '.card {\n  &__title { color: red }\n  .icon, &:hover > .x { color: blue }\n  @media (min-width: 1px) { &.wide { color: green } }\n}\n.a, .b { & + .c { top: 0 } }';
  const t = sm.tree(source, true);
  const at = (prelude) => t.list.findIndex((b) => b.prelude === prelude);
  expect(sm.compose(t, at('&__title')).list).toEqual(['.card__title']);
  expect(sm.compose(t, at('.icon, &:hover > .x')).list).toEqual(['.card .icon', '.card:hover>.x']);
  expect(sm.compose(t, at('&.wide')).list).toEqual(['.card.wide']);
  expect(sm.compose(t, at('& + .c')).list).toEqual(['.a+.c', '.b+.c']);
  expect(sm.selectorKey('a:before')).toBe(sm.selectorKey('a::before'));
  expect(sm.selectorKey("[type='button']")).toBe(sm.selectorKey('[type=button]'));
});

it('refuses selectors Sass builds, naming the reason', () => {
  const sm = load();
  const t = sm.tree('.btn-#{$size} { color: red }\n@mixin m { .x { color: red } }', true);
  expect(sm.compose(t, 0).reason).toBe(sm.reasons.sass);
  expect(sm.compose(t, 2).reason).toBe(sm.reasons.mixin);
  const css = '.btn-lg{color:red}';
  const map = { version: 3, sources: ['src/b.scss'], sourcesContent: ['.btn-#{$size} { color: red }'], names: [],
    mappings: mappings([[[0, 0, 0, 0], [8, 0, 0, 16]]]) };
  expect(check(sm, css, map, { line: 0, column: 0, selector: '.btn-lg', decls: [] }, 'src/b.scss').rule).toBe(sm.reasons.sass);
});

it('gives a declaration its own line only where the source writes that property', () => {
  const sm = load();
  const source = '.card {\n  &__title {\n    color: red;\n    padding: 2px;\n  }\n}\n';
  const css = '.card__title{color:red;padding:2px}';
  const map = { version: 3, sources: ['src/card.scss'], sourcesContent: [source], names: [],
    mappings: mappings([[[0, 0, 1, 2], [13, 0, 2, 4], [23, 0, 3, 4]]]) };
  const served = { line: 0, column: 0, selector: '.card__title',
    decls: [{ line: 0, column: 13, property: 'color' }, { line: 0, column: 23, property: 'padding' }] };
  expect(check(sm, css, map, served)).toEqual({ rule: 2, decls: [3, 4] });
});

it('falls back to the rule when the map has no declaration mappings', () => {
  const sm = load();
  const source = '.card {\n  color: red;\n}\n';
  const css = '.card {\n  color: red;\n}\n';
  // lightningcss and esbuild map rules only: line 2 has no segment, and on a
  // single minified line the nearest earlier segment is the selector.
  const map = { version: 3, sources: ['src/card.css'], sourcesContent: [source], names: [], mappings: mappings([[[0, 0, 0, 0]]]) };
  expect(check(sm, css, map, { line: 0, column: 0, selector: '.card', decls: [{ line: 1, column: 2, property: 'color' }] }, 'src/card.css'))
    .toEqual({ rule: 1, decls: [null] });
  const flat = '.card{color:red}';
  const one = { ...map, mappings: mappings([[[0, 0, 0, 0]]]) };
  expect(check(sm, flat, one, { line: 0, column: 0, selector: '.card', decls: [{ line: 0, column: 6, property: 'color' }] }, 'src/card.css'))
    .toEqual({ rule: 1, decls: [null] });
});

it('gives two rules from one source line the same line', () => {
  const sm = load();
  const source = '.a, .b { color: red }\n';
  const css = '.a{color:red}.b{color:red}';
  const map = { version: 3, sources: ['src/x.css'], sourcesContent: [source], names: [],
    mappings: mappings([[[0, 0, 0, 0], [3, 0, 0, 9], [13, 0, 0, 4], [16, 0, 0, 9]]]) };
  expect(check(sm, css, map, { line: 0, column: 0, selector: '.a', decls: [{ line: 0, column: 3, property: 'color' }] }, 'src/x.css'))
    .toEqual({ rule: 1, decls: [1] });
  expect(check(sm, css, map, { line: 0, column: 13, selector: '.b', decls: [{ line: 0, column: 16, property: 'color' }] }, 'src/x.css'))
    .toEqual({ rule: 1, decls: [1] });
});

it('refuses a map that points at another rule or a changed stylesheet', () => {
  const sm = load();
  const source = '.other { color: red }\n.card { color: red }\n';
  const css = '.card{color:red}';
  const map = { version: 3, sources: ['src/card.css'], sourcesContent: [source], names: [],
    mappings: mappings([[[0, 0, 0, 0], [6, 0, 0, 9]]]) };
  const served = { line: 0, column: 0, selector: '.card', decls: [{ line: 0, column: 6, property: 'color' }] };
  expect(check(sm, css, map, served, 'src/card.css')).toEqual({ rule: sm.reasons.mismatch, decls: [null] });
  expect(check(sm, '.cart{color:red}', map, served, 'src/card.css').rule).toBe(sm.reasons.changed);
  // One generated position mapped twice is an invalid map, never a guess.
  const twice = { ...map, sources: ['a.css', 'b.css'], mappings: 'AAAA,AACA' };
  expect(() => sm.lookup(twice, 0, 0)).toThrow('invalid source map');
});

it('finds a CSSOM-only rule by unique selector text on its served line', () => {
  const sm = load();
  const css = '.a{}\n.card .title {color:red}\n';
  expect(sm.unique(css, '.card .title', 2)).toEqual({ line: 1, column: 0 });
  expect(sm.unique(css, '.card .title', 3)).toBeNull();
  expect(sm.unique(css + '.card .title{}', '.card .title', 2)).toBeNull();
});

it('reads the map and the tool from comments, never from content', () => {
  const sm = load();
  expect(sm.comments('/*! tailwindcss v4.1.0 */.a{}/*# sourceMappingURL=a.map *//*# sourceMappingURL=b.map */'))
    .toEqual({ url: 'b.map', marker: true, tool: 'tailwind' });
  expect(sm.comments('.a{content:"/*# sourceMappingURL=x.map */"}').url).toBe('');
});
