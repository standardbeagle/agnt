// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// Inspect = style editor + quick-style palette + resize handles (transform.js).
// A press inside any of agnt's own surfaces is never "outside": it used to
// hide the palette, whose deselect closed the editor on the first click into
// one of its fields. Every selection path moves palette and handles; every
// deselect takes the handles away; a handle release is acked on the page.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadModules, moduleOrder , withLazyEditor} from './load-bundle.js';

// Booting the Inspect bundle in jsdom is slow on a runner busy with the full
// jsdom tier; the 5s default timed out there.
vi.setConfig({ testTimeout: 30000 });

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const PAGE = `<!doctype html><html><head><style>:root { --space-5: 20px; } @media (min-width: 1px) { #b.card { padding: 6px; } } @media (max-width: 767px) { .card { padding: 2px; } } .card { padding: 4px; box-sizing: border-box; --card-pad: 3px; } .card:hover { padding: 9px; }</style></head><body>
  <div class="card" id="a" style="width: 200px; height: 80px">A</div>
  <div class="card" id="b" style="width: 120px; height: 40px">B</div>
  <a id="cta" href="#" style="display: inline-block; padding: 8px 12px; background-color: rgb(184, 190, 200); color: rgb(255, 255, 255)">Book</a>
  <a id="plain" href="#">Read more</a>
  <h1 id="h" style="font-size: 50px; line-height: 55px">Headline</h1>
  <div id="row" style="display: flex; gap: 8px"><span>1</span><span>2</span></div>
</body></html>`;

