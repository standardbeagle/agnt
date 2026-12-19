// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { loadModules, moduleOrder, shipped, withLazyEditor } from './load-bundle.js';

let rt;
afterEach(() => {
  rt.window.__devtool_board.close();
  rt.close();
});
const tick = () => new Promise(resolve => setTimeout(resolve, 55));
function boot(html = 'One', css = '') {
  rt = loadModules(withLazyEditor(moduleOrder()), {
    html: '<!doctype html><style>' + css + '</style><main><article id="card" class="card">' + html + '</article></main>',
    before(w) {
      w.fetch = vi.fn(() => new Promise(() => {}));
      w.console.log = w.console.warn = () => {};
      w.Element.prototype.getBoundingClientRect = () => ({width: 310, height: 140, top: 20, left: 10, right: 320, bottom: 160});
    }
  });
  const w = rt.window, d = w.document, card = d.querySelector('#card'), main = card.parentNode;
  const api = {}, register = w.__devtool_style_editor_ext_register;
  w.__devtool_style_editor_ext_register = (name, factory) => register(name, host => (api[name] = factory(host)));
  w.eval(shipped('style-editor-ext-source.js'));
  w.eval(shipped('board-snapshot.js'));
  return {w, d, card, main, B: w.__devtool_board, P: w.__devtool_board_place,
    capture: async () => api['board-snapshot'].capture(card, api.source)};
}

it('imports inert semantic frames and mixed text, with safe typed images only', async () => {
  const {B, w, card, capture} = boot('<p title="ok" id="x" onclick="oops()" data-hydrate="private">Hi <em>there</em>!</p>' +
    '<input value="secret"><textarea>private</textarea><script>private</script><style>/*private*/</style>' +
    '<iframe></iframe><svg></svg><canvas></canvas><img alt="photo" src="/ok.png">' +
    '<img src="data:image/png;base64,AAAA"><img src="https://other.test/file"><img src="/img?secret">' +
    '<div></div><aside></aside>');
  card.querySelector('div').attachShadow({mode:'closed'});
  card.querySelector('aside').attachShadow({mode:'open'});
  const doc = await capture(), r = doc.root, meta = doc.redesign;
  expect(r.children.map(n => n.kind)).toEqual(['frame','image','image','image','image']);
  expect(r.children[0].attrs).toEqual({title:'ok'});
  expect(JSON.stringify(doc)).not.toMatch(/secret|private|other.test|oops|data-hydrate/);
  expect(meta.summary).toMatch(/input.*textarea.*script.*style.*iframe.*svg.*canvas.*2 × shadow/);
  expect(meta.unresolved).toHaveLength(2);
  expect(meta.viewportWidth).toBe(w.innerWidth);
  expect(r.children[1].snapshotSrc).toBe('http://proxy.test/ok.png');
  expect(r.children[2].snapshotSrc).toContain('data:image/png');
  expect(B.validate(doc)).toEqual([]);
  const out = B.render(doc).root;
  expect(out.querySelector('p').textContent).toBe('Hi there!');
  expect(out.querySelector('p em').textContent).toBe('there');
  expect(out.querySelector('p').id).toBe('');
  expect(out.querySelector('p > span').style.display).toBe('');
  r.children[0].attrs.onclick = 'bad()';
  r.children[1].snapshotSrc = 'https://other.test/file';
  r.children[0].tag = 'script';
  expect(B.toHTML(B.normalize(doc))).not.toMatch(/bad\(\)|other.test|<script/);
});

it('records mapped and unmapped selector matches and unreadable sheets, drops inherited and default duplicates', async () => {
  const map = Buffer.from(JSON.stringify({version:3,sources:['src/card.css'],names:[],mappings:'AACA'})).toString('base64');
  const {B, d, capture} = boot('<strong class="accent">Hello</strong>',
    '.card {color:red;padding:8px}\n.accent {color:red;margin:0}\n/*# sourceMappingURL=data:application/json;base64,' + map + ' */');
  Object.defineProperty(d,'adoptedStyleSheets',{value:[{get cssRules(){throw Error('blocked')}}]});
  const doc = await capture(), child = doc.root.children[0], meta = doc.redesign;
  expect(meta.unreadableSheets).toBe(1);
  expect(meta.provenance[child.id]).toMatchObject({classes:['accent'],rules:[1]});
  expect(d.querySelector(meta.provenance[child.id].selector).tagName).toBe('STRONG');
  expect(meta.rules[0]).toMatchObject({source:'src/card.css',line:2});
  expect(meta.rules[1].source).toBe('unmapped');
  expect(child.style.color).toBeUndefined();
  expect(child.style.marginTop).toBeUndefined();
  expect(B.compileCSS(doc)).toContain('padding-top:8px');
});

