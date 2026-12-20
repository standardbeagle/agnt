// @vitest-environment node
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import api from '../figma-plan.js';
const { build, signature } = api;
let seq = 0;
function el(css = {}, children = [], options = {}) {
  return {
    id: 'n' + ++seq,
    tag: 'div',
    css: { display: 'block', ...css },
    children,
    declared: {},
    box: { x: 0, y: 0, w: 100, h: 20 },
    ...options
  };
}
function plan(root, extra = {}) {
  return build({ name: 'Card', root, ...extra });
}
const row = (children, css = {}) => el({ display: 'flex', ...css }, children);
const text = (text) => ({ text, lines: 1 });
function layers(n) {
  return [n, ...(n.children || []).flatMap(layers)];
}
it('flex row maps to HORIZONTAL with gap and padding', () => {
  expect(plan(row([el()], { 'column-gap': '12px', 'padding-top': '4px' })).root.layout).toMatchObject({
    mode: 'HORIZONTAL',
    itemSpacing: 12,
    paddingTop: 4
  });
});
it('space-evenly approximates and writes a limit', () => {
  const b = el();
  b.box.x = 125;
  const p = plan(row([el(), b], { 'justify-content': 'space-evenly' }));
  expect(p.root.layout.itemSpacing).toBe(25);
  expect(p.limits).toContainEqual(expect.objectContaining({ property: 'justify-content', tier: 'approximates' }));
});
it('margins fold into itemSpacing when equal, else wrap', () => {
  const kids = [0, 24, 48].map((y) => {
    const n = el({ 'margin-bottom': '4px' });
    n.box.y = y;
    return n;
  });
  const parent = el({}, kids);
  parent.box.h = 68;
  expect(plan(parent).root.layout.itemSpacing).toBe(4);
  kids[2].box.y = 50;
  kids[1].css['margin-bottom'] = '6px';
  expect(plan(parent).root.children[1]).toMatchObject({
    role: 'wrapper',
    name: 'margin',
    layout: { paddingBottom: 6 }
  });
});
it('names prefer data-component, then id, then component class, never a utility', () => {
  const n = el({}, [], {
    attrs: { 'data-component': 'Card' },
    idAttr: 'box',
    classes: ['bg-violet-900', 'p-2', 'card__title']
  });

  for (const key of ['attrs', 'idAttr', 'classes', 'tag']) {
    expect(plan(n).root.name).toBe({ attrs: 'Card', idAttr: 'box', classes: 'card__title', tag: 'div' }[key]);
    delete n[key];
  }
});
it('several backgrounds become fills in the paint order the probe recorded', () => {
  const p = plan(el({ 'background-color': '#fff', 'background-image': 'linear-gradient(#000, #fff), url(img1)' }), {
    images: { img1: { mime: 'image/png', bytes: 32, w: 1, h: 1 } }
  });
  expect(p.root.fills.map((f) => f.type)).toEqual(['SOLID', 'IMAGE', 'GRADIENT_LINEAR']);
});
it('per-side border colours approximate with the dominant colour', () => {
  const p = plan(
    el({
      'border-top-width': '1px',
      'border-top-color': '#fff',
      'border-left-width': '3px',
      'border-left-color': '#000'
    })
  );
  expect(p.root.strokes[0].color.r).toBe(0);
  expect(p.limits[0].property).toBe('border-color');
});
it('text runs become one TEXT node with range styles', () => {
  const p = plan(el({}, [text('A '), el({ display: 'inline', 'font-weight': '700' }, [text('test')])]));
  expect(p.root.children).toHaveLength(1);
  expect(p.root.children[0].text).toMatchObject({
    chars: 'A test',
    ranges: [{ range: [2, 6], font: { weight: 700 } }]
  });
});
it('every unmapped property in the fixture has a limit entry', () => {
  const css = {
    'animation-name': 'slide',
    'transition-duration': '0s, 1s',
    'clip-path': 'circle(50%)',
    'writing-mode': 'vertical-rl'
  };
  const extra = { 'font-variant-caps': 'small-caps', hyphens: 'auto', unknown: 'x'.repeat(300) };
  const p = plan(el(css, [], { extra: { cursor: 'pointer', ...extra } }));
  expect(p.limits.map((l) => l.property).sort()).toEqual(Object.keys({ ...css, ...extra }).sort());
  for (const l of p.limits) {
    expect(l.css.length).toBeLessThanOrEqual(200);
    expect(l).toMatchObject({
      planNode: 's1',
      layer: 'div',
      did: expect.any(String),
      why: expect.any(String),
      tier: 'does not map'
    });
  }
});
it('wrapper placement properties move outward', () => {
  const p = plan(
    el({ display: 'grid', 'grid-template-columns': '100px' }, [
      el({ 'margin-left': '8px', 'outline-width': '2px' })
    ])
  );
  const wrapper = p.root.children[0];
  expect(wrapper.grid.col).toBe(0);
  expect(wrapper.children[0].grid).toBeUndefined();
  expect(wrapper.children[0].children[0].sizingH).toBe('FILL');
  expect(layers(p.root).map((n) => n.id)).toEqual(['s1', 's2', 's3', 's4']);
});
it('z-index freezes the parent', () => {
  const p = plan(row([el({ 'z-index': '2' }), el()]));
  expect(p.root.layout).toBeNull();
  expect(p.limits[0].property).toBe('z-index');
});
it('generated text joins inline content', () => {
  const n = el({}, [text('text')], {
    before: { css: { display: 'inline', color: '#fff' }, content: 'New ', declared: {} }
  });
  const p = plan(n);
  expect(p.root.children[0].text.chars).toBe('New text');
  expect(p.root.children[0].snapshotNodes[0]).toEqual({ id: n.id, pseudo: '::before', range: [0, 4] });
});
it('inline background is a limit', () => {
  const p = plan(el({}, [el({ display: 'inline', 'background-color': '#fff' }, [text('A')])]));
  expect(p.limits.find((l) => l.property === 'background-color')).toMatchObject({
    property: 'background-color',
    planNode: 's2'
  });
});
it('var binding only when declared', () => {
  const n = el({ 'background-color': '#123' });
  const token = { name: '--a', kind: 'color', value: '#123', resolved: '#123', declId: 't', selector: ':root' };
  const s = { customProps: [token, { ...token, value: 'var(--a)', aliasOf: 't', declId: 'b', name: '--b' }] };
  expect(plan(n, s).vars).toHaveLength(0);
  n.declared['background-color'] = { value: 'var(--b)', varDecl: 'b' };
  const p = plan(n, s);
  expect(p.root.fills[0].var).toBe('b');
  expect(p.vars.map((t) => t.declId)).toEqual(['b', 't']);
});
it('unbound var() is a limit', () => {
  const n = el({ 'background-color': '#123' });
  n.declared['background-color'] = { value: 'var(--a, #123)' };
  expect(plan(n).limits[0].why).toMatch(/fallback/);
});
it('a frame around a hugging layer hugs it too, and keeps both variables', () => {
  const tag = el(
    {
      display: 'block',
      'outline-style': 'solid',
      'outline-width': '2px',
      'outline-color': '#123456',
      'margin-left': '4px',
      'margin-top': '3px'
    },
    [text('New')],
    { declared: { 'outline-color': { value: 'var(--ink)', declId: 'd1', varDecl: 'ink' } } }
  );
  const p = plan(row([tag], { 'align-items': 'flex-start' }), {
    customProps: [{ name: '--ink', declId: 'ink', value: '#123456', kind: 'color', resolved: '#123456', selector: ':root' }]
  });
  const margin = p.root.children[0],
    outline = margin.children[0];
  expect([margin.name, outline.name]).toEqual(['margin', 'outline']);
  for (const n of [margin, outline, outline.children[0]]) expect(n.sizingH).toBe('HUG');
  expect(outline.strokes[0].var).toBe('ink');
  expect(p.limits.filter((l) => /^(outline-color|width)$/.test(l.property))).toEqual([]);
});
it('hidden layers carry no name, and text painted in another color is listed', () => {
  const p = plan(
    el({}, [
      el({ visibility: 'hidden' }, [], { hidden: true, classes: ['secret-offer'] }),
      el({ color: '#111' }, [text('Hi')], { extra: { '-webkit-text-fill-color': '#f00' } })
    ])
  );
  expect(p.root.children[0].name).toBe('hidden');
  expect(p.limits).toContainEqual(expect.objectContaining({ property: '-webkit-text-fill-color', css: '#f00' }));
});
it('a size that several rules set keeps what the browser measured', () => {
  const box = el({ width: '40px' }, [text('Hi')], { unsure: ['width'] });
  expect(plan(row([box])).root.children[0].sizingH).toBe('FIXED');
  const grid = el({ display: 'grid', 'grid-template-columns': '30px 70px' }, [el(), el()], {
    unsure: ['grid-template-columns']
  });
  expect(plan(grid).root.layout.cols).toEqual([
    { type: 'FIXED', value: 30 },
    { type: 'FIXED', value: 70 }
  ]);
});
it('rotated child geometry', () => {
  const p = plan(row([el({}, [], { turn: 90, box: { x: 40, y: -40, w: 20, h: 100 } })]));
  expect(p.root.layout).toBeNull();
  expect(p.root.children[0]).toMatchObject({ rotation: -90, x: 100, y: 0, w: 20, h: 100 });
});
it('wrapped text starts where its first line starts', () => {
  const words = { text: 'on three lines', lines: 3, box: { x: 0, y: 2, w: 90, h: 68 } };
  const p = plan(el({ 'font-size': '16px', 'line-height': '24px' }, [words], { box: { x: 0, y: 0, w: 100, h: 72 } }));
  expect(layers(p.root).find((n) => n.text).box).toEqual({ x: 0, y: 0, w: 100, h: 72 });
});
it('what is inside a rotated layer keeps its own size', () => {
  const tilt = fixture('extras').root.children.filter((c) => c.tag)[1].children.find((c) => c.tag);
  const [words, mark] = tilt.children.filter((c) => c.tag);
  expect([tilt.turn, mark.turn]).toEqual([12, -57]);
  expect([tilt.box.w, words.box.h]).toEqual([210, 72]);
  // The words start 10 px in, and the mark ends 10 px before the edge.
  expect(words.box.x - tilt.box.x).toBeCloseTo(10, 2);
  expect(tilt.box.x + tilt.box.w - mark.box.x - mark.box.w).toBeCloseTo(10, 2);
  expect(mark.children[0].box.h).toBeLessThan(24);
  expect(mark.children[0].box.x - mark.box.x).toBeCloseTo(8, 1);
  const p = build(fixture('extras'));
  expect(p.limits.filter((l) => /bounding box/.test(l.did))).toEqual([]);
});
it('a gradient that does not cover its layer is listed', () => {
  const css = (size) => ({ 'background-image': 'linear-gradient(red, blue)', 'background-size': size });
  const listed = (size) => plan(el(css(size))).limits.filter((l) => l.property === 'background-size').length;
  expect(['auto', 'cover', '100% 100%', '20px 20px', '50%'].map(listed)).toEqual([0, 0, 0, 1, 1]);
});
it('distributed spacing counts a margin once', () => {
  const at = (x) => el({ 'margin-left': '10px', 'margin-right': '5px' }, [], { box: { x, y: 0, w: 50, h: 20 } });
  const p = plan(el({ display: 'flex', 'justify-content': 'space-around' }, [at(30), at(130)], { box: { x: 0, y: 0, w: 200, h: 20 } }));
  expect(p.root.layout).toMatchObject({ paddingLeft: 20, itemSpacing: 35 });
});
it('z-index is judged in the order the page shows', () => {
  const pair = () => [el({ 'z-index': '0' }), el({ 'z-index': '1' })];
  expect(plan(row(pair())).root.layout).not.toBeNull();
  expect(plan(row(pair(), { 'flex-direction': 'row-reverse' })).root.layout).toBeNull();
});
it('an item the page squeezed is listed', () => {
  const item = el({ width: '80px' }, [], { declared: { width: { value: '120px', declId: 'a' } } });
  expect(plan(row([item])).limits).toContainEqual(expect.objectContaining({ property: 'width', css: '120px' }));
});
it('500 cap', () => {
  expect(() => plan(row(Array.from({ length: 500 }, () => el())))).toThrow('more than 500 layers. Select a smaller one');
});

