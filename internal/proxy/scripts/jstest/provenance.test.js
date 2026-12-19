// @vitest-environment node
import {readFileSync} from 'node:fs';
import {afterEach, expect, it, vi} from 'vitest';
import {loadModules, loadIndicator} from './load-bundle.js';

const read = path => readFileSync(new URL('../../../../testdata/stacks/wordpress/' + path, import.meta.url), 'utf8');
const expected = JSON.parse(read('expected.json'));
const siteNote = 'a Site Editor customisation, if any, overrides this file';
let rt;
afterEach(() => { rt?.close(); vi.useRealTimers(); });

function boot(page = 'single', theme = 'block', options = {}) {
  const dir = 'agnt-fixture-' + theme;
  const fixture = expected[dir];
  const golden = name => read('golden/' + dir + '/' + name);
  const calls = [];
  const params = action => calls.filter(c => c.action === action).map(c => c.params);
  let receive;
  const send = vi.fn((type, data) => {
    calls.push(data);
    const {action, request_id} = data;
    if (action === options.stall) return;
    let result;
    if (action === 'context') result = {stack:'wordpress', layout:'full', themes:[{dir:fixture.theme.path, block:theme === 'block'}], plugins:[]};
    if (action === 'theme') result = fixture.theme;
    if (action === 'hierarchy') result = options.hierarchy || {...fixture.pages[page].enclosing, notes:theme === 'block' ? [siteNote] : undefined};
    if (action === 'text_match') result = fixture.files.generic;
    if (action === 'token') {
      const {declared, ...claim} = fixture.tokens[data.params.name] || {status:'not_found', method:'wp-theme-json', reason:'WordPress default or generated preset', declared:''};
      result = {claim, declared};
    }
    receive({type:'provenance_response', request_id, result});
  });
  const fetch = vi.fn(async raw => {
    const url = new URL(raw);
    const route = url.searchParams.get('rest_route') || url.pathname;
    const type = route.split('/').pop().replace(/^agnt_/, '');
    return {
      ok: !options.failure && type !== 'note',
      json: async () => JSON.parse(golden((route.includes('/types/') ? 'type-' + type : page) + '.json'))
    };
  });
  rt = loadModules(['shadow-root', 'provenance'], {
    html: golden(page + '.html'), url:'http://wp.test/',
    before(win) {
      win.fetch = fetch;
      win.__devtool_core = {onMessage: fn => { receive = fn; }, send};
    }
  });
  expect(rt.errors).toEqual({});
  const win = rt.window, doc = win.document;
  const element = name => doc.querySelector('[data-agnt-fixture="' + name + '"]');
  const api = win.__devtool_provenance;
  return {doc, win, element, api, fetch, params, send, golden, fixture,
    pick: (name = 'content') => api.forElement(element(name))};
}

it.each([
  ['block','single','post','posts/103','lorem',''],
  ['block','book','agnt_book','books/106','dolor',''],
  ['block','page','page','pages/104','ipsum',''],
  ['block','assigned','page','pages/105','latum','page-wide'],
  ['classic','assigned','page','pages/105','latum','templates/full-width.php'],
  ['classic-child','single','post','posts/103','lorem','']
])('%s %s discovers the public REST route and moves hierarchy notes', async (theme,page,type,route,slug,template) => {
  const {pick, params, fetch, fixture, send, doc} = boot(page, theme);
  const result = await pick();
  expect(send.mock.calls.every(([type]) => type === 'provenance_request')).toBe(true);
  expect(params('context')).toEqual([{}]);
  expect(params('theme')[0].asset_urls.some(u => u.includes('/' + fixture.theme.path + '/'))).toBe(true);
  expect(fetch.mock.calls.map(([url, init]) => [decodeURIComponent(url), init.credentials])).toEqual([
    ['http://wp.test/wp-json/wp/v2/types/' + type,'omit'],
    ['http://wp.test/wp-json/wp/v2/' + route + '?_fields=slug,template','omit']
  ]);
  expect(params('hierarchy')).toEqual([{theme_dir:fixture.theme.path, input:{
    body_classes:[...doc.body.classList], post_type:type, slug, slug_inferred:false,
    template, template_known:true, is_front_page:false, is_posts_page:false
  }}]);
  expect(result.enclosing).toEqual(fixture.pages[page].enclosing);
  expect(result.enclosing).not.toHaveProperty('notes');
  if (theme === 'block') {
    expect(result.notes).toEqual([siteNote,'post-content output can include dynamic blocks and plugin filters']);
    expect(result.content.source).toEqual(fixture.pages[page].content.source);
  } else expect(result.content.status).toBe('not_found');
});

it('omits an ID inside a query loop and recognises the posts page', async () => {
  const {pick, params} = boot('posts');
  const m = await pick();
  expect(m.content.source).toEqual({kind:'wp-post'});
  expect(m.content.reason).toContain('query');
  expect(params('hierarchy')[0].input.is_posts_page).toBe(true);
});

it('honours discovered plain REST roots and normalises default templates', async () => {
  const {pick, doc, params, fetch} = boot('front');
  doc.querySelector('link[rel="https://api.w.org/"]').href = '/sub/?rest_route=/';
  fetch.mockImplementationOnce(async () => ({ok:true,json:() => ({rest_namespace:'wp/v2', rest_base:'pages'})}))
    .mockImplementationOnce(async () => ({ok:true,json:() => ({slug:'lorem',template:'default'})}));
  await pick();
  expect(fetch.mock.calls.map(([url]) => new URL(url).searchParams.get('rest_route'))).toEqual(['/wp/v2/types/page','/wp/v2/pages/101']);
  expect(params('hierarchy')[0].input).toMatchObject({is_front_page:true, template:'', template_known:true});
});

