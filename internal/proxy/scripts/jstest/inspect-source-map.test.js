// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { bootLayout, shipped } from './load-bundle.js';

let rt;
afterEach(() => {
  vi.useRealTimers();
  rt?.close();
});
const utilities = String.raw`
.p-4{padding:1rem}.p-6{padding:1.5rem}
.px-4{padding-left:1rem;padding-right:1rem}
.p-\[13px\]{padding:13px}
@media (min-width:768px){.md\:p-4{padding:1rem}.md\:p-6{padding:1.5rem}}
.hover\:bg-blue-500:hover{--tw-bg-opacity:1;background-color:rgb(59 130 246/var(--tw-bg-opacity))}
.hover\:bg-red:hover{--tw-bg-opacity:1;background-color:rgb(255 0 0/var(--tw-bg-opacity))}
.card{color:red;padding:2px}
`;
const raw = {version:3, names:[], sources:['./Button.module.css'], sourceRoot:'webpack://app/src',
  sourcesContent:['\n  .primary { padding: 2px }'], mappings:'AACE'};
const inline = map => 'data:application/json;base64,' + Buffer.from(JSON.stringify(map)).toString('base64');
const sheet = (url, css = '.x{padding:2px}') => css + '/*# sourceMappingURL=' + url + ' */';

async function boot(css, classes = 'x') {
  rt = bootLayout('<!doctype html><style id="css">' + css + '</style><div id="a" class="' + classes + '">A</div>', false);
  rt.win.document.documentElement.style.fontSize = '16px';
  rt.win.matchMedia = () => ({ matches: true });
  rt.win.eval(shipped('style-editor-ext-source.js'));
  const api = await rt.se._loadExtension('source');
  const el = rt.el('a');
  function map(property = 'padding', current = '24px', scope = 'inline') {
    const source = rt.se.authoredSource(el, property, '', scope);
    return api.batch()({property, current, scope, source}, el);
  }
  return {...rt, api, el, map};
}

it('decodes ECMA-426 VLQs, names, line deltas and unmapped segments', async () => {
  const {api} = await boot('');
  expect(api.decode('AAAA')).toEqual([0,0,0,0]);
  expect(api.decode('gBD')).toEqual([16,-1]);
  expect(api.decode('AAgBC')).toEqual([0,0,16,1]);
  const m = {...raw, names:['x'], mappings:'AAAAA;EACE,G'};
  expect(api.lookup(m,1,1)).toBeNull();
  expect(api.lookup(m,1,4)).toMatchObject({line:1,column:2});
  expect(api.lookup(m,1,5)).toBeNull();
  expect(api.lookup(m,2,0)).toBeNull();
});

it('maps inline base64, ignores comments and invalidates same-length sheet edits', async () => {
  const css = file => sheet(inline({...raw,sources:[file]}),'/* .x{ } */ .x{padding:2px}');
  const {map,el:target} = await boot(css('Button.module.css'));
  expect(map()).toMatchObject({kind:'module',file:'src/Button.module.css',line:2,column:3,selector:'.primary',generated:'.x'});
  target.ownerDocument.querySelector('#css').textContent = css('Banner.module.css');
  expect(map().file).toBe('src/Banner.module.css');
});