it('fonts put the drawn family first and exclude generics', () => {
  const stack = '"Web Head", Arial, sans-serif';
  const p = plan(el({ 'font-family': stack }, [text('Hi')]), { fonts: { [stack]: 'Arial' } });
  expect(p.root.children[0].text.font.families).toEqual(['Arial', 'Web Head']);
});
it('scope collisions keep distinct variable identities', () => {
  const tokens = ['.chip', '.chip', '.chip'].map((selector, i) => ({
    name: '--a',
    kind: 'color',
    declId: 'token' + i,
    value: '#fff',
    resolved: '#fff',
    selector
  }));

  const kids = tokens.map((t) =>
    el({ 'background-color': '#fff' }, [], {
      declared: { 'background-color': { value: 'var(--a)', varDecl: t.declId } }
    })
  );
  const p = plan(row(kids), { customProps: tokens });
  expect(new Set(p.vars.map((t) => t.name)).size).toBe(3);
  expect(p.vars.every((t) => !/[.{}]/.test(t.name) && t.description === '--a in .chip')).toBe(true);
});
it('keeps root sizing and drops outside placement', () => {
  const p = plan(row([el()], { 'align-items': 'center', position: 'absolute', 'margin-left': '9px', top: '14px' }));
  expect(p.root).toMatchObject({ x: 0, y: 0, sizingH: 'FIXED', sizingV: 'HUG' });
  expect(p.limits).toHaveLength(0);
});
it('freezes tables, columns, floats and mixed inline blocks', () => {
  for (const root of [
    el({ display: 'table' }),
    el({}, [], { extra: { 'column-count': '2' } }),
    el({}, [el({ float: 'left' })]),
    el({}, [text('One'), el({ display: 'inline-block' })])
  ]) {
    const p = plan(root);
    expect(p.root.layout).toBeNull();
    expect(p.limits.length).toBeGreaterThan(0);
  }
});
it('translation keeps the measured position and skew is reported', () => {
  const translation = el({ transform: 'matrix(1,0,0,1,10,20)' });
  translation.box.x = 10;
  const p = plan(row([translation, el({ transform: 'matrix(1,0.5,0,1,0,0)' })]));
  expect(p.root.children[0].x).toBe(10);
  expect(p.limits.filter((l) => l.tier === 'does not map').map((l) => l.planNode)).toEqual(['s3']);
});
it('auto tracks fill the space the browser gives them and hug otherwise', () => {
  const cols = (used, authored, css = {}) => {
    const root = el({ display: 'grid', 'grid-template-columns': used, 'justify-content': 'normal', ...css }, [el()]);
    root.declared = { 'grid-template-columns': { value: authored } };
    const p = plan(root);
    return [p.root.layout.cols, p.limits.filter((l) => l.property === 'grid-template-columns').length];
  };
  const flex = (value) => ({ type: 'FLEX', value });
  expect(cols('40px 80px', '40px auto')).toEqual([[{ type: 'FIXED', value: 40 }, flex(1)], 0]);
  expect(cols('60px 40px', 'auto auto')).toEqual([[flex(60), flex(40)], 1]);
  expect(cols('80px 20px', '1fr auto')).toEqual([[flex(1), { type: 'HUG', value: 20 }], 0]);
  expect(cols('20px', 'auto', { 'justify-content': 'start' })).toEqual([[{ type: 'HUG', value: 20 }], 0]);
  expect(cols('20px', 'auto', { display: 'inline-grid' })).toEqual([[{ type: 'HUG', value: 20 }], 0]);
});
it('keeps unequal flex grid tracks, grid spans and gap bindings', () => {
  const root = el(
    { display: 'grid', 'grid-template-columns': '40px 80px', 'grid-template-rows': '20px', 'column-gap': '12px' },
    [el({ 'grid-column-start': '1', 'grid-column-end': 'span 2' })]
  );
  root.declared = {
    'grid-template-columns': { value: '1fr 2fr' },
    'column-gap': { value: 'var(--gap)', varDecl: 'gap' }
  };
  const p = plan(root, {
    customProps: [{ name: '--gap', value: '12px', resolved: '12px', selector: ':root', declId: 'gap', kind: 'px' }]
  });
  expect(p.root.layout.cols).toEqual([
    { type: 'FLEX', value: 1 },
    { type: 'FLEX', value: 2 }
  ]);
  expect(p.root.children[0].grid.cs).toBe(2);
  expect(p.root.inv.gridColumnGap).toMatchObject({ exact: true, var: 'gap' });
  expect(p.vars[0]).toMatchObject({ type: 'FLOAT', value: 12 });
});
const expected = {
  'badge-a-pseudo': 'FRAME:VERT [FRAME:VERT [FRAME:VERT [TEXT], FRAME:VERT abs generated [TEXT]]]',
  'badge-b-span': 'FRAME:VERT [FRAME:VERT [FRAME:VERT [TEXT], FRAME:VERT abs [TEXT]]]',
  'button-a-wrapped': 'FRAME:VERT [FRAME:VERT [FRAME:VERT [FRAME:VERT [FRAME:VERT [TEXT]]]]]',
  'button-b-bare': 'FRAME:VERT [FRAME:VERT [TEXT]]',
  'colour-a-variable': 'FRAME:VERT [FRAME:VERT var [TEXT var]]',
  'colour-b-literal': 'FRAME:VERT [FRAME:VERT [TEXT]]',
  'header-a-flex-gap': 'FRAME:VERT [FRAME:HORI gap12 [FRAME:NONE, FRAME:VERT [TEXT], FRAME:VERT [TEXT]]]',
  'header-b-grid-margins':
    'FRAME:VERT [FRAME:GRID [FRAME:NONE, FRAME:VERT wrapper [FRAME:VERT [TEXT]], FRAME:VERT [TEXT]]]',
  'hero-a-background': 'FRAME:VERT [FRAME:NONE IMG]',
  'hero-b-img': 'FRAME:VERT [RECTA:NONE IMG]'
};
function fixture(name) {
  const path = new URL('./fixtures/figma/' + name + '.json', import.meta.url);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw Error('Record ' + name + ' with AGNT_FIGMA_RECORD=1 TestE2E_Figma_CaptureFixtures: ' + e.message);
  }
}
function check(name) {
  const snap = fixture(name),
    p = build(snap),
    nodes = layers(p.root),
    markup = layers(snap.root).filter((n) => n.tag);
  const direct = nodes.filter((n) => ['direct', 'vector', 'placeholder'].includes(n.role));
  const ids = new Set(direct.map((n) => n.snapshotNodes[0]));
  const inline = new Set(
    nodes
      .filter((n) => n.text)
      .flatMap((n) => n.snapshotNodes)
      .filter((r) => !r.pseudo && !ids.has(r.id))
      .map((r) => r.id)
  );
  expect(direct.length + inline.size).toBe(markup.length);
  expect(new Set([...ids, ...inline])).toEqual(new Set(markup.map((n) => n.id)));
  expect(nodes.filter((n) => n.role === 'wrapper')).toHaveLength(p.stats.wrappers);
  for (const el of markup) {
    const layer = direct.find((n) => n.snapshotNodes[0] === el.id);
    if (/grid/.test(el.css.display)) expect(layer.layout.mode).toBe('GRID');
    if (/flex/.test(el.css.display) && !p.limits.some((l) => l.node === el.id && /^(z-index|rotate)$/.test(l.property)))
      expect(layer.layout?.mode).toBe(el.css['flex-direction'].startsWith('column') ? 'VERTICAL' : 'HORIZONTAL');
    if (el.img || /url\(img/.test(el.css['background-image'])) expect(layer.fills.some((f) => f.img)).toBe(true);
  }
  if (expected[name]) {
    expect(signature(p)).toBe(expected[name]);
    expect(nodes.filter((n) => n.role === 'generated')).toHaveLength(markup.filter((n) => n.before).length);
    expect(p.vars.length).toBe(name === 'colour-a-variable' ? 2 : 0);
  }
  return signature(p);
}
const twins = Object.keys(expected);
for (let i = 0; i < twins.length; i += 2)
  it('twins stay distinct: ' + twins[i], () => {
    expect(check(twins[i])).not.toBe(check(twins[i + 1]));
  });
for (const name of ['pricing', 'features', 'signup', 'extras', 'team'])
  it('matches the recorded markup for ' + name, () => check(name));
it('every name a browser gives an edge aligns the same way', () => {
  for (const end of ['end', 'flex-end', 'flow-end', 'self-end', 'safe flex-end', 'right'])
    expect(plan(row([el()], { 'align-items': end })).root.layout.counterAxisAlignItems, end).toBe('MAX');
  for (const start of ['normal', 'flex-start', 'flow-start', 'stretch'])
    expect(plan(row([el()], { 'align-items': start })).root.layout.counterAxisAlignItems, start).toBe('MIN');
  const form = layers(build(fixture('signup')).root).find((n) => n.name === 'signup__row');
  expect(form.layout.counterAxisAlignItems).toBe('MAX');
});
it('reports only what a designer would miss', () => {
  const properties = (name) =>
    build(fixture(name))
      .limits.map((l) => l.property)
      .sort();
  expect(properties('pricing')).toEqual(['border-top-style', 'height', 'position']);
  expect(properties('signup')).toEqual(['color', 'margin', 'margin', 'type', 'type']);
  const margins = build(fixture('signup')).limits.filter((l) => l.property === 'margin');
  expect(margins.map((l) => [l.css, l.did])).toEqual([
    ['12px 0px 0px 0px', 'Added a frame that holds 12 px above.'],
    ['20px 0px 0px 0px', 'Added a frame that holds 20 px above.']
  ]);
  expect(properties('extras')).toEqual([
    'margin-right',
    'rotate',
    'text-shadow',
    'transform',
    'z-index',
    'z-index'
  ]);
});
it('a setting that draws nothing is not a loss, the same setting in use is', () => {
  const properties = (extra, css) =>
    plan(el({ color: 'rgb(1, 2, 3)', ...css }, [], { extra })).limits.map((l) => l.property);
  expect(
    properties({ 'some-future-color': 'rgb(1, 2, 3)', 'row-rule-width': '3px', 'list-style-type': 'disc' })
  ).toEqual([]);
  expect(properties({ 'some-future-color': 'rgb(9, 9, 9)', 'row-rule-width': '3px', 'row-rule-style': 'solid' })).toEqual([
    'some-future-color',
    'row-rule-width',
    'row-rule-style'
  ]);
  const ellipse = el({ 'border-top-left-radius': '50%' });
  expect(plan(ellipse).limits.map((l) => l.property)).toEqual(['border-radius']);
  ellipse.box.h = 100;
  expect(plan(ellipse).limits).toEqual([]);
});
it('centres text beside other layers, and a button vertically', () => {
  const below = el();
  below.box.y = 20;
  const mixed = el({ 'text-align': 'center' }, [{ ...text('Total'), box: { x: 40, y: 0, w: 20, h: 16 } }, below]);
  expect(plan(mixed).root.children[0]).toMatchObject({
    sizingH: 'FILL',
    w: 100,
    text: { align: 'CENTER', textAutoResize: 'HEIGHT' }
  });
  const button = plan(el({ 'text-align': 'center' }, [text('Save')], { tag: 'button' })).root;
  expect(button.layout).toMatchObject({ primaryAxisAlignItems: 'CENTER', counterAxisAlignItems: 'CENTER' });
});
it('a reversed flex row packs to the edge the page packs it to', () => {
  const at = (x) => el({}, [], { box: { x, y: 0, w: 10, h: 10 } });
  const make = (direction, justify) =>
    plan(row([at(90), at(80)], { 'flex-direction': direction, 'justify-content': justify })).root;
  expect(make('row', 'normal').layout.primaryAxisAlignItems).toBe('MIN');
  for (const v of ['normal', 'flex-start', 'flow-start', 'right', 'end'])
    expect(make('row-reverse', v).layout.primaryAxisAlignItems, v).toBe('MAX');
  for (const v of ['flex-end', 'flow-end', 'left', 'start'])
    expect(make('row-reverse', v).layout.primaryAxisAlignItems, v).toBe('MIN');
  expect(make('row-reverse', 'normal').children.map((c) => c.x)).toEqual([80, 90]);
  const around = plan(row([at(70), at(20)], { 'flex-direction': 'row-reverse', 'justify-content': 'space-around' }));
  expect(around.root.layout).toMatchObject({ itemSpacing: 40, paddingLeft: 20 });
});
it('a dashed outline stays dashed and a dotted one says it is not', () => {
  const ring = (style) =>
    plan(row([el({ 'outline-style': style, 'outline-width': '4px', 'outline-color': '#f00' })], { 'align-items': 'center' }));
  expect(ring('solid').limits.map((l) => l.property)).toEqual(['outline']);
  expect(ring('dashed').root.children[0].dashPattern).toEqual([8, 4]);
  expect(ring('dotted').limits).toContainEqual(expect.objectContaining({ property: 'outline-style', css: 'dotted' }));
});
it('a grid whose stylesheet cannot be read keeps measured tracks', () => {
  const css = { display: 'grid', 'grid-template-columns': '40px 60px' };
  const types = (extra) => plan(el(css, [el()]), extra).root.layout.cols;
  expect(types({ unreadable: true })).toEqual([
    { type: 'FIXED', value: 40 },
    { type: 'FIXED', value: 60 }
  ]);
  expect(types({})[0].type).not.toBe('FIXED');
});
it('a root row whose children stretch keeps its measured height', () => {
  const p = plan(row([el(), el()]));
  expect(p.root.children.every((c) => c.sizingV === 'FILL')).toBe(true);
  expect(p.root.sizingV).toBe('FIXED');
  expect(p.limits).toContainEqual(expect.objectContaining({ planNode: 's1', property: 'height' }));
});
it('a color variable set on a container is judged on the text that uses it', () => {
  const declared = { color: { value: 'var(--ink)', varDecl: 'd1', declId: 'd9' } };
  const inner = el({ color: '#123456' }, [text('Hi')], {
    declared: { color: { ...declared.color, inheritedFrom: 'n0' } }
  });
  const root = el({ color: '#123456' }, [inner], { declared });
  const customProps = [{ declId: 'd1', name: '--ink', kind: 'color', value: '#123456', resolved: '#123456', selector: ':root' }];
  const p = plan(root, { customProps });
  expect(layers(p.root).find((n) => n.text).fills[0].var).toBe('d1');
  expect(p.limits.filter((l) => l.property === 'color')).toEqual([]);
});
// The whole plan, so a changed size, color or limit shows up as a diff. Accept a wanted one with vitest -u.
it.each(['pricing', 'features', 'signup', 'extras', 'team'])('%s keeps its recorded plan', async (name) => {
  await expect(JSON.stringify(build(fixture(name)), null, 1) + '\n').toMatchFileSnapshot(
    './fixtures/figma/plans/' + name + '.json'
  );
});
