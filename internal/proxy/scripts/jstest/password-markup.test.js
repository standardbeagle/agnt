// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// Markup and attribute maps that leave the page never carry a password
// input's value attribute. Pages that mirror the typed value into the
// attribute (React controlled inputs) would otherwise put the password in the
// mutation log, DOM captures, element inspection, audits and the context sent
// from Design and Inspect.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules, moduleOrder, wait, withLazyEditor } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const FORM = '<form id="login" class="card"><input id="user" value="alice"><div><input id="pw" type="Password" value="hunter2"></div></form>';

async function page(html, modules, before) {
  const names = new Set(['frames', 'core', 'utils', ...modules]);
  rt = loadModules(withLazyEditor(moduleOrder()).filter((n) => names.has(n)), {
    html: `<!doctype html><html><body>${html}</body></html>`,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0);
      win.cancelAnimationFrame = (id) => clearTimeout(id);
      if (before) before(win);
    },
  });
  expect(rt.errors).toEqual({});
  const doc = rt.window.document;
  if (doc.readyState === 'loading') await new Promise((r) => doc.addEventListener('DOMContentLoaded', r));
  for (const s of rt.sockets) s.open();
  return rt.window;
}

// expectRedacted: what left the page names the field but not what was typed,
// and the page itself was not touched.
function expectRedacted(win, sent) {
  const text = JSON.stringify(sent);
  expect(text).toContain('[redacted]');
  expect(text).not.toContain('hunter2');
  const live = win.document.getElementById('pw');
  if (live) expect(live.getAttribute('value')).toBe('hunter2');
}

const sent = (type) => rt.sockets.flatMap((s) => s.sent).filter((m) => m && m.type === type).map((m) => m.data);

describe('helpers', () => {
  it('a page without a password value is never copied', async () => {
    const win = await page('<form id="f"><input value="alice"><input type="password"></form>', []);
    const copies = [];
    win.Document.prototype.importNode = () => { copies.push('importNode'); };
    win.Node.prototype.cloneNode = () => { copies.push('cloneNode'); };
    const f = win.document.getElementById('f');
    expect(win.__devtool_utils.passwordSafeOuterHTML(f)).toBe(f.outerHTML);
    expect(win.__devtool_utils.passwordSafeInnerHTML(f)).toBe(f.innerHTML);
    expect(copies).toEqual([]);
  });

  it('a preview of redacted markup gets the values of the live form back', async () => {
    const win = await page('<form id="f"><input type="password" name="old" value="hunter2"><input type="password" value="second"></form>', []);
    const u = win.__devtool_utils;
    const live = win.document.getElementById('f');
    const preview = live.cloneNode(false);
    preview.innerHTML = u.passwordSafeInnerHTML(live);
    expect(preview.innerHTML).not.toContain('hunter2');
    u.restorePasswordValues(preview, live);
    expect(preview.innerHTML).toBe(live.innerHTML);
    // An option in another order still pairs by name.
    preview.innerHTML = '<input type="password" value="new"><input type="password" name="old" value="[redacted]">';
    u.restorePasswordValues(preview, live);
    expect([...preview.querySelectorAll('input')].map((i) => i.getAttribute('value'))).toEqual(['new', 'hunter2']);
  });

  it('a field shown as text stays redacted, and gets its value back in a preview', async () => {
    const win = await page(FORM, []);
    const u = win.__devtool_utils;
    const live = win.document.getElementById('login');
    const pw = win.document.getElementById('pw');
    pw.type = 'text';
    expectRedacted(win, u.passwordSafeOuterHTML(live));
    expect(u.exportAttrValue(pw, pw.getAttributeNode('value'))).toBe('[redacted]');
    const clone = live.cloneNode(true);
    u.redactPasswordValueAttrs(clone, live);
    expectRedacted(win, clone.outerHTML);
    expect(clone.outerHTML).toContain('value="alice"');
    const preview = live.cloneNode(false);
    preview.innerHTML = u.passwordSafeInnerHTML(live);
    u.restorePasswordValues(preview, live);
    expect(preview.innerHTML).toBe(live.innerHTML);
    // The preview goes into the page, where captures and the mutation log see it.
    expectRedacted(win, u.passwordSafeOuterHTML(preview));
  });

  it('a password inside noscript is redacted, and does not shift the others', async () => {
    const win = await page(`<div id="w"><noscript><input type="password" value="hunter2"></noscript>${FORM}</div>`, []);
    const html = win.__devtool_utils.passwordSafeOuterHTML(win.document.getElementById('w'));
    expectRedacted(win, html);
    expect(html).toContain('value="alice"');
  });

  it('the copy runs no custom element constructor in the page', async () => {
    const win = await page('', []);
    let built = 0;
    win.customElements.define('x-field', class extends win.HTMLElement { constructor() { super(); built++; } });
    win.document.body.innerHTML = `<x-field>${FORM}</x-field>`;
    expect(built).toBe(1);
    expectRedacted(win, win.__devtool_utils.passwordSafeOuterHTML(win.document.body));
    expect(built).toBe(1);
  });
});

