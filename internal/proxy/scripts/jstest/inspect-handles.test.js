// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// Inspect = style editor + quick-style palette + resize handles (transform.js).
// A press inside any of agnt's own surfaces is never "outside": it used to
// hide the palette, whose deselect closed the editor on the first click into
// one of its fields. Every selection path moves palette and handles; every
// deselect takes the handles away; a handle release is acked on the page.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules, moduleOrder } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const PAGE = `<!doctype html><html><head><style>:root { --space-5: 20px; } @media (min-width: 1px) { #b.card { padding: 6px; } } .card { padding: 4px; box-sizing: border-box; }</style></head><body>
  <div class="card" id="a" style="width: 200px; height: 80px">A</div>
  <div class="card" id="b" style="width: 120px; height: 40px">B</div>
  <a id="cta" href="#" style="display: inline-block; padding: 8px 12px; background-color: rgb(184, 190, 200); color: rgb(255, 255, 255)">Book</a>
  <a id="plain" href="#">Read more</a>
  <h1 id="h" style="font-size: 50px; line-height: 55px">Headline</h1>
</body></html>`;

const MODULES = new Set(['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom', 'toast',
  'palette', 'style-editor', 'override-store', 'transform']);

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function boot() {
  rt = loadModules(moduleOrder().filter((n) => MODULES.has(n)), {
    html: PAGE,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0);
      win.cancelAnimationFrame = (id) => clearTimeout(id);
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  if (win.document.readyState === 'loading') {
    await new Promise((r) => win.document.addEventListener('DOMContentLoaded', r));
  }
  for (const s of rt.sockets) s.open();
  const rects = {
    a: { left: 20, top: 20, width: 200, height: 80 },
    b: { left: 300, top: 200, width: 120, height: 40 },
  };
  for (const id of Object.keys(rects)) {
    const r = rects[id];
    win.document.getElementById(id).getBoundingClientRect = () =>
      ({ ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top });
  }
  const root = win.__devtoolGetMountRoot();
  const shows = [];
  win.document.addEventListener('devtool:palette-show', (e) => shows.push(e.detail.element.id));
  return {
    win,
    root,
    shows,
    se: win.__devtool_style_editor,
    palette: win.__devtool_palette,
    transform: win.__devtool_transform,
    el: (id) => win.document.getElementById(id),
    panel: () => root.querySelector('#__devtool-style-panel'),
    handle: (key) => root.querySelector(`[data-transform-handle="${key}"]`),
  };
}

// press dispatches the mousedown a real press starts with, from inside the
// shadow root (composed, as a browser does), then a click.
function press(win, el) {
  el.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true }));
  el.dispatchEvent(new win.MouseEvent('mouseup', { bubbles: true, composed: true }));
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
}

function sent(type) {
  return rt.sockets.flatMap((s) => s.sent).filter((m) => m && m.type === type);
}

function serverFrame(msg) {
  rt.sockets.at(-1).onmessage({ data: JSON.stringify(msg) });
}

describe('Inspect: presses inside agnt UI', () => {
  it('a press in a style-editor field keeps the editor, palette and handles', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    expect(t.se.isOpen()).toBe(true);
    expect(t.palette.getState().active).toBe(true);
    expect(t.transform.isVisible()).toBe(true);

    const field = t.panel().querySelector('input');
    expect(field).not.toBeNull();
    press(t.win, field);
    await tick(10);
    expect(t.se.isOpen()).toBe(true);
    expect(t.palette.getState().active).toBe(true);
    expect(t.transform.isVisible()).toBe(true);
  });

  it('a press on a resize handle closes nothing', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.handle('se').dispatchEvent(new t.win.MouseEvent('mousedown', { bubbles: true, composed: true }));
    await tick(10);
    expect(t.se.isOpen()).toBe(true);
    expect(t.palette.getState().active).toBe(true);
  });

  it('a press on the page still dismisses the palette and the unpinned editor', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    press(t.win, t.el('b'));
    await tick(10);
    expect(t.se.isOpen()).toBe(false);
    expect(t.palette.getState().active).toBe(false);
    expect(t.transform.isVisible()).toBe(false);
  });
});

describe('Inspect: selection and deselection', () => {
  it('Re-select keeps the editor open and moves palette and handles to the new element', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const reselect = [...t.panel().querySelectorAll('button')].find((b) => b.title === 'Re-select element');
    press(t.win, reselect);
    await tick(10);
    expect(t.se.isOpen()).toBe(true);
    expect(t.se.getState().selecting).toBe(true);

    t.win.document.elementFromPoint = () => t.el('b');
    const overlay = t.root.querySelector('#__devtool-style-overlay');
    overlay.dispatchEvent(new t.win.MouseEvent('mousemove', { bubbles: true, composed: true, clientX: 310, clientY: 210 }));
    await tick(10);
    press(t.win, overlay);
    await tick(10);

    expect(t.se.isOpen()).toBe(true);
    expect(t.se.getState().selector).toContain('b');
    expect(t.shows.at(-1)).toBe('b');
    expect(t.palette.getState().active).toBe(true);
    // Handles sit on #b's box (300,200 120×40): the se corner at its bottom-right.
    const se = t.handle('se');
    expect(parseFloat(se.style.left)).toBe(300 + 120 - 5);
    expect(parseFloat(se.style.top)).toBe(200 + 40 - 5);
  });

  it('a palette hide (Escape) takes the handles away and leaves the editor open', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.palette.hide();
    expect(t.se.isOpen()).toBe(true);
    expect(t.transform.isVisible()).toBe(false);
    expect(t.handle('se').style.display).toBe('none');
  });

  it('closing the editor takes the handles away', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.se.close();
    expect(t.transform.isVisible()).toBe(false);
    expect(t.handle('se').style.display).toBe('none');
    expect(t.palette.getState().active).toBe(false);
  });

  it('deleting the element from the palette closes the editor', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.el('a').remove();
    t.palette.hide();
    expect(t.se.isOpen()).toBe(false);
  });
});

describe('Inspect: handle drag', () => {
  async function drag(t, dx, dy) {
    const h = t.handle('se');
    const ev = (type, x, y) => new t.win.MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y });
    h.dispatchEvent(ev('pointerdown', 220, 100));
    t.win.document.dispatchEvent(ev('pointermove', 220 + dx, 100 + dy));
  }
  function release(t, x, y) {
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: x, clientY: y }));
  }
  const readout = (t) => t.root.querySelector('[data-transform-readout]');
  const toasts = (t) => [...t.root.querySelectorAll('#__devtool-toast-container > *')].map((n) => n.textContent);

  it('shows a snapped W × H readout mid-drag, removes it on release, and refreshes the editor', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const resized = [];
    t.win.document.addEventListener('devtool:transform-resized', (e) => resized.push(e.detail.props));
    await drag(t, 41, 19); // 241 × 99 → snapped to the 4/8px grid: 240 × 100
    expect(readout(t)).not.toBeNull();
    expect(readout(t).textContent).toBe('240 × 100');
    release(t, 261, 119);
    expect(readout(t)).toBeNull();
    expect(resized).toEqual([{ width: '240px', height: '100px' }]);
    const edits = sent('design_edit');
    expect(edits).toHaveLength(1);
    expect(edits[0].data.client_id).toMatch(/^resize-/);
    expect(edits[0].data.deltas).toEqual({ width: '240px', height: '100px' });
  });

  it('says on the page what became of the edit', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    for (const [status, want] of [
      ['logged', 'No AI session is attached'],
      ['delivered', 'Sent to your AI'],
      ['failed', 'not sent'],
    ]) {
      await drag(t, 41, 19);
      release(t, 261, 119);
      const id = sent('design_edit').at(-1).data.client_id;
      serverFrame({ type: 'panel_ack', client_id: id, status, error: status === 'failed' ? 'refused' : undefined });
      await tick(10);
      expect(toasts(t).join('\n')).toContain(want);
    }
  });

  it('a release with the socket down is a visible failure', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    for (const s of rt.sockets) s.readyState = 3;
    await drag(t, 41, 19);
    release(t, 261, 119);
    await tick(10);
    expect(toasts(t).join('\n')).toContain('not connected');
  });
});

describe('Inspect: the change ledger follows the element', () => {
  const palCtl = (t, id) => t.root.querySelector(`#__devtool-palette [data-palette-ctl="${id}"] input`);
  const edit = (t, id, value) => {
    const input = palCtl(t, id);
    input.value = value;
    input.dispatchEvent(new t.win.Event('input', { bubbles: true }));
  };
  async function reselectTo(t, id) {
    const reselect = [...t.panel().querySelectorAll('button')].find((b) => b.title === 'Re-select element');
    press(t.win, reselect);
    await tick(10);
    t.win.document.elementFromPoint = () => t.el(id);
    const overlay = t.root.querySelector('#__devtool-style-overlay');
    overlay.dispatchEvent(new t.win.MouseEvent('mousemove', { bubbles: true, composed: true, clientX: 310, clientY: 210 }));
    await tick(10);
    press(t.win, overlay);
    await tick(10);
  }

  it('Re-select starts a fresh ledger: one element\'s changes never go out under another\'s selector', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    edit(t, 'padding', '20');
    await tick(10);
    expect(t.se.getChanges().map((c) => c.property)).toEqual(['padding']);
    await reselectTo(t, 'b');
    expect(t.se.getState().selector).toContain('b');
    expect(t.se.getChanges()).toEqual([]);
    expect(t.panel().querySelector('#__devtool-style-attach-btn').textContent).toBe('Attach Changes (0)');
  });

  it('Attach hands the changes over once, then counts from zero', async () => {
    const t = await boot();
    const attached = [];
    t.win.__devtool_indicator = { addAttachment: (type, data) => attached.push({ type, data }) };
    t.se.open(t.el('a'));
    await tick(10);
    edit(t, 'padding', '20');
    await tick(10);
    press(t.win, t.panel().querySelector('#__devtool-style-attach-btn'));
    expect(attached).toHaveLength(1);
    expect(attached[0].data.changes.map((c) => c.property)).toEqual(['padding']);
    expect(t.se.getChanges()).toEqual([]);
    edit(t, 'padding', '24');
    await tick(10);
    press(t.win, t.panel().querySelector('#__devtool-style-attach-btn'));
    expect(attached).toHaveLength(2);
    expect(attached[1].data.changes).toHaveLength(1);
    expect(attached[1].data.changes[0].current).toBe('24px');
  });
});