const MODULES = new Set(['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom', 'toast',
  'palette', 'style-editor-loader', 'style-editor', 'override-store', 'transform']);

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function boot() {
  rt = loadModules(withLazyEditor(moduleOrder()).filter((n) => MODULES.has(n)), {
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
    t.el('a').style.fontWeight = '700';
    t.se.open(t.el('a'));
    await tick(10);
    expect(t.se.isOpen()).toBe(true);
    expect(t.palette.getState().active).toBe(true);
    expect(t.transform.isVisible()).toBe(true);

    const section = t.panel().querySelector('[data-section="Typography"]');
    const header = section.firstElementChild;
    expect(header.getAttribute('aria-expanded')).toBe('false');
    press(t.win, header);
    const field = section.querySelector('[data-property-control="font-weight"] input[type=number]');
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(field).not.toBeNull();
    expect(field.closest('[data-defaults]')).toBeNull();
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

  it('deselecting a detached element closes the editor', async () => {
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
    // With Inspect open the resize waits in the Attach queue, like a style
    // edit: nothing goes to the AI on release.
    expect(sent('design_edit')).toHaveLength(0);
    const q = t.se.getChanges().map((c) => [c.property, c.current, c.resize]);
    expect(q).toEqual([['width', '240px', 'resize'], ['height', '100px', 'resize']]);
    expect(t.panel().querySelector('#__devtool-style-attach-btn').textContent).toBe('Attach Changes (2)');
  });

  // Without Inspect (a scripted caller selects the element for the handles
  // alone) a release still goes straight to the AI and says what became of it.
  it('says on the page what became of the edit', async () => {
    const t = await boot();
    t.transform.select(t.el('a'));
    await tick(10);
    for (const [status, want] of [
      ['logged', 'No AI session is attached'],
      ['delivered', 'Sent to your AI'],
      ['failed', 'not sent'],
    ]) {
      await drag(t, 41, 19);
      release(t, 261, 119);
      expect(sent('design_edit').at(-1).data.computedAfter.boxSizing).toBe('border-box');
      const id = sent('design_edit').at(-1).data.client_id;
      serverFrame({ type: 'panel_ack', client_id: id, status, error: status === 'failed' ? 'refused' : undefined });
      await tick(10);
      expect(toasts(t).join('\n')).toContain(want);
    }
  });

  it('a release with the socket down is a visible failure', async () => {
    const t = await boot();
    t.transform.select(t.el('a'));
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
    press(t.win, t.panel().querySelector('[data-review-send]'));
    expect(attached).toHaveLength(1);
    expect(attached[0].data.changes.map((c) => c.property)).toEqual(['padding']);
    expect(t.se.getChanges()).toEqual([]);
    edit(t, 'padding', '24');
    await tick(10);
    press(t.win, t.panel().querySelector('#__devtool-style-attach-btn'));
    press(t.win, t.panel().querySelector('[data-review-send]'));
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
    expect(ctl('padding').value).toBe('8 12'); // padding: 8px 12px, kept as written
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
    expect(ch.source).toMatchObject({ selector: '.card', value: '4px', sheet: 'a <style> block in the page (occurrence 2 of .card in that block)', media: '' });
    const vars = t.se.discoverCSSVariables(t.el('a')).map((v) => v.name);
    if (vars.includes('--space-5')) expect(ch.token).toBe('--space-5');
  });

  it('a base edit names the base rule even where a matching @media rule wins', async () => {
    const t = await boot();
    const src = t.se.authoredSource(t.el('b'), 'padding', '');
    // The @media winner is reported as "overridden at", not as the rule the base edit replaces.
    expect(src).toMatchObject({ selector: '.card', value: '4px', media: '' });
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
    press(t.win, t.panel().querySelector('[data-review-send]'));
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
  it('shows normal as the line-height placeholder', async () => {
    const t = await boot();
    t.el('h').style.lineHeight = 'normal';
    t.se.open(t.el('h'));
    await tick(10);
    const input = t.root.querySelector('[data-palette-ctl="line-height"] input');
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('normal');
    expect(input.style.width).toBe('8ch');
    const size = t.root.querySelector('[data-palette-ctl="font-size"] input');
    expect(size.style.width).toBe('6ch');
    const width = field => parseFloat(t.win.getComputedStyle(field).width);
    expect(width(input)).toBeGreaterThan(width(size));
    size.value = '123.456';
    size.dispatchEvent(new t.win.Event('input', { bubbles: true }));
    expect(size.style.width).toBe('9ch');
    expect(width(size)).toBeGreaterThan(width(input));
  });

  it('every palette control says what it is, and a px line height shows as its ratio', async () => {
    const t = await boot();
    t.se.open(t.el('h'));
    await tick(10);
    const pal = t.root.querySelector('#__devtool-palette');
    const type = pal.querySelector('[data-palette-group="Type"]');
    expect([...type.querySelectorAll('[data-palette-ctl]')].map(c => c.dataset.paletteCtl))
      .toEqual(['font-size', 'font-weight-bold', 'font-style-italic', 'color', 'line-height']);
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
    scopeChoices(t).querySelector('[value=":hover"]').click();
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
    const q = Object.fromEntries(t.se.getChanges().map((c) => [c.property, c.current]));
    expect(q).toEqual({ width: '220px', height: '80px' });
  });
});

describe('Inspect: the palette keeps off the element', () => {
  it('keeps a dragged palette pinned through scroll and resize until a grip double-click', async () => {
    const t = await boot();
    t.palette.show(t.el('b'));
    const pal = t.root.querySelector('#__devtool-palette');
    const grip = pal.querySelector('.__devtool-palette-handle');
    const mouse = (el, type, x, y) => el.dispatchEvent(new t.win.MouseEvent(type,
      { bubbles: true, composed: true, clientX: x, clientY: y }));
    mouse(grip, 'mousedown', 10, 10);
    mouse(t.win.document, 'mousemove', 90, 120);
    mouse(t.win.document, 'mouseup', 90, 120);
    const position = () => [pal.style.left, pal.style.top];
    expect(position()).toEqual(['80px', '110px']);
    for (const type of ['scroll', 'resize']) {
      t.win.dispatchEvent(new t.win.Event(type));
      await tick(10);
      expect(position()).toEqual(['80px', '110px']);
    }
    mouse(grip, 'dblclick', 90, 120);
    expect(position()).not.toEqual(['80px', '110px']);
  });

  it('when right, below and above are taken, it goes left of a tall element at the right edge', async () => {
    const t = await boot();
    t.win.innerWidth = 1280;
    t.win.innerHeight = 800;
    const el = t.el('b');
    const r = { left: 900, top: 20, width: 300, height: 760, right: 1200, bottom: 780, x: 900, y: 20 };
    el.getBoundingClientRect = () => r;
    t.palette.show(el);
    await tick(10);
    const pal = t.root.querySelector('#__devtool-palette');
    const x = parseFloat(pal.style.left), y = parseFloat(pal.style.top);
    expect(x + 288).toBeLessThanOrEqual(r.left - 12);
    expect(y).toBeGreaterThanOrEqual(0);
  });
});

describe('Inspect: round-2 fixes', () => {
  const palEdit = (t, id, value) => {
    const input = t.root.querySelector(`#__devtool-palette [data-palette-ctl="${id}"] input`);
    input.value = value;
    input.dispatchEvent(new t.win.Event('input', { bubbles: true }));
  };
  const reselectTo = async (t, id) => {
    press(t.win, [...t.panel().querySelectorAll('button')].find((b) => b.title === 'Re-select element'));
    await tick(10);
    t.win.document.elementFromPoint = () => t.el(id);
    const overlay = t.root.querySelector('#__devtool-style-overlay');
    overlay.dispatchEvent(new t.win.MouseEvent('mousemove', { bubbles: true, composed: true, clientX: 310, clientY: 210 }));
    await tick(10);
    press(t.win, overlay);
    await tick(10);
  };

  it('an edit in the panel shows in the palette: an rgb() colour and a numeric bold weight', async () => {
    const t = await boot();
    t.se.open(t.el('h'));
    await tick(10);
    t.win.document.dispatchEvent(new t.win.CustomEvent('devtool:design-state', { detail: { source: 'panel', kind: 'edit', change: { property: 'color', value: 'rgb(27, 42, 74)' } } }));
    t.win.document.dispatchEvent(new t.win.CustomEvent('devtool:design-state', { detail: { source: 'panel', kind: 'edit', change: { property: 'font-weight', value: '600' } } }));
    await tick(10);
    const pal = t.root.querySelector('#__devtool-palette');
    expect(pal.querySelector('[data-palette-ctl="color"] input').value).toBe('#1b2a4a');
    const bold = pal.querySelector('[data-palette-ctl="font-weight-bold"] button');
    expect(bold.style.color).not.toBe('');
    expect(t.el('h').style.fontWeight).toBe('600');
    // Bold reads as on at 600: a press turns it off (normal), not on.
    bold.click();
    expect(t.el('h').style.fontWeight).toBe('normal');
  });

  it('moving to another element attaches the changes not yet attached', async () => {
    const t = await boot();
    const attached = [];
    t.win.__devtool_indicator = { addAttachment: (type, data) => attached.push(data) };
    t.se.open(t.el('a'));
    await tick(10);
    palEdit(t, 'padding', '20');
    await tick(10);
    await reselectTo(t, 'b');
    expect(attached).toHaveLength(1);
    expect(attached[0].element.id).toBe('a');
    expect(attached[0].changes.map((c) => c.property)).toEqual(['padding']);
    expect(t.se.getChanges()).toEqual([]);
  });

  it('closing attaches the changes not yet attached', async () => {
    const t = await boot();
    const attached = [];
    t.win.__devtool_indicator = { addAttachment: (type, data) => attached.push(data) };
    t.se.open(t.el('a'));
    await tick(10);
    palEdit(t, 'padding', '20');
    await tick(10);
    t.se.close();
    expect(attached).toHaveLength(1);
  });

  it('Reset All clears hover and breakpoint edits and puts back a pre-existing inline value', async () => {
    const t = await boot();
    t.el('a').style.opacity = '0.9';
    t.se.open(t.el('a'));
    await tick(10);
    palEdit(t, 'opacity', '0.5');
    t.se.setScope(':hover');
    palEdit(t, 'padding', '30');
    await tick(10);
    const css = () => (t.win.document.getElementById('__devtool_scoped_edits') || {}).textContent || '';
    expect(css()).toContain('padding: 30px');
    const reset = [...t.panel().querySelectorAll('button')].find((b) => b.textContent === 'Reset All');
    press(t.win, reset);
    expect(css()).not.toContain('padding');
    expect(t.el('a').style.opacity).toBe('0.9');
    expect(t.se.getChanges()).toEqual([]);
  });

  it('setting the value an element already shows is not a change', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const row = t.panel().querySelector('[data-property-control="width"] input[type=number]');
    expect(row).not.toBeNull();
    row.value = '200';
    row.dispatchEvent(new t.win.Event('input', { bubbles: true }));
    row.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    await tick(80);
    expect(t.se.getChanges()).toEqual([]);
  });

  it('a plain wheel over a numeric label scrolls; Alt+wheel scrubs', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const lab = [...t.panel().querySelectorAll('[data-property-row="width"] span, [data-property-row="width"] label')].find((n) => n.textContent.trim() === 'width');
    expect(lab).toBeTruthy();
    lab.dispatchEvent(new t.win.WheelEvent('wheel', { deltaY: -1, bubbles: true, cancelable: true }));
    await tick(300);
    expect(t.el('a').style.width).toBe('200px');
    lab.dispatchEvent(new t.win.WheelEvent('wheel', { deltaY: -1, altKey: true, bubbles: true, cancelable: true }));
    await tick(300);
    expect(t.el('a').style.width).not.toBe('200px');
  });

  it('handles follow the box after an edit changes its size', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const el = t.el('a');
    el.getBoundingClientRect = () => ({ left: 20, top: 20, width: 260, height: 120, right: 280, bottom: 140, x: 20, y: 20 });
    palEdit(t, 'padding', '30');
    await tick(20);
    const se = t.handle('se');
    expect(parseFloat(se.style.left)).toBe(280 - 5);
    expect(parseFloat(se.style.top)).toBe(140 - 5);
  });

  it('cancelling Delete leaves the element, queue and history alone', async () => {
    const t = await boot();
    t.se.open(t.el('b'));
    await tick(10);
    const ctl = t.root.querySelector('#__devtool-palette [data-palette-ctl="delete"]');
    const del = ctl.querySelector('button');
    const before = t.el('b').outerHTML;
    press(t.win, del);
    expect(del.textContent).toBe('Delete?');
    press(t.win, [...ctl.querySelectorAll('button')].find((b) => b.textContent === 'Cancel'));
    expect(del.querySelector('svg')).toBeTruthy();
    expect(del.getAttribute('aria-label')).toBe('Delete element');
    expect(t.el('b').outerHTML).toBe(before);
    expect(t.se.getChanges()).toEqual([]);
    expect(t.se._historyLength()).toBe(0);
    expect(sent('design_edit')).toHaveLength(0);
  });
});

