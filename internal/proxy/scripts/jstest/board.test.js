// @vitest-environment node
// board.js: the wireframe / hi-fi board model, its CSS output (real CSS grid
// and min-width breakpoints), the static HTML export, templates, the editor's
// structural edits, and the board_request save path.

import { afterEach, describe, expect, it } from 'vitest';
import { loadBundle } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

function boot() {
  rt = loadBundle({ before: (win) => { for (const l of ['log', 'warn', 'error']) win.console[l] = () => {}; win.fetch = () => new Promise(() => {}); } });
  expect(rt.errors.board).toBeUndefined();
  const B = rt.window.__devtool_board;
  expect(B).toBeTruthy();
  return B;
}

describe('board model', () => {
  it('sanitizes styles: allow-listed properties, no rule breakouts, no loads, no fixed positioning', () => {
    const B = boot();
    const { style, dropped } = B.sanitizeStyle({
      display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)', gap: 16,
      background: 'url(https://evil.test/x.png)', color: 'red;}body{display:none',
      position: 'fixed', behavior: 'x', fontFamily: '"Inter", sans-serif',
    });
    expect(style).toEqual({ display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)', gap: '16', fontFamily: '"Inter", sans-serif' });
    expect(dropped.sort()).toEqual(['background', 'behavior', 'color', 'position'].sort());
    // Near miss: position relative/absolute stay.
    expect(B.sanitizeStyle({ position: 'relative' }).style).toEqual({ position: 'relative' });
  });

  it('validate reports problems; normalize repairs them so a hand-written board still opens', () => {
    const B = boot();
    const bad = { version: 1, root: { id: 'a', kind: 'frame', children: [
      { id: 'a', kind: 'stencil', stencil: 'nope' },
      { id: 'b', kind: 'text', text: 'hi', children: [] },
      { id: 'c', kind: 'stencil', stencil: 'button', style: { color: 'url(x)' } },
    ] } };
    const errs = B.validate(bad).join('\n');
    expect(errs).toMatch(/unknown stencil "nope"/);
    expect(errs).toMatch(/duplicate id a/);
    expect(errs).toMatch(/only frames have children/);
    expect(errs).toMatch(/unsupported style color/);

    const fixed = B.normalize(bad);
    expect(B.validate(fixed)).toEqual([]);
    const ids = [];
    (function w(n) { ids.push(n.id); (n.children || []).forEach(w); })(fixed.root);
    expect(new Set(ids).size).toBe(ids.length);
    expect(fixed.root.children[0]).toMatchObject({ kind: 'text', text: 'nope' });
    expect(fixed.root.children[1].children).toBeUndefined();
    expect(fixed.root.children[2].style).toEqual({});
    expect(fixed.fidelity).toBe('wireframe');
    expect(fixed.breakpoints.map((b) => b.id)).toEqual(['base', 'tablet', 'desktop']);
  });

  it('every template builds a valid board that renders every node', () => {
    const B = boot();
    for (const id of Object.keys(B.TEMPLATES)) {
      const doc = B.template(id);
      expect(B.validate(doc), id).toEqual([]);
      const r = B.render(doc, 'media');
      let count = 0;
      (function w(n) { count++; (n.children || []).forEach(w); })(doc.root);
      expect(Object.keys(r.ids).length, id).toBe(count);
    }
  });

  it('every stencil renders, with text set by textContent, never as markup', () => {
    const B = boot();
    for (const id of Object.keys(B.STENCILS)) {
      const n = B.stencil(id, { text: '<img src=x onerror=alert(1)>' });
      const doc = B.create();
      doc.root.children.push(n);
      const r = B.render(doc, 'media');
      expect(r.ids[n.id], id).toBeTruthy();
      expect(r.root.querySelector('img'), id).toBeNull();
    }
  });
});

