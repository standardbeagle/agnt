// @vitest-environment node
import {readFileSync, writeFileSync, readdirSync} from 'node:fs';
import {afterEach, expect, it, vi} from 'vitest';
import {loadModules, loadIndicator} from './load-bundle.js';

const read = path => readFileSync(new URL('../../../../testdata/stacks/wordpress/' + path, import.meta.url), 'utf8');
const expected = JSON.parse(read('expected.json'));
const siteNote = 'a Site Editor customisation, if any, overrides this file';
let rt;
afterEach(() => { rt?.close(); vi.useRealTimers(); });

const jsonResponse = value => new Response(JSON.stringify(value), {
  headers: {'Content-Type':'application/json; charset=UTF-8'}
});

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
    if (action === options.fail) {
      receive({type:'provenance_response', request_id, error:action + ' unavailable'});
      return;
    }
    let result;
    if (action === 'context') result = {
      stack:'wordpress', layout:'full', plugins:[],
      themes:options.themes ?? Object.values(expected).map(({theme}) => ({
        dir:theme.path, slugs:[theme.path.split('/').pop()], block:theme.path.endsWith('-block')
      }))
    };
    if (action === 'theme') result = options.theme ?? fixture.theme;
    if (action === 'hierarchy') result = options.hierarchy || {...fixture.pages[page].enclosing, notes:theme === 'block' ? [siteNote] : undefined};
    if (action === 'text_match') result = options.file ?? fixture.files.generic;
    if (action === 'token') {
      if (data.params.name === options.failToken) {
        receive({type:'provenance_response', request_id, error:'token unavailable'});
        return;
      }
      const {declared, ...claim} = fixture.tokens[data.params.name] || {status:'not_found', method:'wp-theme-json', reason:'WordPress default or generated preset', declared:''};
      result = {claim, declared:options.declared ?? declared};
    }
    receive({type:'provenance_response', request_id, result});
  });
  const fetch = vi.fn(async raw => {
    const url = new URL(raw);
    const route = url.searchParams.get('rest_route') || url.pathname;
    const type = route.split('/').pop().replace(/^agnt_/, '');
    if (options.failure || type === 'note') return new Response(null, {status:404});
    return jsonResponse(JSON.parse(golden((route.includes('/types/') ? 'type-' + type : page) + '.json')));
  });
  rt = loadModules(['shadow-root', 'markup-walk', 'provenance'], {
    html: golden(page + '.html'), url:'http://wp.test/',
    before(win) {
      win.fetch = fetch;
      win.TextDecoder = TextDecoder;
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
  fetch.mockImplementationOnce(async () => jsonResponse({rest_namespace:'wp/v2', rest_base:'pages'}))
    .mockImplementationOnce(async () => jsonResponse({slug:'lorem',template:'default'}));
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
  const markup = await result;
  expect(markup.enclosing).toMatchObject({status:'not_found',method:'wp-hierarchy',reason:'provenance did not finish within 5s'});
  expect(markup.theme.path).toBeTruthy();
  expect(markup.file.method).toBe('text-match');
  expect(markup.content.source.id).toBe(103);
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

it.each(['success','markup timeout','token failure','token timeout'])('Send waits once and preserves settled claims: %s', async mode => {
  const stalled = mode === 'markup timeout';
  rt = await loadIndicator({html:'<body><article id="entry">Lorem</article></body>'});
  const {win,root,ind,sockets} = rt;
  sockets.forEach(s => s.open());
  ind.togglePanel(true);
  win.document.elementFromPoint = () => win.document.querySelector('article');
  const markup = {enclosing:{status:'inferred', method:'wp-hierarchy', chain:['single.php'], reason:'template hierarchy'}};
  let complete;
  win.__devtool_provenance.forElement = () => new Promise(resolve => { complete = resolve; });
  win.__devtool_provenance.tokensFor = async () => {
    if (mode === 'token failure') throw new Error('token failed');
    if (mode === 'token timeout') return new Promise(() => {});
    return [];
  };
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
  if (!stalled) complete(markup);
  await vi.advanceTimersByTimeAsync(1);
  expect(sent()).toHaveLength(1);
  const payload = sent()[0].data.payload;
  const reason = 'provenance did not finish within 5s';
  expect(payload.message).toContain(stalled ? '  markup: not found — ' + reason : '  markup: template single.php');
  const diagnostic = mode === 'token timeout' ? reason : mode === 'token failure' ? 'token failed' : '';
  expect(payload.message.split('\n').filter(line => line.startsWith('  tokens:'))).toEqual(
    diagnostic ? ['  tokens: not checked — ' + diagnostic] : []);
  expect(payload.attachments[0].data).toMatchObject({markup:stalled ? {file:{reason}} : markup, tokens:[]});
});

it('retries after a disconnected transport without a reload', async () => {
  const {pick, send} = boot();
  send.mockReturnValueOnce(false);
  expect((await pick()).file.reason).toContain('not connected');
  expect((await pick()).enclosing.status).toBe('inferred');
});

it.each(['foreign origin','foreign response','redirect','oversize','traversal','namespace','non-JSON'])('falls back to canonical on %s', async fault => {
  const {pick, doc, params, fetch} = boot();
  doc.querySelector('link[rel="canonical"]').href = '/fallback/';
  if (fault === 'foreign origin') doc.querySelector('link[rel="https://api.w.org/"]').href = 'https://foreign.test/';
  if (fault === 'foreign response') {
    const response = jsonResponse({rest_namespace:'wp/v2', rest_base:'posts'});
    Object.defineProperty(response, 'url', {value:'https://foreign.test/types/post'});
    fetch.mockResolvedValueOnce(response);
  }
  if (fault === 'redirect') fetch.mockRejectedValueOnce(new TypeError('redirect'));
  if (fault === 'oversize') {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"rest_namespace":"wp/v2","rest_base":"posts"}'));
        controller.enqueue(new Uint8Array(256 * 1024).fill(32));
        // Leave the stream open. The reader must stop at the cap without waiting for EOF.
      }
    });
    fetch.mockResolvedValueOnce(new Response(body, {headers:{'Content-Type':'application/json'}}));
  }
  if (fault === 'traversal') fetch.mockResolvedValueOnce(jsonResponse({rest_namespace:'wp/v2', rest_base:'../posts'}));
  if (fault === 'namespace') fetch.mockResolvedValueOnce(jsonResponse({rest_namespace:'wp/../v2', rest_base:'posts'}));
  if (fault === 'non-JSON') fetch.mockResolvedValueOnce(new Response('{"rest_namespace":"wp/v2","rest_base":"posts"}'));
  await pick();
  expect(fetch).toHaveBeenCalledTimes(fault === 'foreign origin' ? 0 : 1);
  for (const [, init] of fetch.mock.calls) expect(init.redirect).toBe('error');
  if (fault === 'oversize') expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  expect(params('hierarchy')[0].input).toMatchObject({slug:'fallback', slug_inferred:true, template_known:false});
});

