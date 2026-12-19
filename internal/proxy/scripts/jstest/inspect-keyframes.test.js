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
  w.eval(shipped('style-editor-ext-keyframes.js'));
  const api = await w.__devtool_style_editor._loadExtension('keyframes');
  return {api, el, w, original};
}

it('copies grouped stops and outgoing easing without touching playback', async () => {
  const {api, el, w, original} = await boot(false,true);
  Object.defineProperty(w.document,'timeline',{value:{}});
  original.timeline = w.document.timeline;
  const copy = api.snapshot(el,'pulse');
  expect(copy.stops.map(s => s.offset)).toEqual([0,40,100]);
  expect(copy.stops[0].style).toEqual({opacity:'1',transform:'scale(1)'});
  expect(copy.stops[1].style.animationTimingFunction).toContain('steps(2');
  expect(original.currentTime).toBe(380);
  original.timeline = {};
  expect(() => api.snapshot(el,'pulse')).toThrow(/timeline/);
});

it('refuses ambiguous definitions', async () => {
  const {api, el} = await boot();
  expect(() => api.snapshot(el,'pulse')).toThrow(/multiple/);
});