describe('Inspect: the quick palette shows the element as it is', () => {
  it('a link drawn as a button gets the button controls, filled from its computed style', async () => {
    const t = await boot();
    t.se.open(t.el('cta'));
    await tick(10);
    const pal = t.root.querySelector('#__devtool-palette');
    expect(pal.dataset.elementType).toBe('button');
    const ctl = (id) => pal.querySelector(`[data-palette-ctl="${id}"] input`);
    expect(ctl('border-radius')).not.toBeNull();
    expect(ctl('padding').value).toBe('8');
    expect(ctl('background-color').value).toBe('#b8bec8');
    expect(ctl('color').value).toBe('#ffffff');
  });

  it('a plain inline link keeps the text controls', async () => {
    const t = await boot();
    t.se.open(t.el('plain'));
    await tick(10);
    expect(t.root.querySelector('#__devtool-palette').dataset.elementType).toBe('text');
  });
});

describe('Inspect: each change says where it was authored', () => {
  const edit = (t, id, value) => {
    const input = t.root.querySelector(`#__devtool-palette [data-palette-ctl="${id}"] input`);
    input.value = value;
    input.dispatchEvent(new t.win.Event('input', { bubbles: true }));
  };

  it('a palette edit records the value before it, the rule that set it, and the token it now equals', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    edit(t, 'padding', '20');
    await tick(10);
    const [ch] = t.se.getChanges();
    expect(ch.property).toBe('padding');
    expect(ch.original).toBe('4px');
    expect(ch.current).toBe('20px');
    expect(ch.source).toMatchObject({ selector: '.card', value: '4px', sheet: 'a <style> block in the page', media: '' });
    const vars = t.se.discoverCSSVariables(t.el('a')).map((v) => v.name);
    if (vars.includes('--space-5')) expect(ch.token).toBe('--space-5');
  });

  it('the more specific rule inside a matching @media wins', async () => {
    const t = await boot();
    const src = t.se.authoredSource(t.el('b'), 'padding', '');
    expect(src).toMatchObject({ selector: '#b.card', value: '6px', media: '@media (min-width: 1px)' });
  });

  it('a value from the style attribute is named as such', async () => {
    const t = await boot();
    const src = t.se.authoredSource(t.el('a'), 'width', '200px');
    expect(src.selector).toBe("the element's style attribute");
    expect(src.value).toBe('200px');
  });

  it('the attachment names the element by tag, classes and text', async () => {
    const t = await boot();
    const attached = [];
    t.win.__devtool_indicator = { addAttachment: (type, data) => attached.push(data) };
    t.se.open(t.el('a'));
    await tick(10);
    edit(t, 'padding', '20');
    await tick(10);
    press(t.win, t.panel().querySelector('#__devtool-style-attach-btn'));
    expect(attached[0].element).toEqual({ tag: 'div', id: 'a', classes: ['card'], text: 'A' });
  });
});