it.each(['link', 'script', 'img'])('derives a custom base only from local known %s assets', async tag => {
  // A daemon predating slugs only returns the directory.
  const {pick, doc, params, fetch} = boot('single','block',{themes:[{dir:'themes/agnt-fixture-block'}]});
  for (const el of doc.querySelectorAll('link[rel="stylesheet"],script[src],img[src]')) el.remove();
  const path = '/content/themes/agnt-fixture-block/style.css';
  doc.head.insertAdjacentHTML('beforeend', '<link rel="preload" href="/another' + path + '">' +
    '<script src="https://cdn.test' + path + '"></script>' +
    '<script src="/wp-content/plugins/x/themes/skin/style.css"></script>' +
    '<script src="/wp-content/plugins/x/themes/agnt-fixture-block/style.css"></script>' +
    '<script src="/elsewhere/themes/unknown/style.css"></script>');
  const asset = doc.createElement(tag);
  asset.rel = 'stylesheet';
  asset[tag === 'link' ? 'href' : 'src'] = path + '?ver=1#x';
  doc.head.append(asset);
  await pick();
  expect(params('theme')[0]).toEqual({content_base:'/content', asset_urls:['http://wp.test/elsewhere/themes/unknown/style.css', 'http://wp.test' + path]});
  expect(fetch.mock.calls).toHaveLength(2);
});