describe('Inspect: authored source for states, and when none exists', () => {
  it('a hover edit names the :hover rule; the base lookup skips it', async () => {
    const t = await boot();
    expect(t.se.authoredSource(t.el('a'), 'padding', '', ':hover')).toMatchObject({ selector: '.card:hover', value: '9px' });
    expect(t.se.authoredSource(t.el('a'), 'padding', '')).toMatchObject({ selector: '.card', value: '4px' });
  });

  it('a hover edit with no :hover rule names the base rule and marks it', async () => {
    const t = await boot();
    const src = t.se.authoredSource(t.el('a'), 'opacity', '', ':hover');
    expect(src).toMatchObject({ selector: '', none: true });
    const w = t.se.authoredSource(t.el('b'), 'padding', '', ':active');
    expect(w).toMatchObject({ selector: '.card', base: true, media: '' });
  });

  it('a property no rule sets is reported as such', async () => {
    const t = await boot();
    expect(t.se.authoredSource(t.el('a'), 'letter-spacing', '')).toEqual({ selector: '', none: true });
  });
});

describe('Inspect: the page\'s own breakpoints', () => {
  it('the scope picker offers the widths the page\'s stylesheets use, and edits land in that @media', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const opts = [...scopeChoices(t).querySelectorAll('[data-scope-choice]')].map((o) => o.value);
    expect(opts).toContain('mq:(max-width: 767px)');
    expect(opts).toContain('mq:(min-width: 1px)');
    t.win.matchMedia = query => ({ matches: query === '(max-width: 767px)' && t.win.innerWidth <= 767 });
    t.se.setScope('mq:(max-width: 767px)');
    const note = t.panel().querySelector('#__devtool-style-scope-note');
    expect(note.textContent).toContain('responsive mode');
    t.win.innerWidth = 640;
    t.win.dispatchEvent(new t.win.Event('resize'));
    expect(note.textContent).toContain('Showing now at 640px.');
    expect(note.textContent).not.toContain('responsive mode');
    expect(t.se.editScopeLabel()).toBe('@media (max-width: 767px)');
  });
});