describe('board CSS', () => {
  it('styles the root node, which is the .agb element itself, at every breakpoint', () => {
    const B = boot();
    const doc = B.template('dashboard');
    const root = doc.root;
    expect(root.at && root.at.desktop && root.at.desktop.gridTemplateColumns).toBeTruthy();
    const r = B.render(doc, 'media');
    const doc2 = rt.window.document;
    doc2.head.appendChild(r.style);
    doc2.body.appendChild(r.root);
    try {
      // jsdom applies the base rule (it ignores @media): the root must match.
      expect(r.root.matches(`.agb[data-b="${root.id}"]`)).toBe(true);
      expect(rt.window.getComputedStyle(r.root).display).toBe(root.style.display);
      expect(r.style.textContent).toMatch(new RegExp(`@media[^{]*\\{[^}]*\\.agb\\[data-b="${root.id}"\\]`));
    } finally { r.root.remove(); r.style.remove(); }
  });

  it('compiles grid containers and spans to real CSS, and breakpoints to min-width queries', () => {
    const B = boot();
    const doc = B.create();
    const grid = B.container('grid', { style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '16px' },
      at: { desktop: { gridTemplateColumns: 'repeat(12, 1fr)' } } });
    const card = B.stencil('card', { style: { gridColumn: 'span 2' }, at: { desktop: { gridColumn: 'span 4' } } });
    grid.children.push(card);
    doc.root.children.push(grid);

    const media = B.compileCSS(doc, 'media');
    expect(media).toContain(`.agb [data-b="${grid.id}"]{display:grid;grid-template-columns:repeat(4, 1fr);gap:16px;}`);
    expect(media).toContain(`.agb [data-b="${card.id}"]{grid-column:span 2;}`);
    expect(media).toMatch(new RegExp(`@media \\(min-width: 1024px\\)\\{[^}]*\\[data-b="${grid.id}"\\]\\{grid-template-columns:repeat\\(12, 1fr\\);\\}`));
    expect(media).not.toContain('@container');

    // The editor uses container queries on the board frame, same thresholds.
    const editor = B.compileCSS(doc, 'container');
    expect(editor).toContain('@container board (min-width: 1024px)');
    expect(editor).not.toContain('@media');
  });

  it('switches theme with fidelity and carries tokens as custom properties', () => {
    const B = boot();
    const doc = B.create({ tokens: { 'color.primary': '#ff0066' } });
    expect(B.compileCSS(doc, 'media')).toContain('.agb.wf .s-button');
    doc.fidelity = 'hifi';
    const css = B.compileCSS(doc, 'media');
    expect(css).toContain('.agb.hifi .s-button');
    expect(css).toContain('--b-color-primary:#ff0066;');
    expect(B.render(doc).root.classList.contains('hifi')).toBe(true);
  });

  it('toHTML is a standalone page with the board markup and @media CSS', () => {
    const B = boot();
    const doc = B.template('pricing');
    const html = B.toHTML(doc);
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain('<title>Pricing</title>');
    expect(html).toContain('<meta name="viewport"');
    expect(html).toContain('@media (min-width: 768px)');
    expect(html).toContain('class="agb wf"');
    expect(html).toContain('Choose Pro');
  });

  it('escapes the board name in the exported title', () => {
    const B = boot();
    const html = B.toHTML(B.create({ name: '</title><script>x()</script>' }));
    expect(html).not.toContain('<script>x()');
  });
});

describe('board editor', () => {
  it('inserts into the selected container, reorders, duplicates, deletes, and undoes', () => {
    const B = boot();
    B.open({ template: 'blank' });
    const root = B.current().root;
    const grid = B.container('grid');
    B.insert(grid);
    B.select(grid.id);
    const btn = B.stencil('button');
    B.insert(btn); // into the selected grid
    let doc = B.current();
    expect(doc.root.children[0].id).toBe(grid.id);
    expect(doc.root.children[0].children[0].id).toBe(btn.id);
    expect(doc.root.id).toBe(root.id);

    // Selecting a leaf and inserting puts the new node right after it.
    B.select(btn.id);
    const link = B.stencil('link');
    B.insert(link);
    doc = B.current();
    expect(doc.root.children[0].children.map((n) => n.id)).toEqual([btn.id, link.id]);

    B.undo();
    expect(B.current().root.children[0].children.map((n) => n.id)).toEqual([btn.id]);
    B.redo();
    expect(B.current().root.children[0].children).toHaveLength(2);
    B.close();
    expect(B.isOpen()).toBe(false);
  });

  it('edits made at a wider breakpoint land in at.<bp>, not the base style', () => {
    const B = boot();
    B.open({ template: 'blank' });
    const grid = B.container('grid');
    B.insert(grid);
    B.select(grid.id);
    B.setBreakpoint('desktop');
    const shadow = rt.window.document.querySelector('[data-agnt-board]').shadowRoot;
    const chip = [...shadow.querySelectorAll('.insp .chip')].find((c) => c.textContent === '12 columns');
    expect(chip).toBeTruthy();
    chip.click();
    const n = B.current().root.children[0];
    expect(n.style.gridTemplateColumns).toBe('repeat(3, 1fr)');
    expect(n.at.desktop.gridTemplateColumns).toBe('repeat(12, 1fr)');
    expect(shadow.querySelector('.insp .bp').textContent).toMatch(/Desktop/);
    B.close();
  });

  it('shows every breakpoint side by side in All', () => {
    const B = boot();
    B.open({ template: 'dashboard' });
    B.showAll();
    const shadow = rt.window.document.querySelector('[data-agnt-board]').shadowRoot;
    const frames = [...shadow.querySelectorAll('.frame')];
    expect(frames.map((f) => f.style.width)).toEqual(['375px', '768px', '1280px']);
    B.close();
  });
});