it('marks a canonical slug inferred when REST fails', async () => {
  const {pick, params, doc} = boot('note');
  await pick();
  expect(params('hierarchy')[0].input).toMatchObject({slug:doc.querySelector('link[rel="canonical"]').href.split('/').at(-2), slug_inferred:true, template_known:false});
});

it('keeps the hierarchy candidates with a plain permalink and no REST', async () => {
  const hierarchy = {status:'candidates', method:'wp-hierarchy', reason:'missing slug',
    items:[{path:'single-post-lorem.php',score:0},{path:'single.php',score:0}], count:2};
  const {pick, params, doc} = boot('single','classic',{failure:true,hierarchy});
  doc.querySelector('link[rel="canonical"]').href = '/?p=103';
  expect((await pick()).enclosing).toEqual(hierarchy);
  expect(params('hierarchy')[0].input).toMatchObject({slug:'',slug_inferred:false,template_known:false});
});

it('drops frequent classes, keeps singletons and searches only own text', async () => {
  const {api, doc, params} = boot();
  doc.body.insertAdjacentHTML('beforeend', '<div class="common"></div>'.repeat(20) +
    '<article id="entry" class="common unique">Lorem ipsum aliquam<span>ignored</span></article>');
  await api.forElement(doc.getElementById('entry'));
  expect(params('text_match')).toEqual([{tokens:{id:'entry',classes:['unique'],phrases:['lorem ipsum aliquam'],words:['aliquam'],tag:'article'}}]);
});

it('shares in-flight requests and invalidates on URL, popstate and body replacement', async () => {
  const {pick, win, doc, params, fetch} = boot();
  await Promise.all([pick(),pick(),pick('banner')]);
  expect(params('text_match')).toHaveLength(2);
  expect(fetch).toHaveBeenCalledTimes(2);
  win.history.pushState({}, '', '/next');
  await pick();
  win.dispatchEvent(new win.PopStateEvent('popstate'));
  await pick();
  doc.body.replaceWith(doc.body.cloneNode(true));
  await pick();
  for (const action of ['context','theme','hierarchy']) expect(params(action)).toHaveLength(4);
  expect(fetch).toHaveBeenCalledTimes(8);
});

it('bounds the whole lookup to five seconds', async () => {
  vi.useFakeTimers();
  const {pick} = boot('single','block',{stall:'hierarchy'});
  const result = pick();
  await vi.advanceTimersByTimeAsync(5000);
  expect((await result).file.reason).toBe('provenance did not finish within 5s');
});

it('compares computed token values, reports mismatches and caps lookups', async () => {
  const {api, doc, element, params, golden} = boot();
  const el = element('banner');
  const style = doc.createElement('style');
  style.textContent = golden('extra.css') + '.fixture-banner {' +
    Array.from({length:25},(_,i) => '--prop'+i+':var(--wp--custom--item'+i+');').join('') + '}';
  doc.head.append(style);
  el.style.setProperty('--wp--preset--color--ink','rgb(37, 64, 101)');
  const mount = rt.window.__devtoolGetMountRoot();
  expect(mount.host).toBeTruthy();
  const probe = vi.spyOn(mount, 'appendChild');
  const tokens = await api.tokensFor(el);
  expect(probe).toHaveBeenCalled();
  expect(mount.childElementCount).toBe(0);
  expect(tokens).toHaveLength(20);
  expect(tokens[0].computedMatches).toBe(true);
  el.style.setProperty('--wp--preset--color--ink','#dae8ff');
  const changed = await api.tokensFor(el);
  expect(changed[0].computedMatches).toBe(false);
  expect(api.formatTokenLines(changed)[0]).toContain('the active value differs from this file');
  expect(params('token')).toHaveLength(20);
});

it.each([false,true])('attaches before resolution and Send waits once (timeout %s)', async stalled => {
  rt = await loadIndicator({html:'<body><article id="entry">Lorem</article></body>'});
  const {win,root,ind,sockets} = rt;
  sockets.forEach(s => s.open());
  ind.togglePanel(true);
  win.document.elementFromPoint = () => win.document.querySelector('article');
  const file = {status:'not_found',method:'text-match',reason:'no matches'};
  let complete;
  win.__devtool_provenance.forElement = () => new Promise(resolve => { complete = resolve; });
  win.__devtool_provenance.tokensFor = async () => [];
  const button = [...root.querySelectorAll('button')].find(b => b.textContent.trim() === 'Element');
  button.click();
  const overlay = root.lastElementChild;
  overlay.onmousemove({clientX:1,clientY:1});
  await new Promise(resolve => win.requestAnimationFrame(resolve));
  vi.useFakeTimers();
  overlay.click();
  expect(ind.state.attachments).toHaveLength(1);
  expect(ind.state.attachments[0].data.markup).toBeUndefined();
  const send = root.querySelector('.__devtool-send');
  send.click();
  send.click();
  const sent = () => sockets.flatMap(s => s.sent).filter(m => m.type === 'panel_message');
  await vi.advanceTimersByTimeAsync(4999);
  expect(sent()).toHaveLength(0);
  if (!stalled) complete({file});
  await vi.advanceTimersByTimeAsync(1);
  expect(sent()).toHaveLength(1);
  const payload = sent()[0].data.payload;
  const reason = stalled ? 'provenance did not finish within 5s' : 'no matches';
  expect(payload.message).toContain('  markup: not found — ' + reason);
  expect(payload.attachments[0].data).toMatchObject({markup:{file:{reason}},tokens:[]});
});

it('retries after a disconnected transport without a reload', async () => {
  const {pick, send} = boot();
  send.mockReturnValueOnce(false);
  expect((await pick()).file.reason).toContain('not connected');
  expect((await pick()).enclosing.status).toBe('inferred');
});
