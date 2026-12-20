// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { loadModules, moduleOrder, withLazyEditor } from './load-bundle.js';

const modules = withLazyEditor(moduleOrder()).filter(n =>
  /^(frames|core|ui-tokens|shadow-root|ui-kit|utils|page-dom|toast|sketch|board|board-place|style-editor-loader|style-editor|override-store)$/.test(n));
const scripts = new Map();
let rt;
afterEach(() => {
  rt.window.__devtool_board.close({discard:true});
  rt.close();
});

it.each([
  ['clip-path','circle(40% at 50% 50%)','[data-clip-field="Radius X"]','transform'],
  ['clip-path','path("M 0 0 L 30 20 Z")','[data-clip-editor] input','zoom'],
  ['grid-template-columns','100px 100px','[data-grid-track-row]','transform'],
  ['grid-template-areas','"a b"','[data-area-edge]','zoom'],
  ['grid-column','1 / 2','[aria-label=Start]','transform']
])('keeps %s fields for %s with only canvas handles disabled', async (prop,value,field,lock) => {
  const {w,B,open,capture} = await fixture('#card{display:grid;grid-template-columns:100px 100px;grid-template-rows:100px}' +
    (prop==='grid-column'?'p':'#card')+'{'+prop+':'+value+'}');
  for (const name of ['clip','grid-place','grid-areas']) rt.runScript('style-editor-ext-'+name);
  const doc = await capture();
  const {root,get,edit,tool,props} = await open(doc);
  if (prop==='grid-column') await props(()=>B.select(doc.root.children[0].id));
  const ready = new Promise(resolve=>root.addEventListener('board-tools-ready',resolve,{once:true}));
  get('[data-board-tools]').open = true;
  await ready;
  const card = get('article[data-b]');
  // jsdom gives the canvas zero area. Cropping would hide even unlocked handles.
  Object.defineProperties(w.HTMLElement.prototype,{clientWidth:{get:()=>310},clientHeight:{get:()=>140}});
  w.Element.prototype.getBoundingClientRect = () => new w.DOMRect(10,20,310,140);
  card.getClientRects = () => [card.getBoundingClientRect()];
  Object.assign(card.style,doc.root.style);
  // jsdom caches computed styles inside a shadow tree.
  const computed = w.getComputedStyle.bind(w);
  w.getComputedStyle = node => node===card ? card.style : computed(node);
  card.style[lock] = lock==='zoom'?'1.5':'rotate(10deg)';
  if (prop==='grid-column') Object.assign(card.firstElementChild.style,{gridColumn:value,gridRow:'auto'});
  await tool(()=>get('[data-board-tool="'+prop+'"]').click());
  expect(get('[data-board-editor]').textContent).toContain('Cannot map handles');
  expect(root.querySelector('[data-grid-overlay],[data-clip-overlay]')).toBeNull();
  expect(get(field).disabled).not.toBe(true);
  if (prop.startsWith('grid-template')) {
    card.style[lock] = lock==='zoom'?'1':'none';
    await tool(()=>get('[data-board-tool="'+prop+'"]').click());
    expect(get('[data-board-editor]').textContent).not.toContain('Cannot map handles');
    expect(root.querySelector('[data-grid-overlay]'),get('[data-board-overlays]').outerHTML).toBeTruthy();
  }
  if (value.startsWith('circle')) {
    await tool(()=>edit(field,'35%'));
    expect(B.current().root.style.clipPath).toContain('35%');
    get('article[data-b]').style.transform = 'rotate(10deg)';
    await tool(()=>get('[data-board-tool=color]').click());
    expect(get('[data-board-editor]').textContent).not.toContain('Cannot map handles');
  }
});

