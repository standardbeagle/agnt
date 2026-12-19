// @vitest-environment node
import {readFileSync} from 'node:fs';
import {afterEach, expect, it, vi} from 'vitest';
import {loadModules} from './load-bundle.js';

const fixture = name => readFileSync(new URL('../../../../testdata/stacks/wordpress/' + name, import.meta.url), 'utf8');
const expected = JSON.parse(fixture('expected.json'));
let rt;
afterEach(() => rt?.close());

function boot(html, theme = 'agnt-fixture-classic') {
  const want = expected[theme];
  const hint = {setting:'agnt wordpress plugin', file:'mu-plugins'};
  let receive;
  const send = vi.fn((type, {action, params, request_id}) => {
    let result;
    if (action === 'context') result = {stack:'wordpress', hint};
    if (action === 'theme') result = want.theme;
    if (action === 'hierarchy') result = want.pages.single.enclosing;
    if (action === 'text_match') result = want.files.generic;
    if (action === 'annotation') result = params.paths.map(p => {
      const path = p.replace(/^theme:/, want.theme.path + '/')
        .replace(/^parent-theme:/, 'wp-content/themes/agnt-fixture-classic/');
      return p.includes('..') ? {status:'outside_project'} : {path, status:'ok'};
    });
    receive({type:'provenance_response', request_id, result});
  });
  rt = loadModules(['markup-walk', 'provenance'], {
    html, url:'http://wp.test/',
    before(win) {
      win.__devtool_core = {onMessage:fn => {receive = fn;}, send};
      win.fetch = async () => new Response(null, {status:404});
    }
  });
  expect(rt.errors).toEqual({});
  const win = rt.window, doc = win.document;
  const api = win.__devtool_provenance;
  return {doc, win, api, send,
    walk:(selector = 'p') => win.__devtool_markupWalk(doc.getElementsByTagName(selector)[0]),
    pick:(selector = 'p') => api.forElement(doc.querySelector(selector))};
}

it('includes the pre-doctype Rails layout and pops nested balanced spans', () => {
  const {walk} = boot('<!-- BEGIN app/views/layout.html.erb --><!doctype html><body>' +
    '<!-- BEGIN app/views/card.html.erb --><p></p><!-- END app/views/card.html.erb -->' +
    '<aside></aside></body></html><!-- END app/views/layout.html.erb -->');
  expect(walk().chain).toEqual(['app/views/layout.html.erb','app/views/card.html.erb']);
  expect(walk('aside').chain).toEqual(['app/views/layout.html.erb']);
});

it.each([
  ['<!-- BEGIN x --><p><!-- END y -->', /END y.*BEGIN x/],
  ['<p><!-- END y -->', /END y.*no open/],
  ['<!-- BEGIN x --><p>', /BEGIN x.*end of document/]
])('rejects unbalanced output %s', async (html, reason) => {
  const result = await boot(html).pick();
  expect(result.enclosing.status).toBe('not_found');
  expect(result.file.reason).toMatch(reason);
});

it('reports literal annotation text in title, textarea and attributes', () => {
  const {walk} = boot('<title><!-- BEGIN a --></title><textarea><!-- BEGIN b --></textarea><p title="<!-- BEGIN c -->">');
  expect(walk().notes.map(n => n.slice(-1))).toEqual(['a','b','c']);
  expect(walk().chain).toEqual([]);
});

it('reports skipped parts without changing the open annotation stack', () => {
  const {walk} = boot('<!-- BEGIN theme:layout.php --><p></p>' +
    '<!-- agnt-skipped theme:label.php attribute --><!-- agnt-skipped theme:code.php script -->' +
    '<!-- END theme:layout.php -->');
  expect(walk().chain).toEqual(['theme:layout.php']);
  expect(walk().notes).toEqual([
    'template part theme:label.php writes inside an attribute; not mappable',
    'template part theme:code.php writes inside <script>; not mappable'
  ]);
});

it('shares one walk until a frame subtree is replaced', async () => {
  const {doc, walk} = boot('<main><!-- BEGIN a --><p></p><!-- END a --></main>');
  const spy = vi.spyOn(doc,'createTreeWalker');
  expect(walk().chain).toEqual(['a']);
  expect(walk('main').chain).toEqual([]);
  expect(spy).toHaveBeenCalledTimes(1);
  doc.getElementsByTagName('main')[0].innerHTML = '<!-- BEGIN b --><p></p><!-- END b -->';
  expect(walk().chain).toEqual(['b']);
  await Promise.resolve();
  expect(walk().chain).toEqual(['b']);
  expect(spy).toHaveBeenCalledTimes(2);
});

it.each([[3,'200,000 nodes'],[8,'50,000 comments']])('bounds node type %i', (nodeType, limit) => {
  const {win, doc, walk} = boot('<p>');
  vi.spyOn(win.performance,'now').mockReturnValue(0);
  const node = {nodeType, data:'ordinary'};
  vi.spyOn(doc,'createTreeWalker').mockReturnValue({nextNode:() => node});
  expect(walk().reason).toBe('page too large to walk (' + limit + ')');
});
it('bounds elapsed time', () => {
  const {win, walk} = boot('<p>');
  vi.spyOn(win.performance,'now').mockReturnValueOnce(0).mockReturnValue(201);
  expect(walk().reason).toContain('200 ms');
});