describe('Inspect: layout controls for flex containers', () => {
  it('a flex container gets direction, an alignment pad and gap; a pad cell sets both axes', async () => {
    const t = await boot();
    t.se.open(t.el('row'));
    await tick(10);
    const pal = t.root.querySelector('#__devtool-palette');
    expect(pal.querySelector('[data-palette-ctl="flex-direction"] select')).not.toBeNull();
    expect(pal.querySelector('[data-palette-ctl="gap"] input').value).toBe('8');
    const trigger = pal.querySelector('[data-align-trigger]');
    expect(trigger.style.width).toBe('28px');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    trigger.click();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const cells = pal.querySelectorAll('[data-palette-ctl="align-pad"] button[data-row]');
    expect(cells[0].style.height).toBe('28px');
    expect(cells).toHaveLength(9);
    cells[5].click(); // middle row, right column
    expect(t.el('row').style.justifyContent).toBe('flex-end');
    expect(t.el('row').style.alignItems).toBe('center');
    expect(cells[5].getAttribute('aria-pressed')).toBe('true');
    expect(t.se.getChanges().map((c) => c.property).sort()).toEqual(['align-items', 'justify-content']);
  });

  it('a block without flex or grid has no layout controls', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    expect(t.root.querySelector('#__devtool-palette [data-palette-ctl="align-pad"]')).toBeNull();
  });
});

describe('Inspect: undoing a resize', () => {
  it('Ctrl+Z after a queued resize puts the preview back and takes it out of the queue; nothing is sent', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const h = t.handle('se');
    const ev = (type, x, y) => new t.win.MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y });
    h.dispatchEvent(ev('pointerdown', 220, 100));
    t.win.document.dispatchEvent(ev('pointermove', 261, 119));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 261, clientY: 119 }));
    const edits = () => rt.sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'design_edit');
    const css = () => (t.win.document.getElementById('__devtool_overrides') || {}).textContent || '';
    expect(css()).toContain('width: 240px');
    expect(t.se.getChanges()).toHaveLength(2);
    t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(css()).not.toContain('width: 240px');
    expect(t.se.getChanges()).toEqual([]);
    expect(edits()).toHaveLength(0);
  });

  it('without Inspect, Ctrl+Z is not Inspect\'s: a scripted resize was sent and stays sent', async () => {
    const t = await boot();
    t.transform.select(t.el('a'));
    await tick(10);
    const h = t.handle('se');
    const ev = (type, x, y) => new t.win.MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y });
    h.dispatchEvent(ev('pointerdown', 220, 100));
    t.win.document.dispatchEvent(ev('pointermove', 261, 119));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 261, clientY: 119 }));
    const edits = () => rt.sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'design_edit');
    expect(edits()).toHaveLength(1);
    const css = () => (t.win.document.getElementById('__devtool_overrides') || {}).textContent || '';
    expect(css()).toContain('width: 240px');
    t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(edits()).toHaveLength(1);
  });
});