it('keeps inline block presets when another token fails', async () => {
  const bad = '--wp--preset--spacing--bad';
  const {api, element} = boot('single','block',{failToken:bad});
  const el = element('content');
  el.setAttribute('style','padding:var(--wp--preset--spacing--bad); color:var(--wp--preset--color--ink)');
  const tokens = await api.tokensFor(el);
  expect(tokens.find(t => t.name === bad).claim).toMatchObject({status:'not_found', reason:'token unavailable'});
  expect(tokens.find(t => t.name === '--wp--preset--color--ink').declared).toBe('#254065');
});

it('captures browser inputs for every marked WordPress element', async () => {
  const root = new URL('../../../../testdata/stacks/wordpress/', import.meta.url);
  const inputs = {};
  for (const theme of Object.keys(expected)) {
    inputs[theme] = {};
    const pages = readdirSync(new URL('golden/' + theme + '/', root)).filter(f => f.endsWith('.html')).sort();
    for (const file of pages) {
      const page = file.slice(0, -5);
      const {doc, win, api, params} = boot(page, theme.slice('agnt-fixture-'.length));
      const elements = [];
      for (const el of doc.querySelectorAll('[data-agnt-fixture]')) {
        // Clear the page cache so identical query-loop cards each send evidence.
        win.dispatchEvent(new win.PopStateEvent('popstate'));
        await api.forElement(el);
        expect(params('text_match')).toHaveLength(elements.length + 1);
        expect(params('hierarchy')).toHaveLength(elements.length + 1);
        expect(params('hierarchy').at(-1)).toEqual(params('hierarchy')[0]);
        const match = params('text_match').at(-1);
        expect(Object.keys(match)).toEqual(['tokens']); // Go replays an unscoped search.
        elements.push({name:el.dataset.agntFixture, tokens:match.tokens});
      }
      inputs[theme][page] = {...params('theme')[0], ...params('hierarchy')[0], elements};
      rt.close();
    }
  }
  const path = new URL('browser-inputs.json', root);
  const contents = JSON.stringify(inputs, null, 2) + '\n';
  if (process.env.UPDATE_BROWSER_INPUTS === '1') writeFileSync(path, contents);
  expect(readFileSync(path, 'utf8')).toBe(contents);
});

it('retains the draft and releases Send after attachment preparation rejects', async () => {
  rt = await loadIndicator();
  const {win,root,ind,sockets} = rt;
  sockets.forEach(s => s.open());
  ind.togglePanel(true);
  const textarea = root.querySelector('#__devtool-message');
  textarea.value = 'retry this';
  textarea.dispatchEvent(new win.Event('input', {bubbles:true}));
  win.__devtool_style_editor = {
    pendingAttachments: vi.fn().mockRejectedValueOnce(new Error('mapping failed'))
  };
  const send = root.querySelector('.__devtool-send');
  send.click();
  await vi.waitFor(() => expect(ind.state.lastSendError).toContain('mapping failed'));
  expect(textarea.value).toBe('retry this');
  send.click();
  expect(sockets.flatMap(s => s.sent).filter(m => m.type === 'panel_message').map(m => m.data.payload.prompt)).toEqual(['retry this']);
});

it.each(['theme','hierarchy','text_match'])('keeps independent claims after %s fails', async fail => {
  const {pick, fixture} = boot('single','block',{fail});
  const result = await pick();
  const miss = method => ({status:'not_found', method, reason:fail + ' unavailable'});
  expect(result.theme).toEqual(fail === 'theme' ? miss('wp-theme-assets') : fixture.theme);
  expect(result.enclosing).toEqual(fail === 'text_match' ? fixture.pages.single.enclosing : miss('wp-hierarchy'));
  expect(result.file).toEqual(fail === 'text_match' ? miss('text-match') : fixture.files.generic);
  expect(result.content.source).toEqual({kind:'wp-post',id:103});
  expect(result.notes).toContain('post-content output can include dynamic blocks and plugin filters');
});

it.each([true,false])('omits a base without one consistent prefix (conflict %s)', async conflict => {
  const {doc, pick, params} = boot();
  if (conflict) doc.head.insertAdjacentHTML('beforeend','<script src="/another/themes/agnt-fixture-block/app.js"></script>');
  else for (const el of doc.querySelectorAll('link[rel="stylesheet"],script[src],img[src]')) el.remove();
  await pick();
  expect(params('theme')[0].content_base).toBeUndefined();
});