async function fixture(css = '', html = '<p>Child</p>') {
  rt = loadModules(modules, {
    scripts,
    html: '<!doctype html><style>' + css + '</style><main><article id="card" style="padding: 3px">' + html + '</article></main>',
    before(w) {
      w.console.log = w.console.warn = () => {};
      w.Element.prototype.getBoundingClientRect = () => ({width:310, height:140, top:20, left:10, right:320, bottom:160});
      w.HTMLCanvasElement.prototype.getContext = () => ({
        measureText() { return {width:this.font.includes('Installed') ? 123 : 100}; }
      });
    }
  });
  const w = rt.window, d = w.document, card = d.querySelector('#card');
  const B = w.__devtool_board, se = w.__devtool_style_editor;
  for (const name of ['board-snapshot','style-editor-ext-board-inspect','style-editor-ext-board-tools',
    'style-editor-ext-colour','style-editor-ext-effects']) rt.runScript(name);
  const api = await se._loadExtension('board-snapshot');
  const capture = () => api.capture(card);
  const open = async doc => {
    const live = () => ({
      markup:card.outerHTML,
      rules:[...d.styleSheets].map(sheet => [...sheet.cssRules].map(r => r.cssText)),
      changes:se.getChanges(), rulesEdited:se.getRuleEdits()
    });
    const before = structuredClone(live());
    const untouched = () => expect(live()).toEqual(before);
    B.open({doc, full:true});
    const root = d.querySelector('[data-agnt-board]').shadowRoot;
    const get = selector => {
      const node = root.querySelector(selector);
      expect(node, selector + ' ' + (root.querySelector('.toast')?.textContent || '')).toBeTruthy();
      return node;
    };
    const ready = async (action, type) => {
      const done = new Promise(resolve => root.addEventListener(type, resolve, {once:true}));
      action();
      await done;
      untouched();
    };
    const props = action => ready(action, 'board-properties-ready');
    const tool = action => ready(action, 'board-tool-ready');
    const edit = (selector, value, type = 'change') => {
      const field = get(selector);
      field.value = value;
      expect(field.value).toBe(value);
      field.dispatchEvent(new w.Event(type, {bubbles:true}));
    };
    const history = async (action, check, wait = tool) => {
      const initial = B.current();
      await wait(action);
      const next = B.current();
      expect(next).not.toEqual(initial);
      check(next.root);
      await wait(B.undo);
      expect(B.current()).toEqual(initial);
      await wait(B.redo);
      expect(B.current()).toEqual(next);
      check(next.root);
    };
    await props(() => B.select(doc.root.id));
    return {root, props, tool, get, edit, untouched, history};
  };
  return {w,d,card,B,capture,open};
}

it.each([
  ['color','color','red','blue'],
  ['font-family','fontFamily','serif','monospace'],
  ['box-shadow','boxShadow','none','0 2px 4px red'],
  ['text-shadow','textShadow','none','0 1px 2px blue']
])('edits %s through the picker CSS disclosure in one undo step', async (prop,key,old,value) => {
  const {B,capture,open} = await fixture();
  const doc = await capture();
  doc.root.style[key] = old;
  const {get,tool,edit,history} = await open(doc);
  await tool(()=>get('[data-board-tool="'+prop+'"]').click());
  const css = '[data-board-css] input[aria-label="'+prop+' CSS"]';
  expect(get('[data-board-css] summary').textContent).toBe('CSS');
  get('[data-board-css]').open = true;
  expect(get(css).value).toBe(old);
  edit(css,'var(--agnt-bad)');
  expect(get('.toast').textContent).toContain('disallow');
  expect(B.current().root.style[key]).toBe(old);
  await history(()=>edit(css,value),node=>{
    expect(node.style[key]).toBe(value);
    expect(get('[data-board-css]').open).toBe(true);
  });
});

it('scrubs opacity without a unit and rejects numbers outside the range', async () => {
  const {B,capture,open} = await fixture();
  const doc = await capture();
  doc.root.style.opacity = '0.5';
  const {get,edit,props,history} = await open(doc);
  const slider = '[aria-label="Adjust opacity"]';
  expect(get(slider)).toMatchObject({min:'0',max:'1',step:'0.01'});
  expect(get(slider).closest('label').querySelector('[data-unit-button]')).toBeNull();
  edit('[aria-label=opacity]','1.5');
  expect(get('.toast').textContent).toContain('0 to 1');
  expect(B.current().root.style.opacity).toBe('0.5');
  await history(()=>{
    edit(slider,'0.4','input');
    edit(slider,'0.3','input');
    edit(slider,'0.3');
  },node=>expect(node.style.opacity).toBe('0.3'),props);
});