describe('Inspect: round-3 fixes', () => {
  const palEdit = (t, id, value) => {
    const input = t.root.querySelector(`#__devtool-palette [data-palette-ctl="${id}"] input`);
    input.value = value;
    input.dispatchEvent(new t.win.Event('input', { bubbles: true }));
  };
  const attach = (t) => {
    press(t.win, t.panel().querySelector('#__devtool-style-attach-btn'));
    press(t.win, t.panel().querySelector('[data-review-send]'));
  };
  const ctrlZ = (t) => t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
  const toasts = (t) => [...t.root.querySelectorAll('#__devtool-toast-container > *')].map((n) => n.textContent).join('\n');

  it('a second edit after Attach still names the page rule, not agnt\'s own inline preview', async () => {
    const t = await boot();
    const attached = [];
    t.win.__devtool_indicator = { addAttachment: (type, data) => attached.push(data) };
    t.se.open(t.el('a'));
    await tick(10);
    palEdit(t, 'padding', '20');
    await tick(10);
    attach(t);
    await tick(900);
    palEdit(t, 'padding', '24');
    await tick(10);
    const [ch] = t.se.getChanges();
    expect(ch.original).toBe('20px');
    expect(ch.source).toMatchObject({ selector: '.card', value: '4px' });
  });

  it('undoing an attached change warns that the attachment still carries it', async () => {
    const t = await boot();
    t.win.__devtool_indicator = { addAttachment: () => {} };
    t.se.open(t.el('a'));
    await tick(10);
    palEdit(t, 'padding', '20');
    await tick(10);
    attach(t);
    ctrlZ(t);
    expect(t.el('a').style.padding).toBe('');
    expect(toasts(t)).toContain('already attached');
  });

  it('a second move adds to the first instead of jumping back', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const ev = (type, x, y) => new t.win.MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y });
    const grip = () => t.handle('move');
    const el = t.el('a');
    // First move: +40, +0 (rect does not move in jsdom; the preview does).
    grip().dispatchEvent(ev('pointerdown', 120, 60));
    t.win.document.dispatchEvent(ev('pointermove', 160, 60));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 160, clientY: 60 }));
    const move = () => (t.se.getChanges().find((c) => c.property === 'transform') || {}).current;
    expect(move()).toBe('translate(40px, 0px)');
    // The browser would now show the element 40px right.
    el.getBoundingClientRect = () => ({ left: 60, top: 20, width: 200, height: 80, right: 260, bottom: 100, x: 60, y: 20 });
    grip().dispatchEvent(ev('pointerdown', 160, 60));
    t.win.document.dispatchEvent(ev('pointermove', 180, 60));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 180, clientY: 60 }));
    expect(move()).toBe('translate(60px, 0px)');
    // One queued change for the move, its original the position before both.
    const ch = t.se.getChanges().filter((c) => c.property === 'transform');
    expect(ch).toHaveLength(1);
    expect(ch[0].original).toBe('none');
    expect(ch[0].resize).toBe('move');
  });

  it('rem values keep two decimals', async () => {
    const t = await boot();
    let out = '';
    const ctl = t.se.renderControl('padding-top', '1.25rem', (v) => { out = v; });
    const num = ctl.querySelector('input[type=number]');
    expect(num.step).toBe('0.05');
    num.value = '1.35';
    num.dispatchEvent(new t.win.Event('input', { bubbles: true }));
    num.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    await tick(80);
    expect(out).toBe('1.35rem');
  });

  it('Layout lists display and size before position, not alphabetically', async () => {
    const t = await boot();
    const el = t.el('row');
    el.style.position = 'relative';
    el.style.width = '300px';
    const styles = t.se.extractComputedStyles(el).filter((e) => e.category === 'Layout').map((e) => e.property);
    expect(styles.indexOf('display')).toBe(0);
    expect(styles.indexOf('width')).toBeGreaterThan(-1);
    expect(styles.indexOf('width')).toBeLessThan(styles.indexOf('position'));
  });

  it('the panel title names the element by tag and class', async () => {
    const t = await boot();
    t.se.open(t.el('cta'));
    await tick(10);
    expect(t.panel().textContent).toContain('a#cta');
  });

  it('a token is offered for the property its name fits, not for any 20px', async () => {
    const t = await boot();
    t.el('a').style.setProperty('--space-5', '20px');
    expect(t.se.tokenFor(t.el('a'), '20px', 'padding')).toBe('--space-5');
    expect(t.se.tokenFor(t.el('a'), '20px', 'font-size')).toBe('');
  });

  it('keeps tied token names and the full count on the queued change', async () => {
    const t = await boot();
    const el = t.el('a');
    el.style.setProperty('--font-base', '21px');
    for (let i = 1; i <= 6; i++) el.style.setProperty('--space-' + i, '21px');
    t.se.open(el);
    t.se.editProperty('padding', '21px');
    expect(t.se.attachChanges().changes[0].token).toEqual({
      names: ['--space-1', '--space-2', '--space-3', '--space-4', '--space-5', '--space-6'], count: 6,
      definitions: Array(6).fill({value:'21px',selector:'#a',sheet:'inline style'})
    });
  });

  it('a breakpoint edit names the rule inside that @media', async () => {
    const t = await boot();
    const src = t.se.authoredSource(t.el('a'), 'padding', '', '@media (max-width: 767px)');
    expect(src).toMatchObject({ selector: '.card', value: '2px' });
    expect(src.base).toBeUndefined();
  });

  it('forcing hover shows the page\'s own :hover style first', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.se.setScope(':hover');
    const forced = t.win.document.getElementById('__devtool_forced_state');
    expect(forced && forced.textContent).toContain('padding: 9px !important');
  });
});

