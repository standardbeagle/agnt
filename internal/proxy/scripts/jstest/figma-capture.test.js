// @vitest-environment node
import { afterEach, it, expect, vi } from 'vitest';
import { loadModules, moduleOrder, withLazyEditor } from './load-bundle.js';
const modules = withLazyEditor(moduleOrder()).filter((n) =>
  /^(frames|core|ui-tokens|shadow-root|ui-kit|utils|page-dom|toast|board-place|style-editor-loader|style-editor)$/.test(
    n
  )
);
let rt;
afterEach(() => rt.close());
function boot(html, css = '') {
  rt = loadModules(modules, {
    html: '<!doctype html><style>' + css + '</style><main>' + html + '</main>',
    before(w) {
      w.console.log = w.console.warn = () => {};
      w.Element.prototype.getBoundingClientRect = w.Range.prototype.getBoundingClientRect = () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        width: 100,
        height: 20
      });
      w.Range.prototype.getClientRects = () => [{ top: 1 }, { top: 2 }, { top: 20 }];
    }
  });
  const w = rt.window,
    root = w.document.querySelector('main'),
    computed = w.getComputedStyle;
  w.getComputedStyle = (el, pseudo) => computed(el, pseudo === '::placeholder' ? undefined : pseudo);
  rt.runScript('figma-capture');
  const capture = async (source) =>
    (await w.__devtool_style_editor._loadExtension('figma-capture')).capture(root, source);
  return { w, root, capture };
}
it('form privacy covers the entire result', async () => {
  const { root, capture } = boot(
    '<input value="private-markup" placeholder="Name"><input type=password value="private-pass"><textarea>private-text</textarea><select><option>private-option</option></select><p contenteditable><span>private-edit</span></p><input type=submit value="Join"><a href="private-link" title="private-title" data-id="private-id">Hello</a>'
  );
  for (const field of root.querySelectorAll('input:not([type=submit]),textarea')) {
    field.value = 'private-typed';
    Object.defineProperty(field, 'value', {
      get() {
        throw Error('Read typed value');
      }
    });
  }
  const data = await capture();
  expect(JSON.stringify(data)).not.toContain('private');
  expect(data.snapshot.root.children[0].field.blanked).toBe(true);
  expect(data.snapshot.root.children[0].children[0].text).toBe('Name');
  expect(data.snapshot.root.children[5].children[0].text).toBe('Join');
  expect(data.snapshot.root.children[6].children[0].lines).toBe(2);
});
it('hidden content left out', async () => {
  const { capture } = boot(
    '<div style="display:none">private</div><div style="opacity:0"><img alt="private">private</div><div style="visibility:hidden">private</div>'
  );
  const result = await capture();
  expect(JSON.stringify(result)).not.toContain('private');
  expect(result.snapshot.root.children).toHaveLength(2);
  expect(result.snapshot.limits.filter((l) => l.property === 'display')).toHaveLength(1);
});
it('omits masked generated and SVG text from the entire capture', async () => {
  const { w, root, capture } = boot('<svg><text>sentinel<tspan>sentinel</tspan></text></svg>');
  const computed = w.getComputedStyle;
  w.getComputedStyle = (el, pseudo) => {
    const generated = el === root && ['::before', '::after'].includes(pseudo);
    if (!generated && (pseudo || !['text', 'tspan'].includes(el.localName))) return computed(el, pseudo);
    const style = computed(el);
    const get = style.getPropertyValue.bind(style);
    style.getPropertyValue = (k) => k === '-webkit-text-security' ? 'disc' : get(k);
    if (generated) style.content = pseudo === '::before' ? '"sentinel"' : '"sentinel" counter(item)';
    return style;
  };
  const result = await capture();
  expect(JSON.stringify(result)).not.toContain('sentinel');
  expect(result.snapshot.limits.some((l) => l.did === 'Kept text inside the vector.')).toBe(false);
  const masked = result.snapshot.limits.filter((l) => l.why === 'The page masks this text.');
  expect(masked.map((l) => l.property)).toEqual(['::before', '::after', '-webkit-text-security', '-webkit-text-security']);
  expect(masked.every((l) => l.did === 'Left out the text.')).toBe(true);
});
it('a closed details hides everything except its summary', async () => {
  const { capture } = boot(
    '<details>private<summary>More</summary><p>private</p></details><details open><summary>Less</summary><p>shown</p></details>'
  );
  const { snapshot } = await capture();
  expect(JSON.stringify(snapshot)).not.toContain('private');
  expect(JSON.stringify(snapshot)).toContain('shown');
  expect(JSON.stringify(snapshot)).toContain('More');
  expect(snapshot.limits.find((l) => l.property === 'open')).toMatchObject({ why: 'The closed part was left out.' });
  expect(snapshot.limits.some((l) => l.property === 'content-visibility')).toBe(false);
});
it('a hidden element keeps its box and nothing that names it', async () => {
  const { capture } = boot(
    '<p>shown</p><div id="secret-id" class="secret-class" style="visibility:hidden" aria-label="secret label">secret text</div>'
  );
  const { snapshot } = await capture();
  expect(JSON.stringify(snapshot)).not.toContain('secret');
  expect(snapshot.root.children.filter((n) => n.hidden)).toHaveLength(1);
});
it('one declaration is one variable, whichever selector branch matched', async () => {
  const { capture } = boot(
    '<p class="a">one</p><p class="b">two</p>',
    '.a, .b { --ink: #123456 } p { color: var(--ink) }'
  );
  const { snapshot } = await capture();
  expect(snapshot.customProps.map((t) => t.name)).toEqual(['--ink']);
});
it('pre-line keeps line breaks and collapses the rest', async () => {
  const { capture } = boot('<p style="white-space:pre-line">One   two  \n   three</p>');
  const { snapshot } = await capture();
  expect(snapshot.root.children[0].children[0].text).toBe('One two\nthree');
});
it('svg sanitised', async () => {
  const { capture } = boot(
    '<svg viewBox="0 0 10 10"><style>.x{fill:red}</style><foreignObject>private</foreignObject><script>private</script><circle id="dot" onclick="private()"/><use href="#dot"/><use href="https://private"/><text>Hi</text></svg>'
  );
  const { snapshot } = await capture();
  const svg = snapshot.root.children[0].svg;
  expect(svg).not.toMatch(/private|onclick|<style|foreignObject|<script/);
  expect(svg).toContain('href="#dot"');
  expect(svg).toContain('viewBox');
  expect(snapshot.limits.some((l) => l.why.includes('fonts'))).toBe(true);
});
it('uncertain cascade gives no declaration', async () => {
  const { capture } = boot('<p class="a">test</p>', 'p {color:red} :is(.a){color:blue}');
  expect((await capture()).snapshot.root.children[0].declared.color).toBeUndefined();
});
it('varDecl dropped on mismatch', async () => {
  const { capture, w } = boot('<p>test</p>', ':root{--gap:8px}p{padding-left:var(--gap)}');
  const computed = w.getComputedStyle;
  w.getComputedStyle = (el, pseudo) => {
    const style = computed(el, pseudo),
      get = style.getPropertyValue.bind(style);
    if (!pseudo) style.getPropertyValue = (k) => (k === 'padding-left' ? '16px' : get(k));
    return style;
  };
  const d = (await capture()).snapshot.root.children[0].declared['padding-left'];
  expect(d.value).toBe('var(--gap)');
  expect(d.varDecl).toBeUndefined();
});
it('local tokens win and source locations are batched', async () => {
  const { capture, w } = boot('<p>test</p>', ':root{--gap:8px}p{--gap:12px;padding-left:var(--gap)}');
  const computed = w.getComputedStyle;
  w.getComputedStyle = (el, pseudo) => {
    const style = computed(el, pseudo),
      get = style.getPropertyValue.bind(style);
    if (!pseudo) style.getPropertyValue = (k) => (k === 'padding-left' ? '12px' : get(k));
    return style;
  };
  const batch = vi.fn(() => ({ locationFor: () => ({ file: 'card.css', line: 2, column: 1 }) }));
  const { snapshot } = await capture({ batch });
  const d = snapshot.root.children[0].declared['padding-left'];
  expect(snapshot.decls[d.varDecl]).toMatchObject({ selector: 'p', source: 'card.css', line: 2 });
  expect(batch).toHaveBeenCalledOnce();
});
it('effects restored when capture throws', async () => {
  const { root, capture } = boot('<p>test</p>');
  const effect = { target: root };
  root.getAnimations = () => [{ effect }];
  root.firstChild.getBoundingClientRect = () => {
    expect(effect.target).toBeNull();
    throw Error('walk failed');
  };
  await expect(capture()).rejects.toThrow('walk failed');
  expect(effect.target).toBe(root);
});