it('supports URL-encoded index maps and section offsets', async () => {
  const m = {version:3,sections:[{offset:{line:1,column:2},map:{...raw,sources:['cards.scss'],mappings:'AACE'}}]};
  const {map} = await boot(sheet('data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(m)), '\n  .x{padding:2px}'));
  expect(map()).toMatchObject({kind:'sourcemap',file:'src/cards.scss',selector:'.primary'});
});

it.each([
  [sheet(inline(raw),'.x{padding:1px}.x{padding:2px}'), 'appears 2 times'],
  ['div.x{padding:1px}', 'css.devSourcemap'],
  [sheet('https://elsewhere.test/file.map'), 'another origin'],
  [sheet('data:application/json;base64,'+'A'.repeat(7000000)), 'larger than 5 MB']
])('refuses ambiguous or unavailable source $#', async (css,reason) => {
  const {map} = await boot(css);
  expect(map()).toMatchObject({kind:'unmapped',reason:expect.stringContaining(reason)});
});

it('resolves relative links against the sheet URL and reports HTTP errors', async () => {
  const {win,map} = await boot('.x{padding:2px}');
  Object.defineProperty(win.document.querySelector('#css').sheet,'href',{value:'http://proxy.test/css/app.css'});
  win.fetch = vi.fn(async url => url.endsWith('.css') ?
    {ok:true,text:async () => sheet('app.css.map')} : {ok:false,status:404});
  expect(await map()).toMatchObject({kind:'unmapped',reason:expect.stringContaining('HTTP 404')});
  expect(win.fetch).toHaveBeenLastCalledWith('http://proxy.test/css/app.css.map',expect.objectContaining({credentials:'same-origin'}));
});

it('matches generated classes, scopes, escaped brackets and exact tokens', async () => {
  const {map,el} = await boot(utilities+'.token{padding:var(--gap)}','p-4');
  expect(map()).toMatchObject({kind:'class-swap',framework:'tailwind',from:'p-4',to:'p-6',value:'1.5rem'});
  expect(map('padding','13px').to).toBe('p-[13px]');
  expect(map('padding','var(--gap)').to).toBe('token');
  expect(map('padding','var(--other)').kind).toBe('unmapped');
  expect(map('padding-top').reason).toContain('all four sides');
  expect(map('padding','33px').reason).toContain('no generated utility');
  el.className = 'md:p-4';
  expect(map().to).toBe('md:p-6');
  el.className = 'hover:bg-blue-500';
  expect(map('background-color','#ff0000',':hover').to).toBe('hover:bg-red');
  el.className = 'px-4';
  expect(map('padding-left').kind).toBe('unmapped');
  el.className = 'card';
  expect(map().reason).toContain('not a single utility');
  el.className = '';
  expect(map()).toMatchObject({kind:'class-add',add:'p-6'});
});

it('lists ties and warns when the rule itself is edited', async () => {
  const {map,api,win} = await boot(utilities+'.other{padding:24px}', 'p-4');
  expect(map().reason).toContain('2 utilities set that value (p-6, other)');
  const rule = win.document.querySelector('#css').sheet.cssRules[0];
  expect(api.batch()({rule,property:'padding'}).reason).toContain('editing the utility rule .p-4');
});

it('rechecks the element context on Attach', async () => {
  const {se,el,attached,win} = await boot(utilities,'p-4');
  se.open(el);
  se.editProperty('padding','24px');
  expect(se.attachChanges().changes[0].sourceMap.to).toBe('p-6');
  win.document.documentElement.style.fontSize = '20px';
  await se.attachStyleEdits();
  expect(attached[0].changes[0].sourceMap.kind).toBe('unmapped');
});

it.each([500,3500])('waits for a %i ms fetch with a three-second deadline', async delay => {
  const {se,el,win,attached,root} = await boot(sheet('file.map'));
  se.open(el);
  vi.useFakeTimers();
  win.fetch = vi.fn(() => new Promise(resolve => setTimeout(() => resolve({ok:true,text:async () => JSON.stringify(raw)}), delay)));
  se.editProperty('padding','24px');
  const pending = se.attachStyleEdits();
  expect(root.querySelector('#__devtool-style-attach-btn').textContent).toContain('Mapping to source');
  await vi.advanceTimersByTimeAsync(Math.min(delay,3000)-1);
  expect(attached).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  await pending;
  expect(attached).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(attached[0].changes[0].sourceMap).toMatchObject(delay < 3000 ? {kind:'module'} :
    {kind:'unmapped',reason:'the source map was still loading'});
  expect(win.fetch).toHaveBeenCalledTimes(1);
});

it('opens immediately and maps an edit made before source registration', async () => {
  rt = bootLayout('<style>*{--tw-ring-offset-width:0px}.a{width:10px}.b{width:20px}</style><div id="a" class="a">A</div>', false);
  const {se,win,root} = rt;
  win.__devtool_style_editor_ext_src.source = '/__devtool/style-editor-ext.source.test.js';
  se.open(rt.el('a'));
  expect(win.document.querySelector('[data-devtool-style-editor-ext="source"]')).toBeTruthy();
  se.editProperty('width','20px');
  win.eval(shipped('style-editor-ext-source.js'));
  await se._loadExtension('source');
  expect(se.attachChanges().changes[0].sourceMap).toMatchObject({framework:'tailwind',to:'b'});
  expect(root.querySelector('[data-property-row="width"] [data-source-hint]').textContent).toBe('→ class b');
});

it('a one-declaration rule in a stylesheet Tailwind did not generate is never a utility', async () => {
  // .card and .box each set only padding, like utilities, but no --tw-*
  // declaration or tailwindcss banner says Tailwind generated them: a swap
  // from .card to .box would be a guess.
  rt = bootLayout('<style>.card{padding:10px}.box{padding:20px}.card:hover{box-shadow:0 1px 2px red}</style><div id="a" class="card">A</div>', false);
  const {se,win} = rt;
  win.__devtool_style_editor_ext_src.source = '/__devtool/style-editor-ext.source.test.js';
  se.open(rt.el('a'));
  win.eval(shipped('style-editor-ext-source.js'));
  await se._loadExtension('source');
  se.editProperty('padding','20px');
  const m = se.attachChanges().changes[0].sourceMap;
  expect(m.kind).toBe('unmapped');
  expect(m.reason).toContain('Tailwind did not generate');
});

it('rejects different priority, uses element em units, and detects the banner', async () => {
  const {el,map} = await boot('/*! tailwindcss v3 */.x{width:1em!important}.a{width:2em}.b{width:2em!important}');
  el.style.fontSize = '12px';
  expect(map('width')).toMatchObject({to:'b',framework:'tailwind'});
});

it('never fetches a foreign stylesheet and omits the selector without sourcesContent', async () => {
  const {win,map} = await boot(sheet(inline({...raw,sourcesContent:undefined})));
  expect(map()).toEqual({kind:'module',file:'src/Button.module.css',line:2,column:3,generated:'.x'});
  win.fetch = vi.fn();
  Object.defineProperty(win.document.querySelector('#css').sheet,'href',{value:'https://other.test/app.css'});
  expect(map().reason).toContain('another origin');
  expect(win.fetch).not.toHaveBeenCalled();
});

it('flushes a pending Attach once on navigation', async () => {
  const {se,el,win,attached} = await boot(sheet('app.map'));
  win.fetch = () => new Promise(() => {});
  se.open(el);
  se.editProperty('padding','24px');
  const done = se.attachStyleEdits();
  win.dispatchEvent(new win.Event('beforeunload'));
  expect(attached).toHaveLength(1);
  await done;
  expect(attached).toHaveLength(1);
  expect(attached[0].changes[0].sourceMap.reason).toBe('the source map was still loading');
});