describe('Inspect: token menus and the scope badge', () => {
  it('a padding row offers the spacing tokens, and picking one applies var(--token)', async () => {
    const t = await boot();
    t.el('a').style.setProperty('--space-5', '20px');
    t.el('a').style.setProperty('--ink-x', '#123456');
    t.se.open(t.el('a'));
    await tick(10);
    const sel = t.panel().querySelector('select[data-token-for="padding-top"]');
    expect(sel).not.toBeNull();
    const opts = [...sel.options].map((o) => o.value);
    expect(opts).toContain('var(--space-5)');
    expect(opts).not.toContain('var(--ink-x)');
    sel.value = 'var(--space-5)';
    sel.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    expect(t.el('a').style.paddingTop).toBe('var(--space-5)');
  });

  it('the palette says when edits go to a state', async () => {
    const t = await boot();
    t.se.open(t.el('cta'));
    await tick(10);
    t.se.setScope(':hover');
    const b = t.root.querySelector('#__devtool-palette [data-palette-scope]');
    expect(b && b.textContent).toBe('Editing :hover');
    t.se.setScope('base');
    expect(t.root.querySelector('#__devtool-palette [data-palette-scope]')).toBeNull();
  });

  it('Reset All also drops a resize preview on the element', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const ev = (type, x, y) => new t.win.MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y });
    t.handle('se').dispatchEvent(ev('pointerdown', 220, 100));
    t.win.document.dispatchEvent(ev('pointermove', 261, 119));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 261, clientY: 119 }));
    const css = () => (t.win.document.getElementById('__devtool_overrides') || {}).textContent || '';
    expect(css()).toContain('width: 240px');
    press(t.win, [...t.panel().querySelectorAll('button')].find((b) => b.textContent === 'Reset All'));
    expect(css()).not.toContain('width');
  });
});

describe('Inspect: CSS nesting', () => {
  it('a style rule that carries a (nesting) cssRules list is still scanned for variables', async () => {
    const t = await boot();
    const proto = t.win.CSSStyleRule && t.win.CSSStyleRule.prototype;
    if (!proto) throw new Error('premise broken: jsdom has no CSSStyleRule');
    // What Chrome does with CSS nesting: every style rule has a cssRules list.
    Object.defineProperty(proto, 'cssRules', { configurable: true, get() { return []; } });
    try {
      const v = t.se.discoverCSSVariables(t.el('a')).find((x) => x.name === '--card-pad');
      expect(v).toBeTruthy();
      expect(v.scopeSelector).not.toBe(':root');
    } finally {
      delete proto.cssRules;
    }
  });
});