it('Inspect opens an editable board, holds the baseline across undo and reload and restores the page', {timeout:20000}, async () => {
  const {B, w, d, card, main} = boot('<b>One</b><i>Two</i>');
  const before = main.innerHTML;
  w.__devtool_style_editor.open(card);
  w.__devtoolGetMountRoot().querySelector('#__devtool-style-redesign-btn').click();
  await tick();
  expect(B.where()).toMatchObject({state:'placed',target:{relation:'replace'}});
  const spot = () => d.getElementById('__devtool-board-spot');
  expect(spot().nextSibling).toBe(card);
  expect(spot().style.width).toBe('310px');
  expect(spot().style.height).toBe('140px');
  expect(w.getComputedStyle(card).display).toBe('none');
  const doc = B.current();
  expect(doc.fidelity).toBe('hifi');
  expect(Object.isFrozen(B.normalize(doc).redesign.baseline)).toBe(true);
  B.select(doc.root.children[0].id);
  const buttons = d.querySelector('[data-agnt-board]').shadowRoot.querySelectorAll('button');
  [...buttons].find(b => b.textContent === '↓ Down').click();
  expect(B.current().root.children[1].id).toBe(doc.root.children[0].id);
  B.undo();
  expect(B.current().root).toEqual(doc.root);
  B.redo();
  expect(B.current().redesign.baseline).toEqual(doc.root);
  B.fullScreen();
  expect(main.innerHTML).toBe(before);
  expect(B.onPage()).toBe(true);
  main.innerHTML = before;
  await tick();
  expect(spot().nextSibling).toBe(main.querySelector('#card'));
  expect(card.outerHTML).toBe(before);
  expect(w.getComputedStyle(main.querySelector('#card')).display).toBe('none');
  const saved = JSON.parse(w.sessionStorage.getItem('__devtool_board_draft')).doc;
  B.close();
  expect(main.innerHTML).toBe(before);
  B.open({doc:saved});
  expect(B.current().redesign.baseline).toEqual(doc.root);
  const html = B.toHTML(B.current());
  expect(html).toContain('<b data-static');
  expect(html.indexOf('<i data-static')).toBeLessThan(html.indexOf('<b data-static'));
  w.history.pushState({},'', '/elsewhere');
  await new Promise(resolve => setTimeout(resolve,450));
  expect(main.innerHTML).toBe(before);
});

it('rejects changed and ambiguous replacements and never hides a reused list slot', async () => {
  const {B, main, card, capture, P} = boot();
  const doc = await capture();
  B.open({doc});
  for (const html of ['<article id="card" class="card">Two</article>', '<div id="card" class="card">One</div>',
    '<article id="card" class="other">One</article>', '<article id="card" class="card">One<b></b></article>']) {
    main.innerHTML = html;
    await tick();
    expect(main.innerHTML).toBe(html);
  }
  expect(card.hasAttribute('data-agnt-board-replace')).toBe(false);
  main.innerHTML = '<article class="card">One</article>'.repeat(2);
  expect(P.resolve({...doc.target, fingerprint:undefined,selector:'.card:nth-child(1)'})).toBeNull();
  expect(P.resolve({...doc.target, fingerprint:undefined,selector:'.card'})).toBeNull();
  expect(P.normalizeTarget({...doc.target,fingerprint:'bad'})).toBeNull();
});

it('refuses over-limit input before placement and does not silently truncate', async () => {
  const {card, capture, B} = boot();
  card.getBoundingClientRect = () => ({width:0,height:10});
  await expect(capture()).rejects.toThrow(/measurable/);
  delete card.getBoundingClientRect;
  card.textContent = 'x'.repeat(2001);
  await expect(capture()).rejects.toThrow(/2000 characters/);
  card.innerHTML = '<div>'.repeat(33);
  await expect(capture()).rejects.toThrow(/32 levels/);
  card.innerHTML = '<img src="data:image/png;base64,' + 'A'.repeat(270000) + '">';
  await expect(capture()).rejects.toThrow(/512 KiB/);
  expect(B.isOpen()).toBe(false);
});