it('collapses indentation before taking 80 characters and ignores a malformed canonical', async () => {
  const {doc, element, pick, params} = boot('single','block',{failure:true});
  doc.querySelector('link[rel="canonical"]').href = 'http://[';
  element('content').textContent = ' '.repeat(100) + 'Lorem' + '\n\t'.repeat(60) + 'ipsum aliquam';
  const result = await pick();
  expect(params('text_match')[0].tokens.phrases).toEqual(['lorem ipsum aliquam']);
  expect(params('hierarchy')[0].input.slug).toBe('');
  expect(result.enclosing.status).toBe('inferred');
});

it('reads attachment MIME from the guarded media endpoint', async () => {
  const {doc, fetch, pick, params} = boot();
  doc.body.className = 'attachment attachment-jpeg postid-103';
  fetch.mockResolvedValueOnce(jsonResponse({mime_type:'image/jpeg'}))
    .mockResolvedValueOnce(jsonResponse({rest_namespace:'wp/v2', rest_base:'media'}));
  await pick();
  expect(fetch.mock.calls[0]).toEqual(['http://wp.test/wp-json/wp/v2/media/103?_fields=mime_type',
    expect.objectContaining({redirect:'error',credentials:'omit'})]);
  expect(params('hierarchy')[0].input).toMatchObject({mime_type:'image/jpeg',post_type:'attachment',slug:'lorem'});
});

it('compares substituted declarations and leaves unresolved context unknown', async () => {
  const {api, doc, win} = boot();
  const el = doc.body.appendChild(doc.createElement('div'));
  el.style.cssText = '--wp--preset--spacing--gutter:2rem; padding-left:calc(2 * var(--wp--preset--spacing--gutter))';
  const mount = win.__devtoolGetMountRoot();
  const append = vi.spyOn(mount, 'appendChild');
  const tokens = await api.tokensFor(el);
  expect(append.mock.calls.map(([probe]) => probe.style.paddingLeft)).toEqual(['calc(4rem)','calc(2rem)']);
  expect(tokens[0].computedMatches).toBe(false);
  el.style.paddingLeft = 'calc(var(--other) + var(--wp--preset--spacing--gutter))';
  expect((await api.tokensFor(el))[0].computedMatches).toBeNull();
  expect(mount.childElementCount).toBe(0);
});

it('uses the element font metrics and declines container or percentage comparisons', async () => {
  const {win, element, api} = boot('single','block',{declared:'20px'});
  const el = element('content');
  const name = '--wp--preset--spacing--gutter';
  el.style.cssText = 'font:20px/30px serif;writing-mode:vertical-rl;padding-left:var(' + name + ')';
  el.style.setProperty(name, '1em');
  const append = vi.spyOn(win.__devtoolGetMountRoot(), 'appendChild');
  const [token] = await api.tokensFor(el);
  expect(append.mock.calls[0][0].style).toMatchObject({
    fontSize:'20px', lineHeight:'30px', fontFamily:'serif', writingMode:'vertical-rl'
  });
  expect(token.computedMatches).toBe(true);
  for (const unit of ['cqi','cqw','cqmax','%']) {
    el.style.setProperty(name, '1' + unit);
    expect((await api.tokensFor(el))[0].computedMatches).toBeNull();
  }
});

it.each([
  ['1em', 'var(--wp--preset--spacing--gutter)', true],
  ['20px', 'calc(var(--wp--preset--spacing--gutter) + 1cqmin)', null],
  ['1cqb', 'var(--wp--preset--spacing--gutter)', null],
  ['10%', 'var(--wp--preset--spacing--gutter)', null],
  ['2vw', 'var(--wp--preset--spacing--gutter)', true],
  ['2vh', 'var(--wp--preset--spacing--gutter)', true]
])('checks the declared value %s and consumer %s', async (declared, declaration, match) => {
  const {element, api} = boot('single', 'block', {declared});
  const el = element('content');
  const active = declared.endsWith('vw') || declared.endsWith('vh') ? declared : '20px';
  el.style.cssText = 'font-size:20px; --wp--preset--spacing--gutter:' + active + ';padding-left:' + declaration;
  expect((await api.tokensFor(el))[0].computedMatches).toBe(match);
});