describe('Inspect: undo, picking through the panel, and units', () => {
  const edit = (t, id, value) => {
    const input = t.root.querySelector(`#__devtool-palette [data-palette-ctl="${id}"] input`);
    input.value = value;
    input.dispatchEvent(new t.win.Event('input', { bubbles: true }));
  };
  const ctrlZ = (t) => t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));

  it('Ctrl+Z puts a palette edit back and takes it out of the ledger', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    edit(t, 'padding', '20');
    await tick(10);
    expect(t.el('a').style.padding).toBe('20px');
    ctrlZ(t);
    expect(t.el('a').style.padding).toBe('');
    expect(t.se.getChanges()).toEqual([]);
  });

  it('separate edits undo one at a time, newest first', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    edit(t, 'padding', '20');
    await tick(900);
    edit(t, 'opacity', '0.5');
    await tick(10);
    ctrlZ(t);
    expect(t.el('a').style.opacity).toBe('');
    expect(t.el('a').style.padding).toBe('20px');
    expect(t.se.getChanges().map((c) => c.property)).toEqual(['padding']);
  });

  it('while picking, the panel lets the pointer through to the page and comes back after', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const reselect = [...t.panel().querySelectorAll('button')].find((b) => b.title === 'Re-select element');
    press(t.win, reselect);
    await tick(10);
    expect(t.panel().style.pointerEvents).toBe('none');
    t.win.document.elementFromPoint = () => t.el('b');
    const overlay = t.root.querySelector('#__devtool-style-overlay');
    overlay.dispatchEvent(new t.win.MouseEvent('mousemove', { bubbles: true, composed: true, clientX: 310, clientY: 210 }));
    await tick(10);
    press(t.win, overlay);
    await tick(10);
    expect(t.panel().style.pointerEvents).toBe('');
    expect(t.panel().style.opacity).toBe('');
  });

  it('the panel opens on the side away from the element it would cover', async () => {
    const t = await boot();
    t.win.innerWidth = 1280;
    t.win.innerHeight = 800;
    const el = t.el('b');
    el.getBoundingClientRect = () => ({ left: 1000, top: 200, width: 200, height: 300, right: 1200, bottom: 500, x: 1000, y: 200 });
    t.se.open(el);
    await tick(10);
    expect(parseFloat(t.panel().style.left)).toBe(20);
  });

  it('a line-height in px keeps its unit', async () => {
    const t = await boot();
    const ctl = t.se.renderControl('line-height', '55px', () => {});
    const unit = ctl.querySelector('select');
    expect(unit).not.toBeNull();
    expect(unit.value).toBe('px');
    const ratio = t.se.renderControl('line-height', '1.4', () => {});
    expect(ratio.querySelector('select')).toBeNull();
  });
});

