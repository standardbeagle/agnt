// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { focusInspectRows, loadModules, moduleOrder, withLazyEditor } from './load-bundle.js';

const scripts = new Map();
const modules = withLazyEditor(moduleOrder()).filter((n) =>
  /^(core|frames|ui-kit|ui-tokens|shadow-root|page-dom|utils|board|board-place|sketch|style-editor-loader|style-editor|toast)$/.test(n));

let rt;
afterEach(() => {
  if (rt) {
    rt.window.__devtool_board?.close?.();
    rt.close();
    rt = null;
  }
});

async function openInspect({
  url = 'http://127.0.0.1:4321/settings?tab=billing&__devtool_frame=abc123',
  html = '<main><button id="save-btn" class="btn">Save</button></main>',
  before,
  target = (doc) => doc.getElementById('save-btn'),
} = {}) {
  rt = loadModules(modules, {
    scripts,
    url,
    html,
    before(w) {
      w.Element.prototype.getBoundingClientRect = () => new w.DOMRect(0, 0, 120, 36);
      if (before) before(w);
    },
  });
  const w = rt.window;
  const se = w.__devtool_style_editor;
  await focusInspectRows(w, []);
  const el = target(w.document);
  se.open(el);
  const root = w.__devtoolGetMountRoot();
  const toggle = root.querySelector('#__devtool-style-design-menu-btn');
  const menu = root.querySelector('[data-design-menu]');
  const btn = root.querySelector('#__devtool-style-states-btn');
  return { w, se, el, root, toggle, menu, btn };
}

it('submits a temporary same-origin POST form for Check its states and restores focus', async () => {
  const { w, toggle, menu, btn } = await openInspect();
  expect(btn).not.toBeNull();
  expect(btn.textContent).toBe('Check its states');
  expect(btn.getAttribute('role')).toBe('menuitem');
  expect(btn.title).toBe('Render this component in every state its CSS defines, in a separate browser. Opens the states page.');

  const submitted = [];
  vi.spyOn(w.HTMLFormElement.prototype, 'submit').mockImplementation(function () {
    const fields = Object.fromEntries(
      [...this.querySelectorAll('input[type="hidden"]')].map((i) => [i.name, i.value]),
    );
    submitted.push({
      method: this.method,
      action: this.getAttribute('action'),
      target: this.target,
      connectedDuringSubmit: this.isConnected,
      fields,
    });
  });

  toggle.click();
  expect(menu.style.display).toBe('flex');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');

  btn.click();

  expect(submitted).toEqual([{
    method: 'post',
    action: '/__agnt/design-library/crawl',
    target: '_blank',
    connectedDuringSubmit: true,
    fields: {
      do: 'plan',
      selector: '#save-btn',
      path: '/settings',
    },
  }]);
  expect(w.document.querySelector('form[action="/__agnt/design-library/crawl"]')).toBeNull();
  expect(menu.style.display).toBe('none');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(rt.window.__devtoolGetMountRoot().activeElement).toBe(toggle);
});

it('reads the content page pathname through __devtool_page without __devtool_frame', async () => {
  const { w, toggle, btn } = await openInspect({
    url: 'http://127.0.0.1:4321/?shell=1',
  });
  const contentWin = { location: { href: 'http://127.0.0.1:4321/orders/42?__devtool_frame=ff99&sort=asc' } };
  vi.spyOn(w.__devtool_page, 'win').mockReturnValue(contentWin);

  let postedPath = '';
  vi.spyOn(w.HTMLFormElement.prototype, 'submit').mockImplementation(function () {
    postedPath = this.querySelector('input[name="path"]').value;
  });

  toggle.click();
  btn.click();
  expect(postedPath).toBe('/orders/42');
});

it('shows the editor toast and submits nothing when no unique selector can be built', async () => {
  const { w, toggle, menu, btn } = await openInspect();
  vi.spyOn(w.__devtool_utils, 'generateSelector').mockReturnValue('');
  const toastSpy = vi.spyOn(w.__devtool_toast, 'show');
  const submitSpy = vi.spyOn(w.HTMLFormElement.prototype, 'submit').mockImplementation(() => {});

  toggle.click();
  btn.click();

  expect(submitSpy).not.toHaveBeenCalled();
  expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({
    group: 'inspect',
    type: 'warning',
    title: 'Check its states',
    message: expect.stringMatching(/unique CSS selector/i),
  }));
  expect(menu.style.display).toBe('none');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(rt.window.__devtoolGetMountRoot().activeElement).toBe(toggle);
});

it('omits Check its states when the Design menu is absent', async () => {
  rt = loadModules(modules.filter((n) => n !== 'board' && n !== 'board-place'), {
    scripts,
    url: 'http://127.0.0.1:4321/settings',
    html: '<main><button id="save-btn" class="btn">Save</button></main>',
    before(w) {
      w.Element.prototype.getBoundingClientRect = () => new w.DOMRect(0, 0, 120, 36);
    },
  });
  const w = rt.window;
  await focusInspectRows(w, []);
  w.__devtool_style_editor.open(w.document.getElementById('save-btn'));
  const root = w.__devtoolGetMountRoot();
  expect(root.querySelector('#__devtool-style-design-menu-btn')).toBeNull();
  expect(root.querySelector('[data-design-menu]')).toBeNull();
  expect(root.querySelector('#__devtool-style-states-btn')).toBeNull();
});