it('lifts notes from every claim without changing cached responses', async () => {
  const base = '../../../../internal/agentmsg/testdata/style-edit/markup-theme-notes';
  const readFixture = ext => readFileSync(new URL(base + ext, import.meta.url), 'utf8');
  const {responses, markup} = JSON.parse(readFixture('.json'));
  const {api, doc} = boot('single', 'block', {...responses, hierarchy:responses.enclosing});
  for (let i = 0; i < 2; ++i) {
    const record = await api.forElement(doc.body);
    expect(record).toEqual(markup);
    expect('  ' + api.formatMarkupLine(record) + '\n').toBe(readFixture('.txt'));
  }
  expect(responses.theme.notes).toHaveLength(2);
});

it.each([
  ['.', ['standalone'], 'standalone'],
  ['packages/local', ['local','wp-env-alias'], 'wp-env-alias']
])('recognises context slugs for %s', async (dir, slugs, slug) => {
  const {doc, pick, params} = boot('single','block',{themes:[{dir, slugs}]});
  doc.head.insertAdjacentHTML('beforeend','<link rel="stylesheet" href="/content/themes/' + slug + '/style.css">');
  await pick();
  expect(params('theme')[0].content_base).toBe('/content');
});

it('matches nested rules only under a matching ancestor and active supports', async () => {
  const {api, doc, win} = boot();
  const parent = doc.body.appendChild(doc.createElement('section'));
  parent.className = 'outer';
  const el = parent.appendChild(doc.createElement('div'));
  el.className = 'card';
  win.matchMedia = query => ({matches:query === 'screen'});
  const supports = vi.fn(condition => condition.includes('grid'));
  Object.defineProperty(win,'CSS',{value:{supports}, configurable:true});
  const sheet = doc.head.appendChild(doc.createElement('style'));
  sheet.textContent = `
    .missing { .card { color:var(--wp--custom--wrong) } }
    .outer {
      & > .card { color:var(--wp--custom--explicit) }
      .card { color:var(--wp--custom--implicit) }
    }
    @supports (display: grid) { .card { color:var(--wp--custom--active) } }
    @supports (display: impossible) { .card { color:var(--wp--custom--inactive) } }
    @media screen { .card { color:var(--wp--custom--screen) } }
    @media print { .card { color:var(--wp--custom--print) } }
    @container (width > 1em) { .card { color:var(--wp--custom--unknown) } }
  `;
  // jsdom normally serialises an implicit nesting selector with an explicit &.
  sheet.sheet.cssRules[0].cssRules[0].selectorText = '.card';
  sheet.sheet.cssRules[1].cssRules[1].selectorText = '.card';
  expect((await api.tokensFor(el)).map(t => t.name)).toEqual([
    '--wp--custom--explicit','--wp--custom--implicit','--wp--custom--active','--wp--custom--screen'
  ]);
  expect(supports).toHaveBeenCalledWith(expect.stringContaining('impossible'));
});

it.each([['font-size','1em'],['font-size','100%'],['line-height','1lh']])(
  'resolves %s %s using page parent metrics', async (property, value) => {
    const {api, doc, win} = boot('single','block',{declared:'20px'});
    const parent = doc.body.appendChild(doc.createElement('div'));
    parent.style.cssText = 'font-size:20px;line-height:20px;font-family:serif';
    const el = parent.appendChild(doc.createElement('span'));
    el.style.cssText = '--wp--custom--size:' + value + ';' + property + ':var(--wp--custom--size)';
    const root = win.__devtoolGetMountRoot();
    root.host.style.fontSize = '16px';
    const append = vi.spyOn(root,'appendChild');
    const [token] = await api.tokensFor(el);
    const wrapper = append.mock.calls[0][0];
    expect(wrapper.style.fontSize).toBe('20px');
    expect(wrapper.style.lineHeight).toBe('20px');
    expect(root.childElementCount).toBe(0);
    // jsdom approximates lh from font size. Verify the probe's input
    // here and use a rendering engine for the resolved line height.
    if (property === 'line-height') expect(wrapper.firstChild.style.lineHeight).toBe('1lh');
    else expect(token.computedMatches).toBe(true);
    el.remove();
    expect((await api.tokensFor(el))[0].computedMatches).toBeNull();
  });
