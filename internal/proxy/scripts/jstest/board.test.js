// @vitest-environment node
// board.js: the wireframe / hi-fi board model, its CSS output (real CSS grid
// and min-width breakpoints), the static HTML export, templates, the editor's
// structural edits, and the board_request save path.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadBundle, wait } from './load-bundle.js';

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
  it('quotes inline text and keeps block edits and inline CSS changes distinct', () => {
    const B = boot();
    const leaf = {kind:'text',id:'t',inline:true,text:'Old'};
    const link = {kind:'frame',tag:'a',id:'a',children:[leaf],href:'/old',style:{}};
    const heading = {kind:'frame',tag:'h2',id:'h',children:[link]};
    const root = {kind:'frame',tag:'article',id:'r',children:[heading,{kind:'frame',tag:'p',id:'p',children:[]}]};
    const doc = B.create({root});
    doc.redesign = {baseline:structuredClone(doc.root)};
    const current = doc.root.children[0].children[0];
    current.href = 'javascript:bad()';
    current.children[0].text = '<script>&';
    current.style.color = 'red';
    doc.root.children[1] = {kind:'frame',tag:'aside',id:'new',children:[]};
    expect(B.redesignDiff(doc).changes).toEqual([
      {id:'h',content:{old:'<a href="/old">Old</a>',new:'&lt;script&gt;&amp;'}},
      {id:'a',styles:[{property:'color',breakpoint:null,old:null,new:'red'}]},
      {id:'p',removed:{parent:'r',index:1},kind:'p'},
      {id:'new',added:{parent:'r',index:1},kind:'aside'}
    ]);
  });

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

  it('refuses values that splice into another rule, load without url() or leave a string open', () => {
    const B = boot();
    const spliced = { version: 1, fidelity: 'hifi', root: { id: 'r', kind: 'frame', children: [
      { id: 'a', kind: 'frame', children: [], style: { position: '/*' } },
      { id: 'b', kind: 'frame', children: [], style: { color: '*/ fixed', zIndex: '2147483647' } },
      { id: 'c', kind: 'frame', children: [], style: { fontFamily: '"open' } },
      { id: 'e', kind: 'frame', children: [], style: { background: 'image-set("https://evil.test/b.png" 1x)' } },
      { id: 'f', kind: 'frame', children: [], style: { cursor: '-webkit-image-set("https://evil.test/c.png" 1x), auto' } },
      { id: 'g', kind: 'frame', children: [], style: { color: 'red\n}' } },
    ] } };
    const css = B.compileCSS(B.normalize(spliced));
    expect(css).not.toMatch(/\/\*|\*\/|evil\.test|"open/);
    expect(css).toContain('z-index:2147483647');
    for (const [k, v] of [['position', 'fi/**/xed'], ['background', 'cross-fade(red, blue)'], ['fontFamily', "'a"],
      ['gridTemplateAreas', '"a b" "c'], ['background', 'src("x")']]) {
      expect(B.sanitizeStyle({ [k]: v }).dropped).toEqual([k]);
    }
    // Near misses: balanced quotes and ordinary functions stay.
    expect(B.sanitizeStyle({ fontFamily: '"Inter", \'Helvetica Neue\', sans-serif', gridTemplateAreas: '"a b" "c d"',
      width: 'calc(100% - 2px)' }).dropped).toEqual([]);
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

  it('toHTML is a standalone page with the board markup and container-query CSS', () => {
    const B = boot();
    const doc = B.template('pricing');
    const html = B.toHTML(doc);
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain('<title>Pricing</title>');
    expect(html).toContain('<meta name="viewport"');
    expect(html).toContain('@container board (min-width: 768px)');
    expect(html).not.toContain('@media');
    expect(html).toContain('.agb-stage{container-type:inline-size;container-name:board}');
    expect(html).toMatch(/<body>\n<div class="agb-stage"><div [^>]*class="agb wf"/);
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

  it('shows one notice at a time: a new one replaces the old', () => {
    const B = boot();
    B.open({ template: 'blank' });
    const a = B.stencil('button');
    B.insert(a);
    B.select(a.id);
    B.copy();
    B.cut();
    const shadow = rt.window.document.querySelector('[data-agnt-board]').shadowRoot;
    const toasts = [...shadow.querySelectorAll('.toast')];
    expect(toasts.map((t) => t.textContent)).toEqual(['Cut 1 element']);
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
    await wait();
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
    await wait();
    const frame = sock.sent.find((f) => f.type === 'board_request');
    const data = frame.data || frame;
    sock.onmessage({ data: JSON.stringify({ type: 'board_response', request_id: data.request_id, error: 'not available on this connection' }) });
    await expect(p).rejects.toThrow(/not available on this connection/);
  });
});

describe('board HTML blocks', () => {
  it('keeps safe markup and drops scripts, handlers, frames, forms and unsafe links', () => {
    const B = boot();
    const clean = B.sanitizeHTML(
      '<p class="lead" onclick="x()">Hi <strong>there</strong></p>' +
      '<script>alert(1)</script><style>p{}</style><iframe src="https://x"></iframe>' +
      '<form action="/x"><input type="text" name="q"></form>' +
      '<a href="javascript:alert(1)">bad</a><a href="https://example.com" target="_blank">ok</a>' +
      '<a href="//evil.example">proto-relative</a><a href="/docs">local</a>' +
      '<img src="x" onerror="alert(1)"><img src="https://example.com/a.png" alt="a">' +
      '<img src="data:image/svg+xml;base64,PHN2Zy8+">' +
      '<custom-el>kept text</custom-el><div id="hijack" data-b="n1" style="color: red; position: fixed; background: url(x)">s</div>');
    expect(clean).toContain('<p class="lead">Hi <strong>there</strong></p>');
    for (const bad of ['<script', 'alert(1)', '<style', '<iframe', '<form', 'onclick', 'onerror', 'javascript:', '//evil', 'svg+xml', 'id="hijack"', 'data-b', 'fixed', 'url(']) {
      expect(clean).not.toContain(bad);
    }
    expect(clean).toContain('<input type="text" name="q">'); // the form's content survives, the form does not
    expect(clean).toContain('href="https://example.com" target="_blank" rel="noopener noreferrer"');
    expect(clean).toContain('href="/docs"');
    expect(clean).toContain('<img src="https://example.com/a.png" alt="a">');
    expect(clean).toContain('kept text');
    expect(clean).not.toContain('custom-el');
    expect(clean).toContain('style="color:red;"');
  });

  it('renders an html node from sanitized markup, and normalize cleans what the AI wrote', () => {
    const B = boot();
    const doc = B.create();
    doc.root.children.push({ id: 'h1', kind: 'html', html: '<h2>Plans</h2><img src=x onerror="window.__pwned=1">' });
    expect(B.validate(doc).join(' ')).toMatch(/removed when the board opens/);
    const d = B.normalize(doc);
    expect(d.root.children[0].html).toBe('<h2>Plans</h2><img>');
    const r = B.render(d, 'media');
    rt.window.document.body.appendChild(r.root);
    expect(r.ids.h1.querySelector('h2').textContent).toBe('Plans');
    expect(rt.window.__pwned).toBeUndefined();
    expect(B.toHTML(d)).toContain('<h2>Plans</h2>');
    expect(B.validate(d)).toEqual([]);
  });
});

describe('board build request', () => {
  it('names the files, the preview image, the breakpoints and the project stack', () => {
    const B = boot();
    const doc = B.template('pricing');
    const files = ['.agnt/designs/pricing.json', '.agnt/designs/pricing.html', '.agnt/designs/pricing.png'];
    const text = B.buildRequest(doc, files, 'Next.js (React), Tailwind CSS');
    expect(text).toContain('from .agnt/designs/pricing.html');
    expect(text).toContain('preview image .agnt/designs/pricing.png');
    expect(text).toContain('Desktop 1280px from min-width 1024px');
    expect(text).toContain('This project uses Next.js (React), Tailwind CSS');
    expect(text).toContain('Structure:');
    const plain = B.buildRequest(doc, files.slice(0, 2), '');
    expect(plain).not.toContain('preview image');
    expect(plain).toContain("this project's framework");
  });
});

describe('board file watch and breakpoints', () => {
  function answer(sock, action, result) {
    const frames = sock.sent.filter((f) => f.type === 'board_request' && (f.data || f).action === action && !f.answered);
    const f = frames[frames.length - 1];
    expect(f, 'a ' + action + ' request').toBeTruthy();
    f.answered = true;
    const data = f.data || f;
    sock.onmessage({ data: JSON.stringify({ type: 'board_response', request_id: data.request_id, result }) });
  }
  const tick = () => wait();

  it('reloads a board when its file changes on disk, and offers instead when there are unsaved edits', async () => {
    const B = boot();
    const sock = rt.sockets[0];
    sock.open();
    const first = B.template('signin');
    B.open({ slug: 'sign-in' });
    await tick();
    answer(sock, 'get', first);
    answer(sock, 'stat', { slug: 'sign-in', modified: 1000 });
    await tick(); await tick();
    expect(B.current().name).toBe(first.name);

    // Unchanged on disk: nothing happens.
    let p = B.checkForChanges();
    await tick();
    answer(sock, 'stat', { slug: 'sign-in', modified: 1000 });
    await expect(p).resolves.toBe(false);

    // The AI rewrote it: reloaded.
    const second = Object.assign({}, first, { name: 'Sign in v2' });
    p = B.checkForChanges();
    await tick();
    answer(sock, 'stat', { slug: 'sign-in', modified: 2000 });
    await tick();
    answer(sock, 'get', second);
    await expect(p).resolves.toBe(true);
    expect(B.current().name).toBe('Sign in v2');

    // Unsaved edits here: a dialog offers the disk version instead.
    B.insert(B.stencil('button', { text: 'Mine' }));
    p = B.checkForChanges();
    await tick();
    answer(sock, 'stat', { slug: 'sign-in', modified: 3000 });
    await expect(p).resolves.toBe(true);
    const shadow = rt.window.document.querySelector('[data-agnt-board]').shadowRoot;
    const dlg = shadow.querySelector('[role="dialog"][aria-label="Board changed on disk"]');
    expect(dlg).toBeTruthy();
    expect(B.current().name).toBe('Sign in v2');
    [...dlg.querySelectorAll('button')].find((b) => /Keep mine/.test(b.textContent)).click();
    p = B.checkForChanges();
    await tick();
    answer(sock, 'stat', { slug: 'sign-in', modified: 3000 });
    await expect(p).resolves.toBe(false); // kept: the same disk version is not offered again
  });

  it('adds and removes custom breakpoints; removing one drops its overrides', () => {
    const B = boot();
    B.open({ template: 'dashboard' });
    B.showBreakpoints();
    const shadow = rt.window.document.querySelector('[data-agnt-board]').shadowRoot;
    const dlg = shadow.querySelector('[role="dialog"][aria-label="Breakpoints"]');
    const name = dlg.querySelector('input[placeholder="Name, e.g. Wide"]');
    const width = dlg.querySelector('input[placeholder="width px"]');
    const set = (input, v) => { input.value = v; };
    set(name, 'Wide'); set(width, '1600');
    [...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Add breakpoint').click();
    let bps = B.current().breakpoints;
    expect(bps.map((b) => b.id)).toEqual(['base', 'tablet', 'desktop', 'wide']);
    expect(bps[3]).toMatchObject({ label: 'Wide', width: 1600, minWidth: 1600 });
    expect([...shadow.querySelectorAll('[data-bp]')].map((b) => b.textContent)).toContain('Wide 1600');
    expect(B.compileCSS(B.current(), 'media')).not.toContain('min-width: 1600px'); // no overrides yet, no rule

    B.setBreakpoint('wide');
    B.select(B.current().root.id);
    // the dashboard root has a desktop override; removing desktop drops it
    expect(B.current().root.at.desktop).toBeTruthy();
    const dlg2 = shadow.querySelector('[role="dialog"][aria-label="Breakpoints"]');
    [...dlg2.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Remove Desktop').click();
    bps = B.current().breakpoints;
    expect(bps.map((b) => b.id)).toEqual(['base', 'tablet', 'wide']);
    expect(B.current().root.at && B.current().root.at.desktop).toBeFalsy();
  });
});

describe('board share', () => {
  it('asks the AI to publish the saved board with the publish tool', () => {
    const B = boot();
    const text = B.shareRequest({ name: 'Checkout' }, 'checkout');
    expect(text).toContain('publish {action: "create", board: "checkout"}');
    expect(text).toContain('share URL');
  });
});

describe('board selection, clipboard, images and zoom', () => {
  function answer(sock, action, result) {
    const frames = sock.sent.filter((f) => f.type === 'board_request' && (f.data || f).action === action && !f.answered);
    const f = frames[frames.length - 1];
    expect(f, 'a ' + action + ' request').toBeTruthy();
    f.answered = true;
    const data = f.data || f;
    sock.onmessage({ data: JSON.stringify({ type: 'board_response', request_id: data.request_id, result }) });
    return data;
  }
  const tick = () => wait();
  function kids(B) { return B.current().root.children; }
  function host() { return rt.window.document.querySelector('[data-agnt-board]') || rt.window.document.body.lastElementChild; }

  it('shift-click builds a multi-selection; delete, duplicate and group act on all of it once', () => {
    const B = boot();
    const d = B.create('Multi');
    d.root.children = [B.stencil('button', { text: 'A' }), B.stencil('button', { text: 'B' }), B.stencil('button', { text: 'C' })];
    B.open({ doc: d });
    const [a, b, c] = kids(B).map((n) => n.id);
    B.select(a);
    B.toggleSelect(c);
    expect(B.selection()).toEqual([a, c]);
    B.toggleSelect(a);
    expect(B.selection()).toEqual([c]);
    B.toggleSelect(a);

    B.duplicate();
    expect(kids(B).map((n) => n.text)).toEqual(['A', 'A', 'B', 'C', 'C']);
    B.undo();
    B.select(a); B.toggleSelect(c);
    B.group('row');
    const after = kids(B);
    expect(after).toHaveLength(2);
    expect(after[0].kind).toBe('frame');
    expect(after[0].children.map((n) => n.text)).toEqual(['A', 'C']);
    expect(after[1].text).toBe('B');
    expect(B.selection()).toEqual([after[0].id]);
    B.undo();
    B.select(a); B.toggleSelect(b);
    B.remove();
    expect(kids(B).map((n) => n.text)).toEqual(['C']);
  });

  it('copies and pastes nodes with fresh ids, through the clipboard text and the paste event', () => {
    const B = boot();
    const d = B.create('Clip');
    d.root.children = [B.container('row'), B.stencil('button', { text: 'Pay' })];
    B.open({ doc: d });
    const [row, pay] = kids(B);
    B.select(pay.id);
    expect(B.copy()).toBe(true);
    B.select(row.id);
    B.paste();
    expect(kids(B)[0].children.map((n) => n.text)).toEqual(['Pay']);
    expect(kids(B)[0].children[0].id).not.toBe(pay.id);

    // A paste event carrying the board's marker (from another tab) pastes nodes,
    // and the nodes are normalized: a hostile style does not survive.
    const w = rt.window;
    B.select(null);
    const text = 'agnt-board-nodes:' + JSON.stringify([{ id: 'x', kind: 'stencil', stencil: 'button', text: 'From tab', style: { background: 'url(https://evil.test/a)' } }]);
    const ev = new w.Event('paste', { bubbles: true, cancelable: true });
    ev.clipboardData = { files: [], getData: (t) => (t === 'text/plain' ? text : '') };
    w.document.body.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    const last = kids(B)[kids(B).length - 1];
    expect(last.text).toBe('From tab');
    expect(last.style).toEqual({});

    // Plain text pastes as a text element.
    const ev2 = new w.Event('paste', { bubbles: true, cancelable: true });
    ev2.clipboardData = { files: [], getData: () => '  Hello board  ' };
    w.document.body.dispatchEvent(ev2);
    expect(kids(B)[kids(B).length - 1]).toMatchObject({ kind: 'text', text: 'Hello board' });
  });

  it('uploads an image beside the board and shows it; the export refers to the file', async () => {
    const B = boot();
    const sock = rt.sockets[0];
    sock.open();
    B.open({ doc: B.create('Pics') });
    const w = rt.window;
    const png = new w.Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: 'image/png' });
    png.name = 'hero.png';
    const done = B.addImages([png]);
    const req = await sock.frame('asset_put');
    const path = 'assets/' + 'a'.repeat(32) + '.png';
    sock.reply(req, { path });
    expect(req.params.data).toMatch(/^data:image\/png;base64,/);
    await done;
    const img = kids(B)[0];
    expect(img).toMatchObject({ kind: 'image', src: path, text: 'hero' });
    // The editor shows the uploaded bytes (no request: they are cached).
    const shown = [...rt.window.document.querySelectorAll('*')].map((e) => e.shadowRoot).filter(Boolean)
      .flatMap((r) => [...r.querySelectorAll('img.s-img')]);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown[0].getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    // The export points at the file beside it.
    expect(B.toHTML(B.current())).toContain('src="' + path + '"');

    // A non-image or an SVG is refused before anything is sent.
    await expect(B.uploadImage(new w.Blob(['<svg/>'], { type: 'image/svg+xml' }))).rejects.toThrow(/PNG, JPEG, GIF or WebP/);
  });

  describe('saving while images upload', () => {
    const path = 'assets/' + 'a'.repeat(32) + '.png';
    const toastText = () => [...rt.window.document.querySelectorAll('*')].map((e) => e.shadowRoot).filter(Boolean)
      .flatMap((r) => [...r.querySelectorAll('.toast')]).map((e) => e.textContent).join('|');
    async function dropTwo() {
      const B = boot(), sock = rt.sockets[0];
      // jsdom cannot draw the saved preview, and would wait for it forever.
      rt.window.__devtool_ensureHtml2canvas = () => Promise.reject(new Error('no canvas'));
      sock.open();
      B.open({ doc: B.create({ name: 'Pics' }) });
      const added = B.addImages([1, 2].map(() => new rt.window.Blob(['png'], { type: 'image/png' })));
      await sock.frame('asset_put', 2);
      const [one, two] = sock.frames('asset_put');
      return { B, sock, one, two, added };
    }

    it('waits for every image and saves once, with the images in the design', async () => {
      const { B, sock, one, two, added } = await dropTwo();
      B.saveCurrent();
      B.saveCurrent(true);
      sock.reply(one, { path });
      sock.reply(two, { path });
      const save = await sock.frame('save');
      await added;
      expect(save.params.doc.root.children.map((n) => n.src)).toEqual([path, path]);
      // Send took over from the plain Save that was already waiting.
      sock.reply(save, { files: ['pics.json'], modified: 1 });
      await sock.frame('context');
      expect(sock.frames('save')).toHaveLength(1);
    });

    it('does not send when an image fails, and says why', async () => {
      const { B, sock, one, two } = await dropTwo();
      const sent = B.saveCurrent(true);
      sock.reply(one, new Error('disk full'));
      sock.reply(two, { path });
      await sent;
      expect(sock.frames('save')).toHaveLength(0);
      expect(toastText()).toContain('Not sent: disk full');
      // The failure belongs to that wait; the next Send goes through.
      B.saveCurrent(true);
      await sock.frame('save');
    });

    it('never puts a late image into a board opened since', async () => {
      const { B, sock, one, two, added } = await dropTwo();
      const saving = B.saveCurrent();
      B.open({ doc: B.create({ name: 'Other' }) });
      sock.reply(one, { path });
      sock.reply(two, { path });
      await Promise.all([added, saving]);
      expect(B.current().name).toBe('Other');
      expect(kids(B)).toHaveLength(0);
      expect(sock.frames('save')).toHaveLength(0);
    });
  });

  it('drops an image src that is not a stored asset', () => {
    const B = boot();
    const d = B.normalize({ version: 1, root: { id: 'r', kind: 'frame', children: [
      { id: 'i1', kind: 'image', src: 'https://evil.test/a.png' },
      { id: 'i2', kind: 'image', src: '../../etc/passwd.png' },
      { id: 'i3', kind: 'image', src: 'assets/' + 'b'.repeat(32) + '.webp' },
      { id: 't', kind: 'text', text: 'x', src: 'assets/' + 'b'.repeat(32) + '.webp' },
    ] } });
    expect(d.root.children.map((n) => n.src)).toEqual([undefined, undefined, 'assets/' + 'b'.repeat(32) + '.webp', undefined]);
  });

  it('zooms by step, to a value, and back to fit', () => {
    const B = boot();
    B.open({ doc: B.create('Zoom') });
    B.setZoom(1);
    expect(B.zoom()).toBe(1);
    B.setZoom(0.5);
    expect(B.zoom()).toBe(0.5);
    B.setZoom(99);
    expect(B.zoom()).toBe(4);
    B.setZoom(null);
    expect(B.zoom()).toBe(1); // jsdom has no layout, so fit is 100%
  });
});

describe('board pages, components and prototype links', () => {
  const shadowAll = (sel) => [...rt.window.document.querySelectorAll('*')].map((e) => e.shadowRoot).filter(Boolean).flatMap((r) => [...r.querySelectorAll(sel)]);

  function boardWithComponent(B) {
    const d = B.create('Comp');
    const card = B.container('box', { name: 'Card', children: [B.stencil('heading', { text: 'Plan' }), B.stencil('button', { text: 'Buy' })] });
    d.components = { card: { name: 'Card', root: card } };
    d.root.children = [
      { id: 'i1', kind: 'instance', ref: 'card', style: { gridColumn: 'span 2' } },
      { id: 'i2', kind: 'instance', ref: 'card', overrides: { [card.children[0].id]: 'Pro' } },
    ];
    return { d, card };
  }

  it('normalize keeps valid pages and components, repairs the rest, and ids stay unique across every tree', () => {
    const B = boot();
    const d = B.normalize({ version: 1,
      root: { id: 'r', kind: 'frame', children: [
        { id: 'a', kind: 'instance', ref: 'card', link: 'pricing' },
        { id: 'b', kind: 'instance', ref: 'nope' },
        { id: 'c', kind: 'text', text: 'x', link: 'nowhere', ref: 'card' },
      ] },
      pages: [{ id: 'pricing', name: 'Pricing', root: { id: 'a', kind: 'frame', children: [] } }, { id: 'home', root: {} }, { id: 'Bad Id', root: {} }],
      components: { card: { name: 'Card', root: { id: 'r', kind: 'text', text: 'card' } }, 'bad key!': { root: {} } },
    });
    expect(d.pages.map((p) => p.id)).toEqual(['pricing']);
    expect(Object.keys(d.components)).toEqual(['card']);
    expect(d.root.children[0]).toMatchObject({ kind: 'instance', ref: 'card', link: 'pricing' });
    expect(d.root.children[1]).toMatchObject({ kind: 'text', text: 'Missing component nope' });
    expect(d.root.children[2].link).toBeUndefined();
    expect(d.root.children[2].ref).toBeUndefined();
    const ids = [];
    const w = (n) => { ids.push(n.id); (n.children || []).forEach(w); };
    w(d.root); w(d.pages[0].root); w(d.components.card.root);
    expect(new Set(ids).size).toBe(ids.length);
    expect(B.validate(d)).toEqual([]);
    expect(B.validate({ ...d, root: { ...d.root, children: [{ id: 'z', kind: 'instance', ref: 'gone' }, { id: 'y', kind: 'text', link: 'gone' }] } }).join('\n'))
      .toMatch(/unknown component "gone"[\s\S]*unknown page "gone"/);
  });

  it('an instance renders its master with text overrides, styled by the master\'s rules', () => {
    const B = boot();
    const { d, card } = boardWithComponent(B);
    const nd = B.normalize(d);
    const r = B.render(nd, 'media');
    const insts = r.root.querySelectorAll('.s-instance');
    expect(insts).toHaveLength(2);
    expect(insts[0].getAttribute('data-b')).toBe('i1');
    // Inside an instance the master's nodes are data-m, so a click selects the instance.
    expect(insts[0].querySelector('[data-b]')).toBeNull();
    expect(insts[0].querySelector('[data-m="' + card.id + '"]')).not.toBeNull();
    expect(insts[0].textContent).toContain('Plan');
    expect(insts[1].textContent).toContain('Pro');
    expect(insts[1].textContent).not.toContain('Plan');
    expect(B.compileCSS(nd, 'media')).toContain('.agb [data-m="' + card.id + '"]');

    // A component that contains itself renders a marker, not an endless tree.
    const loop = B.normalize({ version: 1, root: { id: 'r', kind: 'frame', children: [{ id: 'x', kind: 'instance', ref: 'a' }] },
      components: { a: { root: { id: 'm', kind: 'frame', children: [{ id: 'y', kind: 'instance', ref: 'a' }] } } } });
    expect(B.render(loop, 'media').root.textContent).toContain('Component inside itself');
  });

  it('exports pages as sections a link opens with :target, and a one-page board as before', () => {
    const B = boot();
    const d = B.create('Site');
    d.root.children = [B.stencil('button', { text: 'See pricing', link: 'pricing' })];
    d.pages = [{ id: 'pricing', name: 'Pricing', root: B.container('stack', { children: [B.stencil('heading', { text: 'Pricing' })] }) }];
    const html = B.toHTML(B.normalize(d));
    expect(html).toContain('<div class="agb-pages">');
    expect(html).toContain('<section class="agb-page" id="page-home">');
    expect(html).toContain('<section class="agb-page" id="page-pricing">');
    expect(html).toMatch(/<a class="agb-link" href="#page-pricing"><[a-z]+ [^>]*data-b="[^"]+"[^>]*>See pricing/);
    expect(html).toContain('.agb-page:target{display:block}');
    expect(html).not.toContain('<script');

    const one = B.toHTML(B.normalize(B.create('One')));
    expect(one).not.toContain('agb-pages');
    expect(one).not.toContain('agb-page');
  });

  it('make component, edit the master once, override, detach and delete', () => {
    const B = boot();
    const d = B.create('Edit');
    d.root.style = { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)' };
    d.root.children = [B.container('box', { name: 'Plan card', style: { padding: '8px', gridColumn: 'span 2' }, children: [B.stencil('heading', { text: 'Basic' })] })];
    B.open({ doc: d });
    const cardId = B.current().root.children[0].id;
    B.select(cardId);
    B.makeComponent();
    let cur = B.current();
    expect(Object.keys(cur.components)).toEqual(['plan-card']);
    const inst = cur.root.children[0];
    expect(inst).toMatchObject({ kind: 'instance', ref: 'plan-card', style: { gridColumn: 'span 2' } });
    expect(cur.components['plan-card'].root.style.gridColumn).toBeUndefined();
    expect(cur.components['plan-card'].root.id).toBe(cardId);

    // A second instance from the palette's maker, then edit the master once.
    B.select(null);
    B.insert({ id: 'i2x', kind: 'instance', ref: 'plan-card', style: {} });
    B.editComponent('plan-card');
    expect(B.view()).toEqual({ kind: 'component', id: 'plan-card' });
    const headingId = B.current().components['plan-card'].root.children[0].id;
    B.select(headingId);
    // Change the master's text through the model (the inspector field does the same).
    const doc = B.current();
    doc.components['plan-card'].root.children[0].text = 'Starter';
    B.close();
    B.open({ doc });
    const texts = shadowAll('.s-instance').map((e) => e.textContent);
    expect(texts).toHaveLength(2);
    expect(texts.every((t) => t.includes('Starter'))).toBe(true);

    // Detach turns an instance into a plain copy with fresh ids.
    B.select(B.current().root.children[0].id);
    B.detach();
    cur = B.current();
    expect(cur.root.children[0].kind).toBe('frame');
    expect(cur.root.children[0].id).not.toBe(cardId);
    expect(cur.root.children[0].style.gridColumn).toBe('span 2');
    expect(cur.root.children[1].kind).toBe('instance');

    // Deleting the component leaves the page looking the same.
    const before = shadowAll('.frame .agb').map((e) => e.textContent).join('|');
    B.removeComponent('plan-card');
    cur = B.current();
    expect(cur.components).toBeUndefined();
    expect(cur.root.children.map((n) => n.kind)).toEqual(['frame', 'frame']);
    expect(shadowAll('.frame .agb').map((e) => e.textContent).join('|')).toBe(before);
  });

  it('adds pages, links an element, and Play follows the link', () => {
    const B = boot();
    const d = B.create('Flow');
    d.root.children = [B.stencil('button', { text: 'Next' })];
    B.open({ doc: d });
    const btnId = B.current().root.children[0].id;
    const pid = B.addPage('Checkout');
    expect(pid).toBe('checkout');
    expect(B.view()).toEqual({ kind: 'page', id: 'checkout' });
    B.insert(B.stencil('heading', { text: 'Pay here' }));
    expect(B.current().pages[0].root.children[0].text).toBe('Pay here');
    expect(B.current().root.children).toHaveLength(1);

    B.goPage('home');
    const doc = B.current();
    doc.root.children[0].link = 'checkout';
    B.close(); B.open({ doc });
    B.setPlay(true);
    const btn = shadowAll('[data-link="checkout"]')[0];
    expect(btn).toBeTruthy();
    btn.dispatchEvent(new rt.window.MouseEvent('click', { bubbles: true }));
    expect(B.view()).toEqual({ kind: 'page', id: 'checkout' });
    expect(shadowAll('.frame .agb')[0].textContent).toContain('Pay here');

    // Removing the page removes the links to it.
    B.setPlay(false);
    B.removePage('checkout');
    expect(B.current().pages).toBeUndefined();
    expect(B.current().root.children.find((n) => n.id === btnId).link).toBeUndefined();
    expect(B.view()).toEqual({ kind: 'page', id: 'home' });
  });

  it('marks links and component copies in the wireframe only, never over Hi-fi or in Play', () => {
    const B = boot();
    const d = B.create('Marks');
    d.root.children = [B.stencil('button', { text: 'Next' })];
    B.open({ doc: d });
    B.addPage('Checkout');
    B.goPage('home');
    B.select(B.current().root.children[0].id);
    B.makeComponent();
    const doc = B.current();
    doc.root.children[0].link = 'checkout';
    B.close(); B.open({ doc });
    const marks = () => {
      const copy = shadowAll('.frame .s-instance')[0];
      expect(copy.getAttribute('data-link')).toBe('checkout');
      // jsdom does not cascade a shadow root's styles, so match its rules here.
      const css = [...copy.getRootNode().querySelectorAll('style')].map((e) => e.textContent).join('\n');
      const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((r) => /outline:[^;]*(dotted|dashed)/.test(r[2]));
      expect(rules.length).toBeGreaterThan(0);
      return rules.some((r) => copy.matches(r[1].trim()));
    };
    expect(marks()).toBe(true);
    B.setPlay(true);
    expect(marks()).toBe(false);
    B.setPlay(false);
    B.setFidelity('hifi');
    expect(marks()).toBe(false);
    B.setFidelity('wireframe');
    expect(marks()).toBe(true);
  });

  it('the build request lists pages and components', () => {
    const B = boot();
    const { d } = boardWithComponent(B);
    d.pages = [{ id: 'about', name: 'About', root: B.container('stack') }];
    const text = B.buildRequest(B.normalize(d), ['.agnt/designs/comp.json', '.agnt/designs/comp.html'], '');
    expect(text).toContain('Page "Home" (#page-home):');
    expect(text).toContain('Page "About" (#page-about):');
    expect(text).toContain('Component "Card"');
    expect(text).toContain('◆ Card with text "Pro"');
    expect(text).toMatch(/Each page is a route/);
    expect(text).toMatch(/reusable component/);
  });
});

// The exact snippets the board MCP tool sends (internal/tools/board_tools.go),
// from the fixture TestBoardExecFixture keeps current, run against board.js.
describe('board MCP tool snippets', () => {
  const fx = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../tools/testdata/board-exec.json'), 'utf8'));
  const tick = () => wait();
  async function answer(sock, action, result) {
    let f;
    for (let i = 0; i < 20 && !f; i++) {
      f = sock.sent.filter((x) => x.type === 'board_request' && (x.data || x).action === action && !x.answered).pop();
      if (!f) await tick();
    }
    expect(f, 'a ' + action + ' request').toBeTruthy();
    f.answered = true;
    const data = f.data || f;
    sock.onmessage({ data: JSON.stringify({ type: 'board_response', request_id: data.request_id, result }) });
    return data;
  }
  function start() {
    const B = boot();
    const sock = rt.sockets[0];
    sock.open();
    return { B, sock, run: (name) => Promise.resolve(rt.window.eval(fx[name])).then((t) => JSON.parse(t)) };
  }
  const handDoc = { version: 1, name: 'Hand', root: { id: 'r', kind: 'frame', children: [{ id: 'a', kind: 'stencil', stencil: 'nope' }] } };

  it('templates lists the template ids', async () => {
    const { run } = start();
    const r = await run('templates');
    expect(r.ok.map((t) => t.id)).toContain('checkout');
  });

  it('validate reports the problems in the board on disk', async () => {
    const { run } = start();
    const r = await run('validate');
    expect(r.ok.join('\n')).toMatch(/unknown stencil "nope"/);
  });

  it('create saves a new board from the template, and refuses a slug that exists', async () => {
    const { run, sock } = start();
    const p = run('create');
    await answer(sock, 'list', [{ slug: 'other' }]);
    const save = await answer(sock, 'save', { slug: 'checkout', files: ['.agnt/designs/checkout.json', '.agnt/designs/checkout.html'] });
    expect(save.params.slug).toBe('checkout');
    expect(save.params.doc).toMatchObject({ name: 'Checkout', fidelity: 'hifi' });
    expect(save.params.html).toContain('<title>Checkout</title>');
    expect((await p).ok.files).toHaveLength(2);

    const again = run('create');
    await answer(sock, 'list', [{ slug: 'checkout' }]);
    expect((await again).error).toMatch(/already exists/);
  });

  it('export normalizes the board and rewrites its files', async () => {
    const { run, sock } = start();
    const p = run('export');
    await answer(sock, 'get', handDoc);
    const save = await answer(sock, 'save', { slug: 'hand', files: ['.agnt/designs/hand.json', '.agnt/designs/hand.html'] });
    expect(save.params.slug).toBe('hand');
    expect(save.params.doc.root.children[0]).toMatchObject({ kind: 'text', text: 'nope' });
    expect((await p).ok.slug).toBe('hand');
  });

  it('open opens the board in the editor', async () => {
    const { B, sock, run } = start();
    const p = run('open');
    await answer(sock, 'get', handDoc);
    await answer(sock, 'stat', { slug: 'hand', modified: 1 });
    expect((await p).ok).toBe('full screen');
    expect(B.isOpen()).toBe(true);
    expect(B.current().name).toBe('Hand');
  });

  it('open says where a board with a place went when the browser is elsewhere', async () => {
    const { sock, run } = start();
    const p = run('open');
    await answer(sock, 'get', { ...handDoc, target: { kind: 'page', path: '/dashboard' } });
    await answer(sock, 'stat', { slug: 'hand', modified: 1 });
    expect((await p).ok).toBe('full screen (it belongs on /dashboard)');
  });

  it('create keeps the place it was given', async () => {
    const { run, sock } = start();
    const p = run('create_component');
    await answer(sock, 'list', []);
    const save = await answer(sock, 'save', { slug: 'plan-card', files: [] });
    expect(save.params.doc.target).toEqual({ kind: 'component', path: '/billing', selector: 'section.plans', relation: 'after' });
    await p;
  });
});

it('limits image layers to gradients and exact board assets, even in keyframes', () => {
  const B = boot(), path = 'assets/' + 'a'.repeat(32) + '.png';
  for (const prop of ['backgroundImage', 'maskImage']) {
    for (const value of ['url('+path+')', 'url("'+path+'")', 'linear-gradient(red, blue), url('+path+')']) {
      expect(B.sanitizeStyle({[prop]:value}).style[prop]).toBe(value);
    }
    for (const value of ['url(https://example.org/a)', 'url(data:image/png;base64,AAAA)', 'url(../'+path+')',
      'url('+path+'?v)', 'url('+path+'.svg)', "url('"+path+"')", 'url( '+path+')', 'url('+path+'), URL(x)',
      'linear-gradient(url(x), blue)', 'image("other.png")', 'url('+path+')\n', 'var(--image)', 'url(assets/a.png)', 'linear-gradient(red, blue) image("x")', 'linear-gradient(red, blue),',
      'linear-gradient(red, rgb(0,0,0)', 'linear-gradient(red, blue))', 'linear-gradient(red, /*blue)']) {
      expect(B.sanitizeStyle({[prop]:value}).dropped, value).toEqual([prop]);
    }
  }
  for (const prop of ['filter','cursor','clipPath','background','constructor']) {
    expect(B.sanitizeStyle({[prop]:'url('+path+')'}).dropped).toEqual([prop]);
  }
  for (const prop of ['filter','animation','transition','transform','clipPath','maskSize','mixBlendMode']) {
    for (const v of ['/*', '*/ fixed', '"open', "'open", 'red\n', 'red\\', 'a;top:0', 'a}body{',
      'image-set("https://evil.test/b.png" 1x)', 'cross-fade(red,blue)', 'a'.repeat(401)]) {
      expect(B.sanitizeStyle({[prop]:v}).dropped, prop + v).toEqual([prop]);
    }
  }
});

it('compiles scoped keyframes and rejects invalid names, offsets and declarations as a unit', () => {
  const B = boot(), doc = B.normalize({root:{id:'hero',kind:'frame',children:[],style:{animationName:'fade'}}});
  const frames = doc.root.keyframes = {name:'fade',stops:['from',25,'50%','to'].map(offset=>({offset,style:{opacity:'0'}}))};
  expect(B.compileCSS(doc)).toContain('@keyframes agb-hero-fade{from{opacity:0;}25%{opacity:0;}50%{opacity:0;}to{opacity:0;}}');
  expect(B.compileCSS(doc)).toContain('animation-name:agb-hero-fade;');
  for (const patch of [{name:'fade}body{'},{name:'1x'},{name:'none'}, {stops:[]}, {stops:[{offset:25,style:{}}]}, {stops:[{offset:['25'],style:{opacity:1}}]},
    ...['101%', '-1', '50%}body{', 'calc(1%)'].map(offset=>({stops:[{offset,style:{opacity:'1'}}]})),
    ...[{filter:'/*',opacity:'1'},{maskImage:'url(bad)'},{transform:'scale(1);top:0'}, {behavior:'x'}].map(style=>({stops:[{offset:0,style}]}))]) {
    doc.root.keyframes = {...frames,...patch};
    expect(B.compileCSS(doc)).not.toContain('@keyframes');
    expect(B.validate(doc).join(' ')).toContain('hero');
    expect(()=>B.normalize(doc)).toThrow();
  }
});