describe('board hi-fi', () => {
  it('styles a node from the inspector with a token, exported as var(--b-…)', () => {
    const B = boot();
    B.open({ template: 'blank' });
    B.setFidelity('hifi');
    const btn = B.stencil('button');
    B.insert(btn);
    B.select(btn.id);
    const shadow = rt.window.document.querySelector('[data-agnt-board]').shadowRoot;
    expect(shadow.querySelector('.insp details').hasAttribute('open')).toBe(true);
    const primary = [...shadow.querySelectorAll('.insp .chip')].find((c) => c.textContent === 'primary' && c.title === '#2563eb');
    expect(primary).toBeTruthy();
    primary.click(); // first colour field is color
    const n = B.current().root.children[0];
    expect(n.style.color).toBe('var(--b-color-primary)');
    expect(B.toHTML(B.current())).toContain(`[data-b="${btn.id}"]{color:var(--b-color-primary);}`);
    B.close();
  });

  it('edits tokens, refusing values that would break out of the stylesheet', () => {
    const B = boot();
    B.open({ template: 'blank' });
    B.showTokens();
    const shadow = rt.window.document.querySelector('[data-agnt-board]').shadowRoot;
    const input = shadow.querySelector('.dlg input[aria-label="color.primary"]');
    input.value = '#ff0066';
    input.dispatchEvent(new rt.window.Event('change'));
    expect(B.current().tokens['color.primary']).toBe('#ff0066');
    input.value = 'red;}body{display:none';
    input.dispatchEvent(new rt.window.Event('change'));
    expect(B.current().tokens['color.primary']).toBe('#ff0066');
    expect(B.compileCSS(B.current(), 'media')).toContain('--b-color-primary:#ff0066;');
    // Escape closes the dialog first, not the board.
    rt.window.document.dispatchEvent(new rt.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(shadow.querySelector('.dlg')).toBeNull();
    expect(B.isOpen()).toBe(true);
    B.close();
  });
});

describe('board save', () => {
  it('sends board_request save with the document, static HTML and slug, and resolves with the files written', async () => {
    const B = boot();
    const sock = rt.sockets[0];
    sock.open();
    const doc = B.template('signin');
    const p = B.save(doc);
    await new Promise((r) => setTimeout(r, 0));
    const frame = sock.sent.find((f) => f.type === 'board_request');
    expect(frame).toBeTruthy();
    const data = frame.data || frame;
    expect(data.action).toBe('save');
    expect(data.params.slug).toBe('sign-in');
    expect(data.params.doc.root.id).toBe(doc.root.id);
    expect(data.params.html).toContain('<!doctype html>');
    sock.onmessage({ data: JSON.stringify({ type: 'board_response', request_id: data.request_id,
      result: { slug: 'sign-in', files: ['.agnt/designs/sign-in.json', '.agnt/designs/sign-in.html'] } }) });
    await expect(p).resolves.toEqual({ slug: 'sign-in', files: ['.agnt/designs/sign-in.json', '.agnt/designs/sign-in.html'] });
  });

  it('rejects with the server error, and refuses at once when not connected', async () => {
    const B = boot();
    await expect(B.list()).rejects.toThrow(/not connected/);
    const sock = rt.sockets[0];
    sock.open();
    const p = B.list();
    await new Promise((r) => setTimeout(r, 0));
    const frame = sock.sent.find((f) => f.type === 'board_request');
    const data = frame.data || frame;
    sock.onmessage({ data: JSON.stringify({ type: 'board_response', request_id: data.request_id, error: 'not available on this connection' }) });
    await expect(p).rejects.toThrow(/not available on this connection/);
  });
});