describe('mutation log', () => {
  it('redacts a nested password value in added and removed subtrees', async () => {
    const win = await page('<main id="app"></main>', ['mutation']);
    await wait();
    const holder = win.document.createElement('section');
    holder.id = 'holder';
    holder.innerHTML = FORM;
    win.document.body.appendChild(holder);
    await wait();
    const history = () => win.__devtool_mutations.getHistory(500);
    const added = history().find((m) => m.mutation_type === 'added' && m.added[0].id === 'holder');
    expectRedacted(win, added);
    expect(added.added[0].html).toContain('value="alice"');

    // Short enough for the 200 characters kept of a removed node.
    win.document.getElementById('pw').remove();
    await wait();
    const removed = history().find((m) => m.mutation_type === 'removed');
    expectRedacted(win, removed);
    expect(JSON.stringify(history())).not.toContain('hunter2');
  });
});

describe('captures, inspection and audits', () => {
  it('captureDOM', async () => {
    const win = await page(FORM, ['capture']);
    const dom = win.__devtool_capture.captureDOM();
    expectRedacted(win, dom);
    expect(dom.snapshot).toContain('value="alice"');
  });

  it('captureDOMSnapshot', async () => {
    const win = await page(FORM, ['diagnostics']);
    expectRedacted(win, win.__devtool_diagnostics.captureDOMSnapshot());
  });

  it('getElementInfo', async () => {
    const win = await page(FORM, ['inspection']);
    const info = (sel) => win.__devtool_inspection.getElementInfo(sel).attributes;
    expect(info('#pw').value).toBe('[redacted]');
    expect(info('#user').value).toBe('alice');
  });

  it('the built-in accessibility audit', async () => {
    const win = await page('<input id="pw" type="password" value="hunter2">', ['audit-utils', 'accessibility']);
    expectRedacted(win, await win.__devtool_accessibility.auditAccessibility({ useBasic: true, raw: true }));
  });

  it.each([true, false])('the axe audit (raw: %s), whose own node.html is raw markup', async (raw) => {
    const win = await page(FORM, ['audit-utils', 'accessibility'], (w) => {
      w.axe = {
        version: 'stub',
        // As axe answers: element is there only when elementRef asks for it.
        run: (context, options) => {
          const el = w.document.getElementById('pw');
          const node = { target: ['#pw'], html: el.outerHTML };
          if (options.elementRef) node.element = el;
          return Promise.resolve({ passes: [], incomplete: [],
            violations: [{ id: 'label', impact: 'critical', help: 'label', nodes: [node] }] });
        },
      };
    });
    expectRedacted(win, await win.__devtool_accessibility.auditAccessibility({ mode: 'standard', raw }));
  });

  it('the DOM audit', async () => {
    const field = '<input id="pw" type="password" value="hunter2">'; // a duplicated id is reported with its markup
    const win = await page(field + field, ['audit-utils', 'audit-dom']);
    expectRedacted(win, win.__devtool_audit_dom.auditDOMComplexity());
  });
});