it('embedded image bytes are deduplicated and the plan only sees IDs', async () => {
  const image =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const { w, capture } = boot('<img src="' + image + '"><img src="' + image + '"><img src="/missing">');
  w.URL.createObjectURL = () => 'blob:image';
  w.URL.revokeObjectURL = vi.fn();
  w.Image = class {
    naturalWidth = 1;
    naturalHeight = 1;
    async decode() {}
  };
  w.fetch = vi.fn(async () => ({ ok: false }));
  const { snapshot, images } = await capture();
  expect(images).toEqual([{ id: 'img1', alt: '', from: 'n2', dataURL: image }]);
  expect(snapshot.images.img1).toEqual({ mime: 'image/png', bytes: 68, w: 1, h: 1 });
  expect(JSON.stringify(snapshot)).not.toContain('base64');
  expect(snapshot.limits.some((l) => l.why.includes('could not be read'))).toBe(true);
  rt.runScript('figma-plan');
  const api = await w.__devtool_style_editor._loadExtension('figma-plan');
  const plan = api.build(snapshot);
  expect(plan.root.children.slice(0, 2).map((n) => n.fills.at(-1).img)).toEqual(['img1', 'img1']);
});
it('CSS escapes decode before inline generated content joins a text run', async () => {
  const { root, w, capture } = boot('Page');
  const computed = w.getComputedStyle;
  const pseudo = w.document.createElement('span').style;
  pseudo.cssText = 'display:inline; content:"\\2605 "; color:rgb(255, 0, 0)';
  w.getComputedStyle = (el, key) => (el === root && key === '::before' ? pseudo : computed(el, key));
  const { snapshot } = await capture();
  expect(snapshot.root.before.content).toBe('★');
  rt.runScript('figma-plan');
  const plan = (await w.__devtool_style_editor._loadExtension('figma-plan')).build(snapshot);
  expect(plan.root.children[0].text.chars).toBe('★Page');
});
it('an unreadable sheet cannot supply provenance', async () => {
  const { w, capture } = boot('Sample', 'main{color:red}');
  const sheet = w.document.styleSheets[0];
  Object.defineProperty(sheet, 'cssRules', {
    get() {
      throw Error('Unreadable');
    }
  });
  const { snapshot } = await capture();
  expect(snapshot.root.declared.color).toBeUndefined();
  expect(snapshot.unreadable).toBe(true);
  expect(snapshot.limits).toContainEqual(expect.objectContaining({ property: 'stylesheet' }));
});
it('refuses a disconnected root and agnt UI', async () => {
  const { root, capture } = boot('Sample');
  root.id = '__devtool-root';
  await expect(capture()).rejects.toThrow(/agnt/);
  root.remove();
  await expect(capture()).rejects.toThrow(/no longer/);
});