it('checks node count, route, viewport and target again after mapping', async () => {
  const {B, w, card, capture} = boot();
  const limit = B.snapshot.maxNodes;
  B.snapshot.maxNodes = 1;
  await expect(capture()).rejects.toThrow(/nodes/);
  B.snapshot.maxNodes = limit;
  let result = capture();
  w.innerWidth++;
  await expect(result).rejects.toThrow(/width changed/);
  result = capture();
  card.textContent = 'different';
  await expect(result).rejects.toThrow(/uniquely/);
  result = capture();
  w.history.pushState({}, '', '/next');
  await expect(result).rejects.toThrow(/uniquely/);
  card.attachShadow({mode:'closed'});
  await expect(capture()).rejects.toThrow(/shadow host/);
});

it('backs out if a replacement cannot occupy the box or hide the original, leaving foreign markers alone', async () => {
  const {B, card, main, capture, w} = boot();
  const doc = await capture();
  card.setAttribute('data-agnt-board-replace','mine');
  B.open({doc});
  expect(B.where().state).toBe('missing');
  B.close();
  expect(card.getAttribute('data-agnt-board-replace')).toBe('mine');
  card.removeAttribute('data-agnt-board-replace');
  const before = main.innerHTML;
  card.getBoundingClientRect = () => ({width:555,height:140,top:20,left:10});
  B.open({doc});
  expect(B.where().state).toBe('evicted');
  expect(main.innerHTML).toBe(before);
  B.close();
  delete card.getBoundingClientRect;
  const get = w.getComputedStyle;
  w.getComputedStyle = (e, pseudo) => e === card && e.hasAttribute('data-agnt-board-replace') ?
    {display:'block'} : get(e,pseudo);
  B.open({doc});
  expect(B.where().state).toBe('evicted');
  expect(main.innerHTML).toBe(before);
});

it('releases the marker on eviction and when an existing node is repurposed', async () => {
  const {card, main, P, capture} = boot();
  const doc = await capture(), spot = P.spot(doc.target,{});
  try {
    expect(spot.start()).toBe('placed');
    card.firstChild.nodeValue = 'other';
    await tick();
    expect(card.hasAttribute('data-agnt-board-replace')).toBe(false);
    card.textContent = 'One';
    for (let i=0; i<22 && spot.state() !== 'evicted'; i++) {
      spot.host.remove();
      spot.start();
    }
    expect(spot.state()).toBe('evicted');
    expect(main.children).toHaveLength(1);
    expect(card.hasAttribute('data-agnt-board-replace')).toBe(false);
  } finally { spot.destroy(); }
});

it('refuses signed, credentialed, active and cross-origin image sources', () => {
  const {B} = boot();
  for (const src of ['http://user:pass@proxy.test/img','http://proxy.test/img?key=1','http://proxy.test/img#x',
    'data:image/svg+xml;base64,AAAA','javascript:alert(1)','https://other.test/p','//other.test/p']) {
    expect(B.snapshot.image(src)).toBe('');
  }
});

it('round-trips the frozen baseline and stable ids through board save and load', async () => {
  const {B, capture} = boot('<strong>Original</strong>');
  const doc = await capture();
  doc.root.children[0].children[0].text = 'Revised';
  const socket = rt.sockets[0];
  socket.open();
  const reply = (data, result) => socket.onmessage({data:JSON.stringify({
    type:'board_response',request_id:data.request_id,result
  })});
  const request = action => socket.sent.map(f => f.data || f).find(data => data.action === action);
  const saving = B.save(doc);
  await tick();
  const save = request('save');
  expect(save.params.html).toContain('Revised');
  expect(save.params.html).not.toContain('Original');
  reply(save, {slug:'card',files:['card.html','card.json']});
  const files = (await saving).files;
  const loading = B.load('card');
  reply(request('get'),save.params.doc);
  const restored = await loading;
  expect(restored.root).toEqual(doc.root);
  expect(restored.redesign.baseline.children[0].children[0].text).toBe('Original');
  expect(B.buildRequest(restored,files)).toMatch(/redesign the existing component.*\nThe original snapshot covers a single viewport/);
});
