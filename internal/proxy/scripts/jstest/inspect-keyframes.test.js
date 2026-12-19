// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { loadModules, moduleOrder, shipped, withLazyEditor } from './load-bundle.js';
import { clockFor } from './keyframes-fixture.js';

vi.setConfig({ testTimeout: 30000 });
let rt;
afterEach(() => rt?.close());
async function boot(shared = true, mapped = false) {
  const map = { version: 3, sources: ['motion.scss'], sourcesContent: ['@keyframes pulse {}'], names: [], mappings: ';;AAAA' };
  const modules = ['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom',
    'toast', 'style-editor-loader', 'style-editor', 'override-store', 'transform'];
  rt = loadModules(withLazyEditor(moduleOrder()).filter(n => modules.includes(n)), {
    html: `<!doctype html><style>
      @keyframes ${mapped ? "unrelated" : "pulse"} { to {opacity: 0.8} }
      @keyframes pulse { from, to { opacity: 1; transform: scale(1) } 40% { opacity: .4; animation-timing-function: steps(2, end) } }
      .card { animation-name: pulse; animation-duration: 2s }
      ${mapped ? '/*# sourceMappingURL=data:application/json,' + encodeURIComponent(JSON.stringify(map)) + ' */' : ''}
      </style><div id="a" class="card"></div>${shared ? '<div id="b" class="card"></div>' : ''}`,
  });
  const w = rt.window, d = w.document, el = d.querySelector('#a'), root = w.__devtoolGetMountRoot();
  el.getClientRects = () => [{ width: 50, height: 50 }];
  const original = clockFor(w, el);
  const se = w.__devtool_style_editor;
  w.eval(shipped('style-editor-ext-effects.js'));
  w.eval(shipped('style-editor-ext-keyframes.js'));
  if (mapped) w.eval(shipped('style-editor-ext-source.js'));
  const api = await se._loadExtension('keyframes');
  se.open(el);
  const q = s => root.querySelector(s);
  q('[data-keyframes-button]').click();
  await new Promise(r => setTimeout(r, 10));
  const pop = q('[data-keyframes-editor]');
  expect(pop, root.textContent.slice(-450)).toBeTruthy();
  const click = text => [...pop.querySelectorAll('button')].find(b => b.textContent === text).click();
  const change = (name, value) => {
    const f = pop.querySelector('[aria-label="' + name + '"]');
    f.value = value;
    f.dispatchEvent(new w.Event('change', { bubbles: true }));
  };
  return { se, w, el, q, pop, click, change, original, api, rule: d.styleSheets[0].cssRules[1], block: () => se.attachChanges() };
}