it('binds the color in a mixed border shorthand but not the width', async () => {
  const { w, capture } = boot(
    '<aside>Example</aside>',
    ':root{--line:rgb(0, 0, 0)} aside {border:1px solid var(--line)}'
  );
  const computed = w.getComputedStyle;
  w.getComputedStyle = (el, pseudo) => {
    const style = computed(el, pseudo),
      get = style.getPropertyValue.bind(style);
    if (!pseudo)
      style.getPropertyValue = (k) => {
        if (k === '--line' || /^border-\w+-color$/.test(k)) return 'rgb(0, 0, 0)';
        if (/^border-\w+-width$/.test(k)) return '1px';
        return get(k);
      };
    return style;
  };
  const { snapshot } = await capture();
  const child = snapshot.root.children[0];
  expect(child.declared['border-top-color']).toMatchObject({
    value: 'var(--line)',
    varDecl: expect.stringContaining('--line')
  });
  expect(child.declared['border-top-width'].varDecl).toBeUndefined();
  rt.runScript('figma-plan');
  const p = (await w.__devtool_style_editor._loadExtension('figma-plan')).build(snapshot);
  expect(p.root.children[0].role).toBe('direct');
  expect(snapshot.customProps[0]).toMatchObject({ name: '--line', kind: 'color' });
  expect(p.root.children[0].strokes[0].var).toBe(child.declared['border-top-color'].varDecl);
});
it('keeps display contents children, blanks native boxes and skips agnt UI', async () => {
  const { capture, w } = boot(
    '<div style="display:contents"><p>First</p></div><input type=checkbox><div id="__devtool-layer">Tools</div><canvas>Fallback</canvas>'
  );
  const { snapshot } = await capture();
  expect(snapshot.root.children.map((n) => n.tag)).toEqual(['p', 'input', 'canvas']);
  expect(snapshot.limits.map((l) => l.property)).toEqual(expect.arrayContaining(['display', 'checkbox', 'canvas']));
  rt.runScript('figma-plan');
  const p = (await w.__devtool_style_editor._loadExtension('figma-plan')).build(snapshot);
  expect(p.root.children[1]).toMatchObject({
    role: 'placeholder',
    name: 'input',
    fills: [{ type: 'SOLID', color: { r: 0.898, g: 0.9059, b: 0.9216 } }]
  });
});
it('an ordinary labelled icon loses nothing, a scripted or external one says so', async () => {
  const notes = async (svg) => {
    const { snapshot } = await boot(svg).capture();
    return snapshot.limits.filter((l) => l.property === 'svg').map((l) => l.did);
  };
  expect(
    await notes('<svg class="icon" aria-hidden="true" data-x="1"><title>Done</title><circle r="4" style="fill:red"/></svg>')
  ).toEqual([]);
  expect(await notes('<svg><circle r="4"><animate attributeName="r"/></circle></svg>')).toHaveLength(1);
  expect(await notes('<svg><use href="https://example.test/a.svg#x"/></svg>')).toHaveLength(1);
});
it('keeps decoration and stroke colors that match the probe but differ from the text', async () => {
  const { w, root, capture } = boot('<p>Example</p>');
  const computed = w.getComputedStyle;
  w.getComputedStyle = (el, pseudo) => {
    const style = computed(el, pseudo);
    if (pseudo) return style;
    const values = {
      color: el === root.firstChild ? 'rgb(255, 0, 0)' : 'rgb(0, 0, 0)',
      'text-decoration-color': 'rgb(0, 0, 0)',
      '-webkit-text-stroke-color': 'rgb(0, 0, 0)',
      'text-decoration-line': el === root.firstChild ? 'underline' : 'none',
      '-webkit-text-stroke-width': el === root.firstChild ? '1px' : '0px'
    };
    const keys = [...Array.from(style), ...Object.keys(values)];
    keys.getPropertyValue = (key) => values[key] || style.getPropertyValue(key);
    return keys;
  };
  const { snapshot } = await capture();
  rt.runScript('figma-plan');
  const plan = (await w.__devtool_style_editor._loadExtension('figma-plan')).build(snapshot);
  expect(plan.limits.map((l) => l.property)).toEqual(
    expect.arrayContaining(['text-decoration-color', '-webkit-text-stroke-color'])
  );
});
it('leaves out masked text and reports it once', async () => {
  const { w, root, capture } = boot('<p>private</p>');
  const computed = w.getComputedStyle;
  w.getComputedStyle = (el, pseudo) => {
    if (el !== root.firstChild || pseudo) return computed(el, pseudo);
    const style = computed(el);
    const keys = [...Array.from(style), '-webkit-text-security'];
    keys.getPropertyValue = (key) => key === '-webkit-text-security' ? 'disc' : style.getPropertyValue(key);
    return keys;
  };
  const { snapshot } = await capture();
  expect(JSON.stringify(snapshot)).not.toContain('private');
  rt.runScript('figma-plan');
  const plan = (await w.__devtool_style_editor._loadExtension('figma-plan')).build(snapshot);
  expect(plan.limits.filter((l) => l.property === '-webkit-text-security')).toHaveLength(1);
});