describe('Inspect: round-4 fixes', () => {
  const ev = (t, type, x, y) => new t.win.MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y });
  const dragSE = (t) => {
    t.handle('se').dispatchEvent(ev(t, 'pointerdown', 220, 100));
    t.win.document.dispatchEvent(ev(t, 'pointermove', 261, 119));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 261, clientY: 119 }));
  };
  const sentEdits = () => rt.sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'design_edit').map((m) => m.data);
  const scoped = (t) => (t.win.document.getElementById('__devtool_scoped_edits') || {}).textContent || '';

  it('a row reset in Hover clears the hover edit, not the base style', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.se.setScope(':hover');
    const input = t.root.querySelector('#__devtool-palette [data-palette-ctl="padding"] input');
    input.value = '30';
    input.dispatchEvent(new t.win.Event('input', { bubbles: true }));
    await tick(10);
    expect(scoped(t)).toContain('padding: 30px');
    t.el('a').style.setProperty('opacity', '0.8'); // the page's own inline value, not agnt's
    const reset = t.panel().querySelector('[data-property-row="padding"] button[title="Reset to original"]');
    expect(reset).not.toBeNull();
    reset.click();
    expect(scoped(t)).not.toContain('padding: 30px');
    expect(t.se.getChanges()).toEqual([]);
    expect(t.el('a').style.opacity).toBe('0.8');
  });

  it('em is the element\'s font size and % the parent\'s width when switching units', async () => {
    const t = await boot();
    t.el('h').getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 55, right: 400, bottom: 55 });
    t.se.open(t.el('h'));
    await tick(10);
    const ctl = t.se.renderControl('padding-left', '25px', () => {});
    const unit = ctl.querySelector('select');
    const num = ctl.querySelector('input[type=number]');
    unit.value = 'em';
    unit.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    expect(num.value).toBe('0.5'); // 25px / 50px font size
  });

  it('a hex typed into a colour field is sent as hex', async () => {
    const t = await boot();
    let out = '';
    const ctl = t.se.renderControl('color', 'rgb(1, 2, 3)', (v) => { out = v; });
    const hex = ctl.querySelector('input[type=text]');
    hex.value = '#1B2A4A';
    hex.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(out).toBe('#1b2a4a');
  });

  it('a source rule that styles other elements says how many', async () => {
    const t = await boot();
    const src = t.se.authoredSource(t.el('a'), 'padding', '');
    expect(src.selector).toBe('.card');
    expect(src.shared).toBe(1); // #b.card too
  });

  it('undoing a first move takes the transform off the page and out of the queue', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.handle('move').dispatchEvent(ev(t, 'pointerdown', 120, 60));
    t.win.document.dispatchEvent(ev(t, 'pointermove', 160, 60));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 160, clientY: 60 }));
    const css = () => (t.win.document.getElementById('__devtool_overrides') || {}).textContent || '';
    expect(css()).toContain('translate(40px, 0px)');
    t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(css()).not.toContain('translate');
    expect(t.se.getChanges()).toEqual([]);
    expect(sentEdits()).toHaveLength(0);
  });

  it('a resize while editing a width goes into that @media rule', async () => {
    const t = await boot();
    t.win.innerWidth = 768;
    t.se.open(t.el('a'));
    await tick(10);
    t.se.setScope('max');
    dragSE(t);
    expect(scoped(t)).toContain('@media (max-width: 767px)');
    expect(scoped(t)).toContain('width: 240px');
    const w = t.se.getChanges().find((c) => c.property === 'width');
    expect(w.scope).toBe('@media (max-width: 767px)');
    expect(sentEdits()).toHaveLength(0);
  });

  it('Reset All after a queued resize puts the size back and empties the queue; nothing is sent', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    dragSE(t);
    const css = () => (t.win.document.getElementById('__devtool_overrides') || {}).textContent || '';
    expect(css()).toContain('width: 240px');
    press(t.win, [...t.panel().querySelectorAll('button')].find((b) => b.textContent === 'Reset All'));
    expect(css()).not.toContain('width');
    expect(t.se.getChanges()).toEqual([]);
    expect(sentEdits()).toHaveLength(0);
  });

  it.each(['pointercancel', 'Escape', 'blur', 'Undo'])('restores the panel and resize preview on %s', async reason => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const panel = t.panel(), content = panel.querySelector('#__devtool-style-content');
    content.scrollTop = 67;
    const position = [panel.style.left, panel.style.top, panel.style.width];
    t.handle('se').dispatchEvent(ev(t, 'pointerdown', 220, 100));
    t.win.document.dispatchEvent(ev(t, 'pointermove', 260, 120));
    const strip = t.root.querySelector('[data-drag-strip]');
    expect(strip.querySelector('button').style.whiteSpace).toBe('nowrap');
    expect(strip.textContent).toContain('width 200px → 240px');
    expect(panel.style.visibility).toBe('hidden');
    t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown', {key:'Shift', bubbles:true}));
    expect(strip.isConnected).toBe(true);
    if (reason === 'Undo') strip.querySelector('button').click();
    if (reason === 'Escape') t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown', {key:reason, bubbles:true}));
    if (reason === 'blur') t.win.dispatchEvent(new t.win.Event('blur'));
    if (reason === 'pointercancel') t.win.document.dispatchEvent(ev(t, reason, 260, 120));
    expect(strip.isConnected).toBe(false);
    t.win.document.dispatchEvent(ev(t, 'pointerup', 260, 120));
    expect(t.panel()).toBe(panel);
    expect(panel.style.visibility).toBe('');
    expect(content.scrollTop).toBe(67);
    expect([panel.style.left, panel.style.top, panel.style.width]).toEqual(position);
    expect(t.se.getChanges()).toEqual([]);
    expect(t.win.document.getElementById('__devtool_overrides')?.textContent || '').not.toContain('240px');
  });

  it('isolates a replacement strip from delayed cleanup of the previous gesture', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    const cancel = vi.fn();
    const wide = {getBoundingClientRect: () => ({left:0,right:1024,top:0,bottom:768})};
    const old = t.se.dragStrip(wide, 'width 1024px', cancel);
    const current = t.se.dragStrip(t.el('b'), 'width 120px', vi.fn());
    old.end();
    await Promise.resolve();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(t.panel().style.visibility).toBe('hidden');
    expect(t.root.querySelector('[data-drag-strip]')).toBe(current.node);
    expect(t.root.textContent).not.toContain('No room for the live values');
    current.end();
    expect(t.panel().style.visibility).toBe('');
  });

  it('keeps the strip above a wide box and lets a captured pointer drop on Undo', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.panel().getBoundingClientRect = () => ({left:650,top:550,width:360});
    t.el('a').getBoundingClientRect = () => ({left:0,right:1024,top:200,bottom:720,width:1024,height:520});
    t.handle('e').dispatchEvent(ev(t, 'pointerdown', 1024, 300));
    t.win.document.dispatchEvent(ev(t, 'pointermove', 940, 300));
    const strip = t.root.querySelector('[data-drag-strip]');
    expect(strip.style.right).toBe('0px');
    expect(strip.style.maxHeight).toBe('200px');
    strip.querySelector('button').getBoundingClientRect = () => ({left:970,right:1024,top:150,bottom:182});
    t.handle('e').dispatchEvent(ev(t, 'pointerup', 992, 164));
    expect(strip.isConnected).toBe(false);
    expect(t.se.getChanges()).toEqual([]);
  });

  it('explains when neither end of the dock has room for Undo and the preview', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.el('a').getBoundingClientRect = () => ({left:0,right:1024,top:0,bottom:768,width:1024,height:768});
    t.handle('e').dispatchEvent(ev(t, 'pointerdown', 1024, 300));
    await tick(10);
    expect(t.root.querySelector('[data-drag-strip]')).toBeNull();
    expect(t.root.textContent).toContain('No room for the live values');
    expect(t.se.getChanges()).toEqual([]);
  });

  it('the palette steps aside during a drag; a frame outlines the selection', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const pal = t.root.querySelector('#__devtool-palette');
    t.handle('se').dispatchEvent(ev(t, 'pointerdown', 220, 100));
    expect(pal.style.opacity).toBe('0');
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 220, clientY: 100 }));
    expect(pal.style.opacity).toBe('');
    const frame = t.root.querySelector('[data-transform-frame]');
    expect(frame && frame.style.display).toBe('block');
  });

  it('padding gets one four-side row', async () => {
    const t = await boot();
    const rows = t.se.extractComputedStyles(t.el('cta')).filter((e) => e.category === 'Spacing').map((e) => e.property);
    expect(rows[0]).toBe('padding');
  });
});

