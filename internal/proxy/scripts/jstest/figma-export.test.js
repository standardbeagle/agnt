import { afterEach, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
const src = readFileSync('../figma-export.js', 'utf8');
const link = 'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/Test';
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
async function open(error, reachable = true) {
  const root = document.body.appendChild(document.createElement('div')).attachShadow({ mode: 'open' });
  const opener = root.appendChild(document.createElement('button'));
  opener.focus();
  let receive, api;
  const send = vi.fn((type, frame) => {
    receive({
      type: 'figma_response',
      data: {
        request_id: frame.request_id,
        error: frame.action === 'save' ? error : null,
        result:
          frame.action === 'last' ? { fileUrl: link } : { slug: 'card-abcdef', dir: '.agnt/figma/card-abcdef' }
      }
    });
  });
  vi.stubGlobal('__devtool_core', { send, onMessage: (f) => (receive = f) });
  vi.stubGlobal('__devtoolGetMountRoot', () => root);
  const panel = { setMessage: vi.fn(() => reachable), togglePanel: vi.fn() };
  vi.stubGlobal('__devtool_indicator', panel);
  vi.stubGlobal('__devtool_toast', { show: vi.fn() });
  const long = 'Text'.repeat(1500);
  const snapshot = { name: 'raw', path: '/page', customProps: [] };
  const plan = {
    name: 'A"\nB',
    vars: [{ name: 'brand' }],
    root: { children: [{ text: { chars: long } }, { id: 's3', name: 'field', children: [{ text: { chars: 'Last' } }, { id: 's4', name: 'box' }, { id: 's5', name: 'box' }] }] },
    stats: { nodes: 3 },
    limits: [{ planNode: 's3', layer: 'field', property: 'width', did: 'Kept.', why: 'Because.', tier: 'approximates' }, { planNode: 's4', layer: 'box', property: 'mask', css: 'url(a)', did: 'Left out.', why: 'Because.', tier: 'does not map' }]
  };
  const host = {
    TOKENS: { colors: {} },
    ui: {
      button(text, fn) {
        const b = document.createElement('button');
        b.textContent = text;
        b.onclick = fn;
        return b;
      }
    },
    load: () => Promise.resolve({ capture: () => Promise.resolve({ snapshot, images: [] }), build: () => plan })
  };
  vi.stubGlobal('__devtool_style_editor_ext_register', (_, factory) => {
    api = factory(host);
  });
  window.eval(src);
  await api.open(document.body);
  const dialog = root.querySelector('dialog');
  const prepare = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === 'Prepare request');
  return { send, panel, dialog, root, opener, long, prepare };
}
it('dialog lists all text and nothing is sent before the button', async () => {
  const { send, panel, dialog, long } = await open();
  expect(dialog.textContent).toContain(long);
  expect(dialog.textContent).toContain('Last');
  expect(dialog.querySelector('input').value).toBe(link);
  expect(send.mock.calls.map((c) => c[1].action)).toEqual(['last']);
  expect(panel.setMessage).not.toHaveBeenCalled();
  expect(dialog.textContent).toContain('CSS variables: brand');
  // The counts sit above the text, where they show without scrolling.
  expect(dialog.textContent.indexOf('1 values approximated · 1 left out')).toBeLessThan(dialog.textContent.indexOf('Route:'));
});
it('a loss names its layer by the text it shows', async () => {
  const { dialog } = await open();
  expect(dialog.querySelector('summary').textContent).toBe('field "Last" · 1');
  const other = dialog.querySelectorAll('details')[1];
  expect(other.querySelector('summary').textContent).toBe('box near "Last" (1 of 2) · 1');
  expect(other.textContent).toContain('mask: url(a)');
});
it('error stays in the dialog', async () => {
  const { prepare, dialog } = await open('Bad link');
  prepare.click();
  await Promise.resolve();
  expect(dialog.querySelector('[role=alert]').textContent).toBe('Bad link');
  expect(prepare.disabled).toBe(false);
});
it('message text is quoted and staged in the panel', async () => {
  const { panel, prepare, dialog, send } = await open();
  prepare.click();
  await Promise.resolve();
  expect(send.mock.calls[1][1]).toMatchObject({ action: 'save', params: { fileUrl: link } });
  expect(panel.setMessage).toHaveBeenCalledWith(
    'Build the component "A\\"B" in Figma: export card-abcdef.\nUse the figma_export tool: {action:"next", slug:"card-abcdef"}. It returns one step at a time; run each exactly as given through your Figma MCP tools and pass the result back with {action:"record"} until it says done.\nThe snapshot is in .agnt/figma/card-abcdef. I have reviewed what it contains and want it sent to Figma.'
  );
  expect(panel.togglePanel).toHaveBeenCalledWith(true);
  expect(dialog.isConnected).toBe(false);
});
it('Escape closes and returns focus', async () => {
  const { root, dialog, opener } = await open();
  dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(root.activeElement).toBe(opener);
  expect(dialog.isConnected).toBe(false);
});
it('offers a copy when the panel is unreachable', async () => {
  const { dialog, prepare } = await open(null, false);
  prepare.click();
  await Promise.resolve();
  expect(dialog.querySelector('textarea').value).toContain('figma_export');
  expect(dialog.textContent).toContain('Copy');
});