it.each(['','inferred:'])('uses a %s page record without opening a span', async prefix => {
  const {pick, api} = boot('<!-- agnt-template ' + prefix + 'theme:single.php --><p>');
  const result = await pick();
  expect(result.hint).toBeUndefined();
  expect(result.enclosing.status).toBe(prefix ? 'inferred' : 'mapped');
  expect(result.file.method).toBe('text-match');
  expect(api.formatMarkupLine(result)).toContain(prefix ? 'same priority' : 'single.php');
});

it('requires daemon validation and shows the hint without a page record', async () => {
  const {pick} = boot('<!-- BEGIN theme:../x.php --><p></p><!-- END theme:../x.php -->');
  const result = await pick();
  expect(result.hint.setting).toContain('wordpress');
  expect(result.file.status).toBe('not_found');
});

it('maps escaped output and database parts without treating a part as a post', async () => {
  const {pick} = boot('<!-- BEGIN theme:x%2D%2Dy%3E.php --><!-- BEGIN db:wp_template_part/9 --><p></p>' +
    '<!-- END db:wp_template_part/9 --><!-- END theme:x%2D%2Dy%3E.php -->');
  const result = await pick();
  expect(result.enclosing.chain).toEqual(['wp-content/themes/agnt-fixture-classic/x--y>.php','db:wp_template_part/9']);
  expect(result.content.source).toBeUndefined();
});

for (const [theme, want] of Object.entries(expected)) {
  it('maps the live single post output for ' + theme, async () => {
    const {pick, api, walk} = boot(fixture('golden-plugin/' + theme + '/single.html'),theme);
    const banner = await pick('[data-agnt-fixture="banner"]');
    expect(banner.hint).toBeUndefined();
    expect(banner.file).toMatchObject({status:'mapped',method:'agnt-annotation',path:want.files.banner.items[0].path});
    expect(banner.enclosing.chain).toEqual([banner.file.path]);
    expect(api.formatMarkupLine(banner)).toContain('in this output');
    const content = await pick('[data-agnt-fixture="content"]');
    expect(content.content).toMatchObject({status:'mapped',source:{kind:'wp-post',id:103}});
    expect(api.formatMarkupLine(content)).toContain('plugin filters');
    expect(walk('main').page).toBe(want.plugin.pages.single.template);
    const main = await pick('main');
    if (want.plugin.skippedTitle) {
      expect(main.notes).toContain('template part ' + want.plugin.skippedTitle + ' writes inside <title>; not mappable');
      expect(main.enclosing.status).toBe('mapped');
      expect(content.enclosing.chain[0]).toBe(want.files.card.items[0].path);
    } else expect(main.enclosing.method).toBe('wp-hierarchy');
  });
}

for (const [theme, want] of Object.entries(expected)) {
  for (const [page, {template, posts}] of Object.entries(want.plugin.pages)) {
    it('checks each annotated element in ' + theme + '/' + page, async () => {
      const {doc, win, api} = boot(fixture('golden-plugin/' + theme + '/' + page + '.html'), theme);
      const plugin = want.plugin;
      if (plugin.skippedTitle) {
        expect(doc.querySelector('title').innerHTML).toBe(plugin.pages[page].title.replace('&#8211;', '–'));
      }
      const footer = doc.querySelector('footer');
      expect(win.__devtool_markupWalk(footer).page).toBe(template);
      expect(win.__devtool_markupWalk(footer).chain).toEqual([plugin.footer]);
      const ids = [];
      for (const el of doc.querySelectorAll('[data-agnt-fixture]')) {
        const name = el.dataset.agntFixture;
        const markup = await api.forElement(el);
        expect(markup.hint).toBeUndefined();
        expect(markup.enclosing.status).toBe('mapped');
        expect(markup.file.status).toBe('mapped');
        if (name === 'content') {
          expect(markup.content.status).toBe('mapped');
          ids.push(markup.content.source.id);
        } else {
          const source = name === 'card' ? 'card' : 'banner';
          expect(markup.file.path).toBe(want.files[source].items[0].path);
        }
      }
      expect(ids).toEqual(posts);
    });
  }
}

it('ignores attribute, character data and mount changes between picks', async () => {
  const {doc, win, walk} = boot('<main></main><p>text</p><!-- agnt-skipped part.php orphan -->');
  const mount = doc.querySelector('main');
  const text = doc.querySelector('p').firstChild;
  win.__devtoolGetMountRoot = () => mount;
  const spy = vi.spyOn(doc, 'createTreeWalker');
  expect(walk().notes).toEqual(['template part part.php has an unmatched annotation; not mappable']);
  doc.body.className = 'hover';
  text.data = 'new';
  mount.append('probe');
  walk();
  mount.append('probe');
  await Promise.resolve();
  walk();
  expect(spy).toHaveBeenCalledTimes(1);
});

it('checks elapsed time at node 256', () => {
  const {doc, win, walk} = boot('<p>');
  const nextNode = vi.fn(() => ({nodeType:3, data:''}));
  vi.spyOn(doc,'createTreeWalker').mockReturnValue({nextNode});
  vi.spyOn(win.performance,'now').mockReturnValueOnce(0).mockReturnValue(201);
  expect(walk().reason).toContain('200 ms');
  expect(nextNode).toHaveBeenCalledTimes(256);
});