it.each([['border-box','240px'],['content-box','206px']])('sends the CSS width and box for %s', async (box,width) => {
  const t = await boot();
  const el = t.el('a');
  el.style.cssText = 'box-sizing:'+box+';padding:16px;border:1px solid black';
  t.se.open(el);
  await tick(10);
  const ev = (type,x) => new t.win.MouseEvent(type,{bubbles:true,composed:true,clientX:x,clientY:100});
  t.handle('e').dispatchEvent(ev('pointerdown',220));
  t.win.document.dispatchEvent(ev('pointermove',261));
  t.win.document.dispatchEvent(ev('pointerup',261));
  expect(t.se.attachChanges().changes[0]).toMatchObject({property:'width',current:width,box});
});

it('uses exterior corners on small boxes and flips the offset away from the banner', async () => {
  const t = await boot();
  const a = t.el('a'), b = t.el('b');
  a.getBoundingClientRect = () => new t.win.DOMRect(0,0,400,80);
  b.getBoundingClientRect = () => new t.win.DOMRect(100,100,40,24);
  t.se.open(b);
  t.transform.select(b);
  expect(t.handle('w').style.display).toBe('none');
  expect(t.handle('nw').style.width).toBe('6px');
  expect(t.handle('nw').style.left).toBe('90px');
  expect(t.handle('move').style.top).toBe('134px');
  b.style.display = 'list-item';
  b.getBoundingClientRect = () => new t.win.DOMRect(100,200,120,60);
  t.transform.select(b);
  expect(t.handle('nw').style.width).toBe('6px');
  expect(t.handle('move').style.top).toBe('172px');
});

function scopeChoices(t) {
  t.panel().querySelector('[data-scope-picker]').click();
  return t.panel().querySelector('[data-target-popover]');
}

it('shows computed display values outside the quick choices', async () => {
  const t = await boot();
  const li = t.win.document.body.appendChild(t.win.document.createElement('li'));
  t.se.open(li);
  const field = () => t.root.querySelector('[data-palette-ctl=display] select');
  expect(field().value).toBe('list-item');
  t.se.editProperty('display','inline-flex');
  expect(field().value).toBe('inline-flex');
  t.se.editProperty('display','contents');
  expect(field().value).toBe('contents');
});

it('hides a floating palette throughout a sheet and restores it', async () => {
  const t = await boot();
  t.se.open(t.el('b'));
  const pal = t.root.querySelector('#__devtool-palette');
  expect(pal.hasAttribute('data-docked')).toBe(false);
  const sheet = t.panel().appendChild(t.win.document.createElement('div'));
  sheet.dataset.menuMode = 'sheet';
  await tick();
  expect(pal.style.display).toBe('none');
  const second = sheet.cloneNode();
  t.root.appendChild(second);
  sheet.dataset.menuMode = 'popover';
  await tick();
  expect(pal.style.display).toBe('none');
  second.remove();
  await tick();
  expect(pal.style.display).toBe('');
});

it.each(['track-size','grid-place-line'])('moves the offset grip clear of %s', async attr => {
  const t = await boot();
  t.se.open(t.el('b'));
  await tick(20);
  const overlay = t.win.document.createElement('div');
  overlay.dataset.gridOverlay = '1';
  t.root.appendChild(overlay);
  await tick(20);
  const badge = overlay.appendChild(t.win.document.createElement('span'));
  badge.setAttribute('data-' + attr, '');
  badge.getBoundingClientRect = () => new t.win.DOMRect(350,180,40,20);
  await tick(30);
  expect(t.handle('n').style.display).toBe('none');
  expect(t.handle('move').style.display).toBe('block');
  const top = parseFloat(t.handle('move').style.top);
  expect(top + 18 <= 180 || top >= 200).toBe(true);
  overlay.remove();
  await tick(30);
  expect(t.handle('move').style.top).toBe('172px');
  expect(t.handle('n').style.display).toBe('block');
});