describe('Design and Inspect context', () => {
  const DESIGN = ['ui-tokens', 'shadow-root', 'ui-kit', 'toast', 'override-store', 'design'];

  it.each(['login', 'pw'])('the design request for #%s', async (id) => {
    // The second form is the exemplar; the paddings make a Compact option.
    const win = await page('<style>.card { padding: 16px } .tight { padding: 4px }</style>' +
      `<div>${FORM}</div><form class="card"><input type="password" value="hunter2"></form><p class="tight">a</p>`, DESIGN);
    win.__devtool_design.start();
    win.__devtool_design.selectElement(win.document.getElementById(id));
    const states = sent('design_state');
    expect(states).toHaveLength(1);
    expectRedacted(win, states);
    if (id === 'login') {
      expect(states[0].originalHTML).toContain('[redacted]');
      expect(states[0].exemplars[0]).toContain('[redacted]');
    }
    expect(states[0].contextHTML).toContain('[redacted]');

    if (id === 'login') {
      // An instant option is shown: its markup goes out with a chat message.
      expect(states[0].instantVariants.length).toBeGreaterThan(0);
      win.__devtool_design.chat('make it calmer');
      expect(sent('design_chat').at(-1).currentHTML).toContain('[redacted]');
    } else {
      // Shipping sends the option inside the element's own opening tag.
      win.__devtool_design.addAlternative('');
      win.__devtool_design.applyAlternative(1);
      win.__devtool_design.ship({ force: true });
      expect(sent('design_chat').at(-1).currentHTML).toContain('[redacted]');
    }
    expect(JSON.stringify(rt.sockets.flatMap((s) => s.sent))).not.toContain('hunter2');
    expect(Object.values(win.sessionStorage).join()).not.toContain('hunter2');
  });

  it('the resize metadata', async () => {
    const win = await page(FORM, [...DESIGN, 'overlay', 'transform']);
    win.__devtool_transform.revert(win.document.getElementById('pw'), 'o1', {}, {}, { width: '10px' });
    const edits = sent('design_edit');
    expect(edits).toHaveLength(1);
    expect(edits[0].metadata.attributes.value).toBe('[redacted]');
  });

  it.each(['password', 'text'])('the React props of a password field (type now: %s)', async (type) => {
    const win = await page('<div id="wrap"><input id="pw" type="password" value="hunter2"></div><input id="user" value="alice">',
      ['ui-tokens', 'shadow-root', 'ui-kit', 'page-dom', 'toast', 'palette', 'react-component',
        'style-editor-loader', 'style-editor', 'override-store']);
    const editor = await win.__devtool_style_editor.ensure();
    const doc = win.document;
    const pw = doc.getElementById('pw');
    pw.type = type;
    const props = { value: 'hunt', defaultValue: '', label: 'Password', onChange() {}, form: { user: 'alice', secret: ['hunter2'] },
      input: { type: 'password', value: 'hunte' } };
    const sent = editor.serializeProps(props, pw);
    // value: what the component held a moment ago; secret: what is typed now.
    expect(sent).toEqual({ value: '[redacted]', defaultValue: '', label: 'Password', onChange: '[Function]',
      form: { user: 'alice', secret: ['[redacted]'] }, input: { type: 'password', value: '[redacted]' } });
    expect(props.value).toBe('hunt');
    // Named like one, though no field on the page holds it any more; and inside
    // a longer text.
    expect(editor.serializeProps({ values: { password: 'old', confirmPassword: 'old', showPassword: true }, url: '/x?p=hunter2' }, doc.body))
      .toEqual({ values: { password: '[redacted]', confirmPassword: '[redacted]', showPassword: true }, url: '/x?p=[redacted]' });
    // A form component around it, and an ordinary field.
    expect(editor.serializeProps({ initial: 'hunter2', value: 'x' }, doc.getElementById('wrap'))).toEqual({ initial: '[redacted]', value: 'x' });
    expect(editor.serializeProps({ value: 'alice', n: 3 }, doc.getElementById('user'))).toEqual({ value: 'alice', n: 3 });
  });

  it('the Inspect component context and removal excerpt', async () => {
    const win = await page(FORM, ['ui-tokens', 'shadow-root', 'ui-kit', 'page-dom', 'toast', 'palette',
      'style-editor-loader', 'style-editor', 'override-store']);
    const editor = await win.__devtool_style_editor.ensure();
    const pw = win.document.getElementById('pw');
    expectRedacted(win, editor.captureContextHTML(pw));
    expectRedacted(win, editor.captureContextHTML(win.document.documentElement));
    editor.open(pw);
    expect(editor.queueRemove(pw)).toBe(true);
    expectRedacted(win, editor.getChanges());
  });
});