it('redacts image URLs before truncating a wide color conversion limit', async () => {
  const { w, root, capture } = boot('');
  w.CanvasRenderingContext2D = class {};
  w.HTMLCanvasElement.prototype.getContext = () => ({
    set fillStyle(value) { this.color = value.startsWith('oklch(') ? '#ff0000' : value; },
    get fillStyle() { return this.color; },
    measureText: () => ({ width: 10 })
  });
  w.fetch = vi.fn(async () => ({ ok: false }));
  const computed = w.getComputedStyle;
  const image = 'url("/private.png?ticket=' + 'x'.repeat(300) + '"), linear-gradient(oklch(0.7 0.2 30), white)';
  w.getComputedStyle = (el, pseudo) => {
    const style = computed(el, pseudo);
    const get = style.getPropertyValue.bind(style);
    if (el === root && !pseudo) style.getPropertyValue = (k) => k === 'background-image' ? image : get(k);
    return style;
  };
  const { snapshot } = await capture();
  expect(snapshot.limits).toContainEqual(expect.objectContaining({
    property: 'background-image', css: 'url(...), linear-gradient(oklch(0.7 0.2 30), white)'
  }));
  expect(JSON.stringify(snapshot)).not.toContain('private.png');
});

it('leaves mirrored values out of field attributes and layer names', async () => {
  const { w, root, capture } = boot(
    '<input data-component="Search" placeholder="Find"><textarea id="Memo"></textarea>' +
    '<select class="Choice"></select><div contenteditable class="Editor">private</div><button>Save</button>'
  );
  for (const field of root.children) {
    for (const key of ['aria-label', 'role', 'alt', 'title']) field.setAttribute(key, 'private');
  }
  const { snapshot } = await capture();
  expect(snapshot.root.children[0].field).toMatchObject({ type: 'text', placeholder: 'Find' });
  rt.runScript('figma-plan');
  const p = (await w.__devtool_style_editor._loadExtension('figma-plan')).build(snapshot);
  expect(JSON.stringify({ snapshot, p })).not.toContain('private');
  expect(p.root.children.map((n) => n.name)).toEqual(['Search', 'Memo', 'Choice', 'Editor', 'button']);
});