it.each([[40,20],[0,140]])('puts the track count outside a grid at y=%i', async (top,expected) => {
  const {w,capture,open} = await fixture('#card{display:grid;grid-template-columns:repeat(auto-fill, minmax(60px,1fr))}');
  rt.runScript('style-editor-ext-autorepeat');
  const {root,get,tool} = await open(await capture());
  const ready = new Promise(resolve=>root.addEventListener('board-tools-ready',resolve,{once:true}));
  get('[data-board-tools]').open = true;
  await ready;
  const card = get('article[data-b]');
  card.style.gridTemplateColumns = '75px 75px 75px 75px';
  card.getBoundingClientRect = () => new w.DOMRect(10,20+top,310,140);
  const computed = w.getComputedStyle.bind(w);
  w.getComputedStyle = node => node===card ? card.style : computed(node);
  Object.defineProperties(w.HTMLElement.prototype,{clientWidth:{get:()=>310},clientHeight:{get:()=>220},
    offsetHeight:{get(){return this.hasAttribute('data-grid-overlay-notice') ? 20 : 0;}}});
  await tool(()=>get('[data-board-tool=grid-template-columns]').click());
  const note = get('[data-grid-overlay-notice]');
  expect(note.textContent).toContain('auto-fill · 4 tracks at this width');
  expect(note.style.top).toBe(expected+'px');
  expect(note.closest('[data-grid-overlay]')).toBeNull();
  get('[data-board-back]').click();
  expect(note.isConnected).toBe(false);
});