it('round trips grouped from/to, every declaration and outgoing easing', async () => {
  const { api, rule, w, pop } = await boot();
  const fork = [...pop.querySelectorAll('button')].find(b => b.textContent === 'Fork');
  expect(fork.compareDocumentPosition(pop.querySelector('[data-stop]')) & w.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const model = api.parse(rule);
  expect(model.map(s => s.at)).toEqual([0, 40, 100]);
  expect(model[0].props).toEqual({ opacity: '1', transform: 'scale(1)' });
  expect(model[1].props['animation-timing-function']).toContain('steps(2');
  const sheet = new w.CSSStyleSheet();
  sheet.insertRule(api.serialise('pulse', model));
  expect(api.parse(sheet.cssRules[0])).toEqual(model);
});

it('previews a fork, names other users, seeks and restores the page', async () => {
  const t = await boot();
  const css = t.rule.cssText;
  t.q('[data-stop="40"]').click();
  t.change('opacity', '0.7');
  expect(t.block()).toMatchObject({ name: 'pulse', choice: 'fork', ruleCount: 2, selectors: ['.card'], diff: ['40%: opacity 0.4 → 0.7'] });
  expect(t.block().users.join(' ')).toContain('#b');
  expect(t.rule.cssText).toBe(css);
  expect(t.el.getAnimations()[0]).toMatchObject({ currentTime: 800, playState: 'paused' });
  t.change('Playhead', '75');
  expect(t.el.getAnimations()[0].currentTime).toBe(1500);
  t.q('[data-popover-close]').click();
  expect(t.el.getAnimations()[0]).toBe(t.original);
  expect(t.original).toMatchObject({ currentTime: 380, playbackRate: 0.5, playState: 'running' });
  expect(t.rule.cssText).toBe(css);
});

it('uses curve fields for cubic easing and raw text for steps', async () => {
  const t = await boot(false);
  t.q('[data-stop="40"]').click();
  const raw = () => t.pop.querySelector('input[aria-label="animation-timing-function"]');
  expect(raw().value).toContain('steps');
  t.change('Easing', 'cubic-bezier');
  expect(t.q('[data-motion-curve]')).toBeTruthy();
  expect(raw()).toBeNull();
  for (const name of ['x1', 'y1', 'x2', 'y2']) expect(t.pop.querySelector('[aria-label="' + name + '"]')).toBeTruthy();
  const before = t.block().css;
  t.change('Easing', 'Custom');
  expect(raw().value).toContain('cubic-bezier');
  expect(t.block().css).toBe(before);
  t.change('Easing', 'steps');
  expect(raw().value).toContain('steps');
  expect(t.q('[data-motion-curve]')).toBeNull();
});

it('commits one history step per stop operation, field and easing choice', async () => {
  const t = await boot(false);
  function step(action) {
    const before = t.block()?.css;
    action();
    const after = t.block()?.css;
    expect(after).not.toBe(before);
    t.se.undo();
    expect(t.block()?.css).toBe(before);
    t.se.redo();
    expect(t.block()?.css).toBe(after);
  }
  step(() => t.click('+ Add stop'));
  step(() => {
    const marker = t.q('[data-stop="20"]');
    marker.parentElement.getBoundingClientRect = () => ({ left: 10, width: 100 });
    marker.dispatchEvent(new t.w.MouseEvent('mousedown'));
    for (const x of [33, 34, 35]) t.w.document.dispatchEvent(new t.w.MouseEvent('mousemove', { clientX: x }));
    t.w.document.dispatchEvent(new t.w.MouseEvent('mouseup'));
    expect(t.q('[data-stop="25"]')).toBeTruthy();
  });
  step(() => t.click('Duplicate'));
  step(() => t.change('Easing', 'ease-in'));
  step(() => {
    t.change('Property', 'filter');
    t.change('Value', 'blur(2px)');
    t.click('Add');
    expect(t.block().css).toContain('filter: blur(2px)');
  });
  step(() => t.q('[aria-label="Remove filter"]').click());
  step(() => t.pop.querySelector('[aria-label^="Remove " i]').click());
  const old = t.rule.cssText;
  t.click('Apply to the rule');
  expect(t.rule.cssText).not.toBe(old);
  t.se.undo();
  expect(t.rule.cssText).toBe(old);
});

it('always supplies an unmapped reason without the source extension', async () => {
  const t = await boot(false);
  t.change('opacity', '0.7');
  expect(t.block().sourceMap).toEqual({kind:'unmapped',reason:'the source extension is unavailable'});
  expect(t.pop.textContent).toContain('Used by 1 element');
  expect(t.pop.textContent).not.toContain('Used by 1 elements');
});

it('shows setup guidance for keyframes without a map', async () => {
  const t = await boot(false);
  t.w.eval(shipped('style-editor-ext-source.js'));
  await t.se._loadExtension('source');
  t.change('opacity', '0.7');
  expect(t.block().sourceMap).toEqual({kind:'unmapped',reason:'no source map for this stylesheet'});
  expect(t.q('[data-property-row="animation-name"] [data-source-hint]').textContent).toContain('Turn on CSS source maps');
});

it('maps the rule prelude and warns without normalizing transforms', async () => {
  const t = await boot(false, true);
  t.change('transform', 'translateY(-12px)');
  expect(t.block().sourceMap).toMatchObject({ file: 'motion.scss', line: 1, column: 1 });
  expect(t.block().notes[0]).toContain('Transform function lists differ');
  expect(t.block().css).toContain('100% { opacity: 1; transform: scale(1); }');
});

it('refuses a stale rule and does not send an invalid declaration', async () => {
  const t = await boot(false);
  t.change('opacity', 'apple');
  expect(t.block()).toBeNull();
  t.rule.cssRules[0].style.opacity = '0.3';
  t.change('opacity', '0.7');
  expect(t.block()).toBeNull();
  expect(t.rule.cssRules[0].style.opacity).toBe('0.3');
});

it('opens the same editor from the selected motion layer and guards important values', async () => {
  const t = await boot();
  t.q('[data-popover-close]').click();
  t.q('[data-property-control="animation"] [data-motion-button]').click();
  await new Promise(r => setTimeout(r, 10));
  t.q('[data-edit-keyframes]').click();
  await new Promise(r => setTimeout(r, 10));
  expect(t.q('[data-keyframes-editor]')).toBeTruthy();
  expect(t.q('[data-motion-editor]')).toBeNull();
  t.el.style.setProperty('opacity', '1', 'important');
  const input = t.q('[data-keyframes-editor] [aria-label="opacity"]');
  input.value = '0.2';
  input.dispatchEvent(new t.w.Event('change'));
  expect(t.block()).toBeNull();
  expect(t.q('[data-keyframes-editor]').textContent).toContain('!important');
});

it('controls only the preview clock and restores a replaced CSSAnimation', async () => {
  const t = await boot(false);
  let tick;
  t.w.requestAnimationFrame = fn => { tick = fn; return 1; };
  t.w.cancelAnimationFrame = () => { tick = null; };
  const current = t.el.getAnimations()[0];
  t.click('0.25×');
  t.click('Loop');
  t.click('Play');
  expect(current).toMatchObject({ playbackRate: 0.25, playState: 'running' });
  current.currentTime = 2000;
  tick();
  expect(current.currentTime).toBe(0);
  t.click('Pause');
  expect(current.playState).toBe('paused');
  const replacement = { ...t.original, currentTime: 0, playState: 'paused', playbackRate: 1 };
  t.el.getAnimations = () => [replacement];
  t.q('[data-popover-close]').click();
  expect(replacement).toMatchObject({ currentTime: 380, playState: 'running', playbackRate: 0.5 });
});

it('gives the timeline exclusive handles and separates live application from AI intent', async () => {
  const {q,pop,click} = await boot();
  click('Edit in place');
  expect(q('[data-layout-move-grip]')).toBeNull();
  expect(pop.textContent).toContain('Changes the live stylesheet');
  expect(pop.querySelectorAll('input[aria-label=Playhead]')).toHaveLength(1);
  expect(pop.querySelector('select[aria-label=Stop]').previousSibling.textContent).toBe('Stop');
  pop.querySelector('[data-popover-close]').click();
  expect(q('[data-layout-move-grip]')).toBeTruthy();
});