it('preserves the position of visible descendants and lets one be selected directly', async () => {
  const { w, root, capture } = boot(
    '<div style="visibility:hidden;background:red">private<span style="visibility:visible">Available</span></div>' +
    '<div style="opacity:0"><span style="visibility:visible">private</span></div>' +
    '<div style="display:none"><span style="visibility:visible">private</span></div>' +
    '<div style="content-visibility:hidden"><span style="visibility:visible">private</span></div>'
  );
  const computed = w.getComputedStyle;
  w.getComputedStyle = (el, pseudo) => {
    const style = computed(el, pseudo);
    if (el === root.lastElementChild && !pseudo) Object.defineProperty(style, 'contentVisibility', { value: 'hidden' });
    return style;
  };
  const span = root.querySelector('span');
  span.getBoundingClientRect = () => ({ x: 17, y: 8, left: 17, top: 8, width: 70, height: 12 });
  const { snapshot } = await capture();
  expect(JSON.stringify(snapshot)).not.toContain('private');
  rt.runScript('figma-plan');
  const api = await w.__devtool_style_editor._loadExtension('figma-plan');
  const frame = api.build(snapshot).root.children[0];
  expect(snapshot.limits.filter((l) => l.property === 'content-visibility')).toHaveLength(1);
  expect(frame.visible).not.toBe(false);
  expect(frame.fills).toEqual([]);
  expect(frame.children[0]).toMatchObject({ x: 17, y: 8 });
  expect(frame.children[0].children[0].text.chars).toBe('Available');
  const direct = await (await w.__devtool_style_editor._loadExtension('figma-capture')).capture(span);
  expect(api.build(direct.snapshot).root.children[0].text.chars).toBe('Available');
});

it.each(['', 'Outer'])('keeps display:contents text styles and bindings beside "%s"', async (prefix) => {
  const { w, capture } = boot(prefix + '<span>Red</span>',
    'span{display:contents;--ink:rgb(255, 0, 0);color:var(--ink);font-size:24px;font-family:Inter}');
  const computed = w.getComputedStyle;
  w.getComputedStyle = (el, pseudo) => {
    const style = computed(el, pseudo);
    const get = style.getPropertyValue.bind(style);
    if (el.localName === 'span' && !pseudo)
      style.getPropertyValue = (k) => k === 'color' || k === '--ink' ? 'rgb(255, 0, 0)' : get(k);
    return style;
  };
  const { snapshot } = await capture();
  const run = snapshot.root.children.at(-1);
  expect(snapshot.decls[run.declared.color.declId].selector).toBe('span');
  rt.runScript('figma-plan');
  const p = (await w.__devtool_style_editor._loadExtension('figma-plan')).build(snapshot);
  const layer = p.root.children[0];
  expect(layer.text.chars).toBe(prefix + 'Red');
  const style = prefix ? layer.text.ranges[0] : layer.text;
  expect(style).toMatchObject({ size: 24, font: { families: ['Inter'] } });
  const fill = (prefix ? style : layer).fills[0];
  expect(fill).toMatchObject({ color: { r: 1, g: 0, b: 0 }, var: run.declared.color.varDecl });
  expect(p.vars).toHaveLength(1);
  if (!prefix) expect(layer.inv.fontSize.declId).toBe(run.declared['font-size'].declId);
});