it('keeps scoped references through the menu, save, reload, diff and AI request', async () => {
  const {w,B,card,capture,open} = await fixture(
    '#card { --ink:#0f172a; --brand:#6d28d9; --unused:#abcdef; color:var(--ink) } p {--brand:#123456}');
  const doc = await capture();
  expect(B.toHTML(doc)).not.toContain('--brand:');
  expect(Object.isFrozen(doc.redesign.provenance.s1.tokens)).toBe(true);
  card.style.setProperty('--brand','red');
  const {get,edit,history,props,tool,untouched} = await open(doc);
  expect(get('[aria-label=color]').closest('label').textContent).toContain('page uses --ink');
  const select = '[data-token-for=color]';
  expect(get(select).textContent).toContain('--brand  #6d28d9');
  await history(() => edit(select,'var(--brand)'), node => {
    expect(node.style.color).toBe('var(--brand)');
    expect(get('[aria-label=color]').value).toBe('var(--brand)');
    expect(get('[aria-label="Choose color"]').value).toBe('#6d28d9');
  }, props);
  const socket = rt.sockets[0];
  socket.open();
  const saving = B.save(B.current());
  const frame = await socket.frame('save');
  const {doc:saved,html} = frame.params;
  expect(saved.redesign.diff.changes[0].styles[0].new).toBe('var(--brand)');
  expect(html).toContain('color:var(--brand)');
  expect(html).toMatch(/\[data-b="s1"\]\{--brand:#6d28d9;/);
  expect(html).toMatch(/\[data-b="s2"\]\{--brand:#123456;/);
  expect(html).not.toContain('--unused');
  expect(B.render(saved,'container').style.textContent).toContain('--brand:#123456;');
  w.html2canvas = async host => {
    const css = host.querySelector('style').textContent;
    expect(css).toContain('--brand:#123456;');
    expect(css).not.toContain('--unused');
    return {toDataURL:() => 'preview'};
  };
  expect(await B.previewPNG(saved)).toBe('preview');
  untouched();
  socket.reply(frame,{slug:'card',files:['card.html','card.json']});
  await saving;
  const loading = B.load('card');
  socket.reply(await socket.frame('get'), saved);
  const restored = await loading;
  expect(B.buildRequest(restored, ['card.html','card.json'])).toContain(
    '(page declares var(--ink)) → "var(--brand)" (design token, "#6d28d9" at capture). Use the token. Do not write the value.');
  await props(() => B.select('s2'));
  expect(get(select).textContent).toContain('--brand  #123456');
  await props(() => edit(select,'var(--brand)'));
  expect(B.buildRequest(B.current(),['card.html','card.json'])).toContain('"#123456" at capture');
  await tool(() => get('[data-board-tool=color]').click());
  get('[data-board-back]').click();
  expect(B.current().root.children[0].style.color).toBe('var(--brand)');
  untouched();
});

it('uses computed aliases and skips token reads on ordinary descendants', async () => {
  const {w,card,capture} = await fixture('#card{--alias:var(--ink);--ink:#123456}', '<p>One</p><p>Two</p>');
  const computed = w.getComputedStyle, reads = [];
  // jsdom does not resolve aliases in custom properties. Supply the CSSOM
  // answer, leaving the authored declaration as var(--ink).
  w.getComputedStyle = (el, pseudo) => {
    const css = computed(el,pseudo);
    if (pseudo) return css;
    return new Proxy(css, {get(target,key) {
      if (key !== 'getPropertyValue') return target[key];
      return name => {
        if (name.startsWith('--')) reads.push(el);
        return name === '--alias' ? '#123456' : target.getPropertyValue(name);
      };
    }});
  };
  const doc = await capture();
  expect(doc.redesign.provenance.s1.tokens?.['--alias']).toBe('#123456');
  expect(reads).toEqual([card,card]);
});

it('counts unsafe tokens, refuses corrupt metadata and accepts old boards', async () => {
  const {B,capture,open} = await fixture('#card{--photo:url(/bad.png);--agnt-x:red;--b-accent:red;--fade:red}');
  const doc = await capture();
  expect(doc.redesign.summary).toContain('4 unsafe or unresolved design tokens');
  expect(doc.redesign.provenance.s1.tokens).toBeUndefined();
  for (const [name,value] of [['--agnt-x','red'],['--b-x','red'],['--x;','red'],['--x','url(/bad)'],
    ['--x','var(--agnt-foo)'],['--x','red;'],['--x','red/*'],['--x','red}'],['--x','calc('],['--x','x'.repeat(401)]]) {
    const copy = structuredClone(doc);
    copy.redesign.provenance.s1.tokens = {[name]:value};
    expect(() => B.normalize(copy)).toThrow(/Invalid design token/);
  }
  const {root,get,props,edit} = await open(B.normalize(doc));
  expect(root.querySelector('[data-token-for]')).toBeNull();
  await props(() => edit('[aria-label=color]', 'var(--unknown)'));
  expect(get('[aria-label=color]').closest('label').textContent).toContain('cannot draw --unknown');
  expect(B.current().root.style.color).toBe('var(--unknown)');
  expect(B.compileCSS(B.current())).toContain('--unknown:initial;');
});

it('offers all matching names and targets just the active breakpoint', async () => {
  const many = Array.from({length:42},(_,i) => '--c'+i+':#123;').join('');
  const {B,capture,open} = await fixture('#card{'+many+'--size:8px;--radius:3px;--space:2rem;--font-size:16px}');
  const {get,props,history,edit} = await open(await capture());
  expect(get('[data-token-for=color]').options).toHaveLength(43);
  for (const [prop,name] of [['border-radius','radius'],['font-size','font-size'],['width','size'],['padding','space']]) {
    expect(get('[data-token-for="'+prop+'"]').textContent).toContain('--'+name);
  }
  await props(() => B.setBreakpoint('tablet'));
  await history(() => edit('[data-token-for=padding]','var(--space)'), node => {
    expect(node.at?.tablet?.padding).toBe('var(--space)');
    expect(node.style.padding).toBeUndefined();
  },props);
});

it('previews Mix on the board and commits one step on release with focus and scroll', async () => {
  const {B,capture,open} = await fixture('#card{color:#123456;background-color:white}');
  const doc = await capture();
  const {root,get,edit,tool,history,untouched,props} = await open(doc);
  await tool(() => get('[data-board-tool=color]').click());
  const slider = 'input[type=range][aria-label="Hex/RGB R"]';
  expect(get('[data-contrast]').textContent).toBeTruthy();
  get(slider).focus();
  get('.insp').scrollTop = 87;
  for (const value of ['80','120']) {
    edit(slider,value,'input');
    expect(get('article[data-b]').style.color).toBe('rgb('+value+', 52, 86)');
    expect(B.current().root).toEqual(doc.root);
    untouched();
  }
  await history(() => edit(slider,'120'), node => {
    expect(node.style.color).toBe('rgb(120, 52, 86)');
    expect(root.activeElement).toBe(get(slider));
    expect(get('.insp').scrollTop).toBe(87);
  });
  await props(() => B.select('s2'));
  expect(root.querySelector('[data-board-editor]')).toBeNull();
});

it('previews a swatch without rewriting the token until release', async () => {
  const {B,capture,open} = await fixture('#card{--brand:#123456}');
  const {get,props,history,edit,untouched} = await open(await capture());
  await props(() => edit('[data-token-for=color]','var(--brand)'));
  const swatch = '[aria-label="Choose color"]';
  edit(swatch,'#abcdef','input');
  expect(B.current().root.style.color).toBe('var(--brand)');
  expect(get('article[data-b]').style.color).toBe('rgb(171, 205, 239)');
  untouched();
  await history(() => edit(swatch,'#abcdef'),node => expect(node.style.color).toBe('#abcdef'),props);
});

it('uses captured font tokens and the installed and declared font gates', async () => {
  const {w,B,capture,open} = await fixture('@font-face{font-family:Pending;src:url(/font)} #card{--font-brand:serif;font-family:Installed,sans-serif}');
  w.document.fonts = new Set([{family:'Pending',status:'unloaded'}]);
  const doc = await capture();
  const {get,edit,tool,history,untouched} = await open(doc);
  await tool(() => get('[data-font-button]').click());
  expect(get('[data-font-option=Installed]').dataset.fontDrawn).toBe('own');
  edit('[data-font-search]','Undeclared','input');
  get('[data-font-apply-typed]').click();
  expect(get('[data-font-picker] [data-font-notice]').textContent).toContain('not declared');
  expect(B.current().root).toEqual(doc.root);
  edit('[data-font-search]','','input');
  await history(() => get('[data-font-option="--font-brand"]').click(), node => {
    expect(node.style.fontFamily).toBe('var(--font-brand)');
    expect(get('[data-font-picker]')).toBeTruthy();
  });
  get('[data-font-option=Pending]').click();
  expect(B.current().root.style.fontFamily).toBe('var(--font-brand)');
  await tool(() => get('[data-font-confirm-yes]').click());
  expect(get('[data-font-stack-input]').closest('label').textContent).toContain('Pending is not loaded');
  untouched();
});

it.each(['box','text'])('preserves disabled %s shadows through history without serializing them', async kind => {
  const prop = kind+'-shadow', key = kind+'Shadow';
  const {B,capture,open} = await fixture('#card{'+prop+':1px 2px 3px red, 4px 5px 6px blue}');
  const doc = await capture();
  expect(doc.root.style[key]).toContain('blue');
  const {get,tool,history,root,edit} = await open(doc);
  await tool(() => get('[data-board-tool="'+prop+'"]').click());
  const second = '[data-shadow-layer]:nth-child(2)';
  get(second+' [aria-expanded]').click();
  const field = second+' [data-shadow-field=blur]';
  get(field).focus();
  await history(() => edit(field,'12'), node => {
    expect(node.style[key]).toContain('12px');
    expect(get(second+' [aria-expanded]').getAttribute('aria-expanded')).toBe('true');
    expect(root.activeElement).toBe(get(field));
  });
  const before = B.current();
  const toggle = () => get(second+' [data-shadow-toggle]').click();
  await history(toggle, node => {
    expect(node.style[key]).not.toContain('12px');
    expect(get(second).dataset.shadowOn).toBe('false');
    expect(JSON.stringify(node)).not.toMatch(/12px|shadowModel|layersOff/);
  });
  await tool(toggle);
  expect(B.current()).toEqual(before);
  await tool(B.undo);
  expect(get(second).dataset.shadowOn).toBe('false');
  await tool(B.redo);
  expect(B.current()).toEqual(before);
// Every step redraws all of Properties, which is slow in jsdom.
}, 20000);

it('keeps an existing effect tool on its expanded layer through commit, undo and redo', async () => {
  const {B,capture,open} = await fixture('#card{filter:blur(3px) brightness(0.8)}');
  const {root,get,edit,tool,history} = await open(await capture());
  const ready = new Promise(resolve => root.addEventListener('board-tools-ready',resolve,{once:true}));
  get('[data-board-tools]').open = true;
  await ready;
  await tool(() => get('[data-board-tool=filter]').click());
  const second = root.querySelectorAll('[data-filter-layer]')[1];
  second.querySelector('[aria-expanded]').click();
  const key = '[data-filter-field=brightness]';
  get(key).focus();
  get('[data-board-css]').open = true;
  await history(() => edit(key,'120'), node => {
    expect(node.style.filter).toContain('brightness(1.2)');
    expect(get('[data-board-editor]').dataset.boardEditor).toBe('filter');
    expect(root.querySelectorAll('[data-filter-layer]')[1].querySelector('[aria-expanded]').getAttribute('aria-expanded')).toBe('true');
    expect(root.activeElement).toBe(get(key));
    expect(get('[data-board-css]').open).toBe(true);
  });
  expect(B.where().breakpoint).toBe('base');
});

it('keeps font and shadow token text on open and close and separates off layers by breakpoint', async () => {
  const {B,capture,open} = await fixture('#card{--font-brand:serif;--elevation:0 3px 5px red}');
  const doc = await capture();
  Object.assign(doc.root.style,{fontFamily:'var(--font-brand)',boxShadow:'var(--elevation)'});
  const {get,tool,props} = await open(doc);
  const shadow = () => tool(() => get('[data-board-tool=box-shadow]').click());
  await tool(() => get('[data-font-button]').click());
  get('[data-board-back]').click();
  await shadow();
  expect(get('[data-shadow-token-resolved]').textContent).toBe('0 3px 5px red');
  get('[data-board-back]').click();
  expect(B.current().root).toEqual(doc.root);
  await shadow();
  await tool(() => get('[data-shadow-toggle]').click());
  expect(B.current().root.style.boxShadow).toBe('none');
  await props(() => B.setBreakpoint('tablet'));
  await shadow();
  expect(get('[data-shadow-empty]')).toBeTruthy();
  await props(() => B.setBreakpoint('base'));
  await shadow();
  expect(get('[data-shadow-layer]').dataset.shadowOn).toBe('false');
  await tool(() => get('[data-shadow-toggle]').click());
  expect(B.current().root).toEqual(doc.root);
});

it('keeps inherited text-shadow editable and previews a shadow drag only on the board', async () => {
  const {w,B,capture,open} = await fixture('#card,p{text-shadow:1px 2px 3px red} b{text-shadow:none}', '<p>One</p><b>Two</b>');
  // jsdom serializes text-shadow:none as transparent black.
  const computed = w.getComputedStyle;
  expect(w.document.styleSheets[0].cssRules[1].style.getPropertyValue('text-shadow')).toBe('none');
  w.getComputedStyle = (el,pseudo) => {
    const style = computed(el,pseudo);
    if (el.localName === 'b' && !pseudo) Object.defineProperty(style,'textShadow',{value:'none'});
    return style;
  };
  const doc = await capture();
  expect(doc.root.children[0].style.textShadow).toBeUndefined();
  expect(doc.root.children[1].style.textShadow).toBe('none');
  const {get,tool,history,untouched} = await open(doc);
  await tool(() => get('[data-board-tool=text-shadow]').click());
  const drag = (target,type,x) => target.dispatchEvent(new w.MouseEvent(type,{clientX:x,bubbles:true}));
  drag(get('[title^="Blur: drag"]'),'pointerdown',10);
  drag(w.document,'pointermove',15);
  expect(get('article[data-b]').style.textShadow).toContain('8px');
  expect(B.current().root).toEqual(doc.root);
  untouched();
  await history(() => drag(w.document,'pointerup',15), node => expect(node.style.textShadow).toContain('8px'));
});

it('blocks an unsafe local definition and makes partial stylesheet coverage visible', async () => {
  const {d,B,capture,open} = await fixture('#card{--brand:red} p{--brand:url(/bad)}');
  const sheet = d.createElement('style');
  d.head.appendChild(sheet);
  Object.defineProperty(sheet.sheet,'cssRules',{get(){throw new Error('unreadable');}});
  const doc = await capture();
  sheet.remove();
  expect(doc.redesign.summary).toContain('token list may be incomplete');
  doc.root.style.color = 'var(--brand)';
  expect(B.toHTML(doc)).toContain('--brand:initial;');
  const {get,root,props} = await open(doc);
  expect(get('[data-token-for=color]').textContent).toContain('--brand');
  await props(() => B.select('s2'));
  expect(root.querySelector('[data-token-for=color]')).toBeNull();
});

it('restores the exact original shadow and forgets disabled layers after a typed replacement', async () => {
  const {B,capture,open} = await fixture('#card{box-shadow:blue 2px 3px 4px}');
  const doc = await capture();
  const {get,root,edit,tool} = await open(doc);
  await tool(() => get('[data-board-tool=box-shadow]').click());
  const toggle = () => get('[data-shadow-toggle]').click();
  await tool(toggle);
  expect(B.current().root.style.boxShadow).toBe('none');
  await tool(toggle);
  expect(B.current().root.style.boxShadow).toBe(doc.root.style.boxShadow);
  await tool(toggle);
  await tool(() => edit('[data-shadow-input][aria-label=box-shadow]', '0 0 2px red'));
  expect(root.querySelectorAll('[data-shadow-layer]')).toHaveLength(1);
  expect(get('[data-shadow-layer]').dataset.shadowOn).toBe('true');
  await tool(B.undo);
  expect(get('[data-shadow-layer]').dataset.shadowOn).toBe('false');
});

it('cancels pending board previews and rejects unsafe or overlong text before committing', async () => {
  const {B,capture,open} = await fixture('#card{color:#123456}');
  const doc = await capture();
  const {get,edit,props,untouched} = await open(doc);
  for (const input of ['var(--agnt-color)','red;','red/*','red}','url(/bad)','x'.repeat(401)]) {
    edit('[aria-label=color]',input);
    expect(B.current().root).toEqual(doc.root);
  }
  expect(get('.toast').textContent).toContain('401 characters');
  const node = get('article[data-b]');
  const before = node.getAttribute('style');
  edit('[aria-label="Choose color"]','#00ff00','input');
  expect(node.style.color).toBe('rgb(0, 255, 0)');
  await props(() => B.select('s2'));
  expect(node.getAttribute('style')).toBe(before);
  untouched();
});

it('keeps the winning shorthand evidence separate from its longhands and counts long tokens', async () => {
  const {w,card,capture} = await fixture('#card{--ink:#123;--space:8px;--long:'+'a'.repeat(401)+
    ';padding-top:var(--space);padding-right:4px;padding-bottom:5px;padding-left:6px;color:var(--ink)} #card{color:red}');
  card.removeAttribute('style');
  // jsdom keeps the authored var but drops the computed padding.
  expect(w.document.styleSheets[0].cssRules[0].style.getPropertyValue('padding-top')).toBe('var(--space)');
  const computed = w.getComputedStyle;
  w.getComputedStyle = (el,pseudo) => {
    const style = computed(el,pseudo);
    if (el === card && !pseudo) Object.defineProperties(style,{
      paddingTop:{value:'8px'},padding:{value:'8px 4px 5px 6px'}
    });
    return style;
  };
  const doc = await capture();
  expect(doc.redesign.summary).toContain('over the 400-character limit');
  const declared = doc.redesign.provenance.s1.declaredTokens;
  expect(declared?.['padding-top']).toBe('--space');
  expect(declared.padding).toBeUndefined();
  expect(declared.color).toBeUndefined();
});

it('does not revive an off shadow when the active layers no longer match', async () => {
  const {B,capture,open} = await fixture('#card{box-shadow:0 1px red, 0 2px blue}');
  const {get,tool,props,root,edit} = await open(await capture());
  const show = () => tool(() => get('[data-board-tool=box-shadow]').click());
  await props(() => B.setBreakpoint('tablet'));
  await show();
  await tool(() => get('[data-shadow-toggle]').click());
  expect(get('[data-shadow-layer]').dataset.shadowOn).toBe('false');
  await tool(() => edit('[aria-label=box-shadow]', '0 3px green'));
  expect(root.querySelectorAll('[data-shadow-layer]')).toHaveLength(1);
  expect(get('[data-shadow-layer]').textContent).toContain('green');
  expect(B.current().root.at.tablet.boxShadow).toBe('0 3px green');
});
