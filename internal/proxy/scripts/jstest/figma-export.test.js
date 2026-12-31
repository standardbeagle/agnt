import { afterEach, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
const src = readFileSync('../figma-export.js', 'utf8');
const link = 'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/Test';
afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function open(error, reachable = true, change = () => {}) {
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
  const panel = { composeIfEmpty: vi.fn(() => reachable) };
  vi.stubGlobal('__devtool_indicator', panel);
  vi.stubGlobal('__devtool_toast', { show: vi.fn() });
  const long = 'Text'.repeat(1500);
  const snapshot = { name: 'raw', path: '/page', customProps: [] };
  const plan = {
    name: 'A"\nB',
    vars: [{ name: 'brand', description: '--brand in <b>' }],
    root: { children: [{ text: { chars: long } }, { id: 's3', name: 'field', children: [{ text: { chars: 'Last' } }, { id: 's4', name: 'box' }, { id: 's5', name: 'box' }] }] },
    stats: { nodes: 3 },
    limits: [{ planNode: 's3', layer: 'field', property: 'width', did: 'Kept.', why: 'Because.', tier: 'approximates' }, { planNode: 's4', layer: 'box', property: 'mask', css: 'url(a)', did: 'Left out.', why: 'Because.', tier: 'does not map' }]
  };
  change(plan);
  const host = {
    TOKENS: { colors: { border: '#aaa' } },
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
  expect(panel.composeIfEmpty).not.toHaveBeenCalled();
  expect(dialog.textContent).toContain('CSS variables: brand');
  // The counts sit above the text, where they show without scrolling.
  expect(dialog.textContent.indexOf('1 value approximated · 1 left out')).toBeLessThan(dialog.textContent.indexOf('Route:'));
});
it('shows variable descriptions and unique layer names as plain text', async () => {
  const { dialog } = await open(null, true, (plan) => {
    plan.root.name = '<i>';
  });
  expect(dialog.textContent).toContain('CSS variables: brand (--brand in <b>)');
  const names = dialog.querySelector('ol + details');
  expect(names.open).toBe(false);
  expect(names.querySelector('summary').textContent).toBe('Layer names (3)');
  expect(Array.from(names.querySelectorAll('li'), (li) => li.textContent)).toEqual(['<i>', 'field', 'box']);
  expect(dialog.querySelector('i, b')).toBeNull();
});
it('a loss names its layer by the text it shows', async () => {
  const { dialog } = await open();
  expect(dialog.querySelectorAll('h4 ~ details summary')[1].textContent).toBe('field "Last" · 1');
  const other = dialog.querySelector('h4 ~ details');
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
  expect(panel.composeIfEmpty).toHaveBeenCalledWith(
    'Build the component "A\\"B" in Figma: export card-abcdef.\nUse the figma_export tool: {action:"next", slug:"card-abcdef"}. It returns one step at a time; run each exactly as given through your Figma MCP tools and pass the result back with {action:"record"} until it says done.\nThe snapshot is in .agnt/figma/card-abcdef. I have reviewed what it contains and want it sent to Figma.'
  );
  expect(dialog.isConnected).toBe(false);
});
it('Escape closes and returns focus', async () => {
  const { root, dialog, opener } = await open();
  dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(root.activeElement).toBe(opener);
  expect(dialog.isConnected).toBe(false);
});
it('offers a copy when the visible shell has a draft or attachment', async () => {
  const { dialog, prepare, panel } = await open(null, 'busy');
  vi.stubGlobal('__devtool_context', { shellExport: () => panel });
  vi.stubGlobal('__devtool_indicator', { bridge: true });
  const changed = new Promise((resolve) => dialog.addEventListener('focusin', resolve, { once: true }));
  prepare.click();
  await changed;
  expect(panel.composeIfEmpty).toHaveBeenCalledOnce();
  expect(dialog.querySelector('textarea').value).toContain('figma_export');
  expect(dialog.textContent).toContain('Compose already has a draft or attachment');
});
it('offers a copy when the panel is unreachable', async () => {
  const { dialog, prepare } = await open(null, false);
  prepare.click();
  await Promise.resolve();
  expect(dialog.querySelector('textarea').value).toContain('figma_export');
  expect(dialog.textContent).toContain('Copy');
});
it('shows the exact SVGs sent as images with their labels and sizes', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text fill="#abc">★ &amp; 50%</text></svg>';
  const { dialog, prepare, send } = await open(null, true, (plan) => {
    plan.root = {
      id: 'root', name: 'Row', children: [
        { id: 's3', name: 'Star', w: 18, h: 20, svg },
        { id: 's4', name: 'Dot', w: 8, h: 8, svg: '<svg><circle r="4"/></svg>' }
      ]
    };
  });
  expect(dialog.querySelector('svg')).toBeNull();
  expect(dialog.textContent).toContain('★ & 50%');
  expect(dialog.textContent).toContain('Star · 18 × 20 px · ' + new Blob([svg]).size + ' bytes');
  expect(dialog.textContent).toContain('Dot · 8 × 8 px');
  prepare.click();
  const sent = send.mock.calls[1][1].params.plan.root.children;
  expect(Array.from(dialog.querySelectorAll('img'), (img) => [img.alt, img.src])).toEqual(
    sent.map((layer) => [layer.name, 'data:image/svg+xml,' + encodeURIComponent(layer.svg)])
  );
});
it('counts one layer, image or SVG in the singular', async () => {
  const { dialog } = await open(null, true, (plan) => {
    plan.root = { id: 'root', name: 'Icon', w: 8, h: 8, svg: '<svg/>' };
    plan.stats.nodes = 1;
  });
  expect(dialog.querySelector('strong').textContent).toBe('1 layer · 0 images · 1 inline SVG');
});
it('marks the scrolling review and says the list goes to Figma', async () => {
  const { dialog } = await open();
  const section = dialog.querySelector('section');
  expect(section.textContent).toMatch(/list of differences.*to Figma/);
  for (const edge of ['Top', 'Bottom']) {
    expect(section.style['border' + edge + 'Style']).toBe('solid');
    expect(parseFloat(section.style['padding' + edge])).toBeGreaterThan(0);
  }
});
it('warns that a timed out save may have succeeded', async () => {
  const { dialog, prepare, send } = await open();
  vi.useFakeTimers();
  send.mockImplementationOnce(() => true);
  prepare.click();
  expect(prepare.disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(15000);
  expect(prepare.disabled).toBe(false);
  expect(dialog.querySelector('[role=alert]').textContent).toBe(
    'agnt did not answer in time. The export may have been saved: ask your AI to list the Figma exports before you send again.'
  );
});
it('groups identical losses by tier and layer list and keeps repeated runs', async () => {
  const { dialog } = await open(null, true, (plan) => {
    const loss = plan.limits[1];
    const both = (property) => ['s4', 's5'].map((planNode) => ({ ...loss, property, planNode }));
    plan.limits = [...both('mask'), ...both('clip'), loss, { ...loss, tier: 'approximates' }];
  });
  const [shared, repeat, approx] = dialog.querySelectorAll('h4 ~ details');
  expect(shared.querySelector('summary').textContent).toBe('box near "Last" (1 of 2), box near "Last" (2 of 2) · 2');
  expect(Array.from(shared.querySelectorAll('p'), (p) => p.textContent)).toEqual([
    'mask: url(a) - Left out. Because.', 'clip: url(a) - Left out. Because.'
  ]);
  for (const one of [repeat, approx]) expect(one.querySelector('summary').textContent).toBe('box near "Last" (1 of 2) · 1');
  expect(approx.previousElementSibling.textContent).toBe('Approximated');
});
async function reviewNames(root) {
  const ids = [];
  function visit(n) {
    ids.push(n.id);
    (n.children || []).forEach(visit);
  }
  visit(root);
  const { dialog } = await open(null, true, (plan) => {
    plan.root = root;
    plan.limits = ids.map((planNode) => ({ ...plan.limits[0], property: planNode, planNode }));
  });
  const summaries = dialog.querySelectorAll('h4 ~ details summary');
  expect(summaries.length).toBe(ids.length);
  return Object.fromEntries(ids.map((id, i) => [id, summaries[i].textContent.replace(/ · 1$/, '')]));
}
it('counts characters and repeated names in tree order', async () => {
  const words = '😀'.repeat(39);
  const names = await reviewNames({
    id: 'a', name: 'Row', children: [5, 2, 4, 1, 3].map((id) => ({ id, text: { chars: words + '  \nmore' } }))
  });
  expect(names.a).toBe('Row "' + words + '..."');
  expect(names[2]).toBe('"' + words + '..." (2 of 5)');
});
it('names every recorded plan layer exactly as the Go notes do', async () => {
  const dir = './fixtures/figma/';
  const expected = JSON.parse(readFileSync(dir + 'labels.json', 'utf8'));
  const actual = {};
  for (const file of readdirSync(dir + 'plans').filter((f) => f.endsWith('.json'))) {
    const plan = JSON.parse(readFileSync(dir + 'plans/' + file, 'utf8'));
    if (plan.v === 'agnt.figma/1') actual[plan.name] = await reviewNames(plan.root);
  }
  expect(Object.keys(actual).length).toBeGreaterThan(0);
  expect(actual).toEqual(expected);
});