describe('Inspect: palette labels and line height', () => {
  it('every palette control says what it is, and a px line height shows as its ratio', async () => {
    const t = await boot();
    t.se.open(t.el('h'));
    await tick(10);
    const pal = t.root.querySelector('#__devtool-palette');
    for (const ctl of pal.querySelectorAll('[data-palette-ctl]')) expect(ctl.title).not.toBe(ctl.dataset.paletteCtl);
    expect(pal.querySelector('[data-palette-ctl="line-height"] input').value).toBe('1.1');
    expect(pal.querySelector('[data-palette-ctl="font-size"] input').value).toBe('50');
  });
});

describe('Inspect: states and breakpoints', () => {
  const edit = (t, id, value) => {
    const input = t.root.querySelector(`#__devtool-palette [data-palette-ctl="${id}"] input`);
    input.value = value;
    input.dispatchEvent(new t.win.Event('input', { bubbles: true }));
  };
  const scopedCSS = (t) => (t.win.document.getElementById('__devtool_scoped_edits') || {}).textContent || '';

  it('a hover edit goes into a :hover rule, shows forced on the element, and leaves the base style alone', async () => {
    const t = await boot();
    t.se.open(t.el('cta'));
    await tick(10);
    const scope = t.panel().querySelector('#__devtool-style-scope');
    scope.value = ':hover';
    scope.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    expect(t.el('cta').getAttribute('data-agnt-force-state')).toBe('hover');
    edit(t, 'border-radius', '12');
    await tick(10);
    expect(t.el('cta').style.borderRadius).toBe('');
    const oid = t.el('cta').getAttribute('data-devtool-oid');
    expect(scopedCSS(t)).toContain(`[data-devtool-oid="${oid}"]:hover, [data-devtool-oid="${oid}"][data-agnt-force-state="hover"] { border-radius: 12px !important; }`);
    const [ch] = t.se.getChanges();
    expect(ch).toMatchObject({ property: 'border-radius', scope: ':hover', current: '12px' });

    t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(scopedCSS(t)).not.toContain('border-radius');
    expect(t.se.getChanges()).toEqual([]);

    t.se.close();
    expect(t.el('cta').hasAttribute('data-agnt-force-state')).toBe(false);
  });

  it('a breakpoint edit is wrapped in the @media for the current width', async () => {
    const t = await boot();
    t.win.innerWidth = 768;
    t.se.open(t.el('a'));
    await tick(10);
    t.se.setScope('max');
    edit(t, 'padding', '20');
    await tick(10);
    expect(t.el('a').style.padding).toBe('');
    expect(scopedCSS(t)).toContain('@media (max-width: 767px) { [data-devtool-oid=');
    expect(t.se.getChanges()[0].scope).toBe('@media (max-width: 767px)');
  });
});

describe('Inspect: resizing a padded content-box element', () => {
  it('sizes the visible box: the readout shows it, and the width sent leaves out padding', async () => {
    const t = await boot();
    t.el('a').style.padding = '10px';
    t.el('a').style.boxSizing = 'content-box';
    t.se.open(t.el('a'));
    await tick(10);
    const h = t.handle('se');
    const ev = (type, x, y) => new t.win.MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y });
    h.dispatchEvent(ev('pointerdown', 220, 100));
    t.win.document.dispatchEvent(ev('pointermove', 261, 119));
    expect(t.root.querySelector('[data-transform-readout]').textContent).toBe('240 × 100');
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 261, clientY: 119 }));
    const edits = rt.sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'design_edit');
    expect(edits.at(-1).data.deltas).toEqual({ width: '220px', height: '80px' });
  });
});
