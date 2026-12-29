// @vitest-environment node
// ui-kit.js + the kit half of ui-tokens.js: the type ramp, motion and material
// tokens, every primitive (button, chip, icons, kbd, status row, stepper, mode
// shell, collapse), the layout contract (place / placeNear / safeInsets), the
// activity bus (derived only from proxy frames) and the agent spotlight.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules, shipped, wait } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

function boot(opts = {}) {
  rt = loadModules(['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'toast'], {
    html: opts.html,
    role: opts.role,
    url: opts.url,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0);
      win.cancelAnimationFrame = (id) => clearTimeout(id);
      if (opts.platform) Object.defineProperty(win.navigator, 'platform', { value: opts.platform });
      if (opts.before) opts.before(win);
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  const socket = rt.sockets.at(-1);
  return {
    win,
    kit: win.__devtoolKit,
    bus: win.__devtool_activity,
    tokens: win.__devtoolTokens,
    root: win.__devtoolGetMountRoot(),
    frame: (msg) => socket.onmessage({ data: JSON.stringify(msg) }),
  };
}

const tick = (ms = 5) => wait(ms);

describe('tokens: type, motion, material', () => {
  it('has a named type ramp with a 12px floor, 13-14px body and tabular numbers', () => {
    const { tokens } = boot();
    for (const [role, r] of Object.entries(tokens.type)) {
      expect(r.size, role).toBeGreaterThanOrEqual(12);
    }
    expect(tokens.type.body.size).toBe(14);
    expect(tokens.type.control.size).toBe(13);
    expect(tokens.typeCss('display')).toContain('tabular-nums');
    expect(tokens.typeCss('mono')).toContain(tokens.font.mono);
    expect(tokens.typeCss('body')).toContain('font-size: 14px; line-height: 20px');
  });

  it('motion tokens collapse to 0 / none under prefers-reduced-motion', () => {
    const full = boot();
    expect(full.tokens.motion().t('opacity', 'base', 'emphasized'))
      .toBe('opacity 180ms ' + full.tokens.ease.emphasized);
    rt.close();
    const reduced = boot({
      before: (win) => {
        win.matchMedia = (q) => ({ matches: q.includes('reduced-motion'), addEventListener() {} });
      },
    });
    const m = reduced.tokens.motion();
    expect(m.reduce).toBe(true);
    expect(m.t('opacity', 'base')).toBe('none');
    expect(m.dur.base).toBe(0);
  });

  it('material(floating) carries the dual-ring shield; filled primaries are AA in both schemes', () => {
    const { tokens } = boot();
    const floating = tokens.material('floating');
    expect(floating).toContain('var(--agnt-shield-inner');
    expect(floating).toContain('var(--agnt-shield-outer');
    for (const pal of [tokens.color, tokens.colorDark]) {
      expect(tokens.contrast(pal.onPrimary, pal.primarySolid)).toBeGreaterThanOrEqual(4.5);
      expect(tokens.contrast(pal.onPrimary, pal.dangerSolid)).toBeGreaterThanOrEqual(4.5);
      // shield rings are opposite polarity
      expect(tokens.luminance(pal.shieldInner) > 0.5).not.toBe(tokens.luminance(pal.shieldOuter) > 0.5);
    }
    // Back-compat: every pre-kit key is still there.
    for (const k of ['primary', 'primaryDark', 'chaos', 'chaosDeep', 'surface', 'text', 'textMuted', 'textInverse', 'glassBg', 'focus']) {
      expect(tokens.color[k]).toBeTruthy();
      expect(tokens.vars[k]).toMatch(/^var\(--agnt-/);
    }
    expect(tokens.vars.agentFg).toBe('var(--agnt-agent-fg, #0e7490)');
  });

  it('agnt chaos and agent hues are distinct from the indigo accent', () => {
    const { tokens } = boot();
    expect(tokens.color.chaos).not.toBe(tokens.color.primary);
    expect(tokens.color.agent).not.toBe(tokens.color.info);
  });

  it('kit files carry no hex literal: every colour is a token', () => {
    for (const f of ['ui-kit.js', 'toast.js']) {
      const code = shipped(f).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
      expect(code.match(/['"]#[0-9a-fA-F]{3,8}['"]/g), f).toBeNull();
    }
  });
});

describe('primitives', () => {
  it('adopts one stylesheet into the shadow root, built from vars', () => {
    const { root } = boot();
    const style = root.querySelector('#__devtool-kit-styles');
    expect(style).not.toBeNull();
    expect(style.textContent).toContain('.agnt-btn[data-variant="primary"] { background: var(--agnt-primary-solid');
    expect(style.textContent).toContain('prefers-reduced-motion');
  });

  it('button: variants, sizes, icon-only accessible name, kbd hint', () => {
    const { kit } = boot();
    const b = kit.button({ label: 'Send to AI', variant: 'primary', kbd: 'Mod+Enter' });
    expect(b.getAttribute('data-variant')).toBe('primary');
    expect(b.querySelector('.agnt-btn-label').textContent).toBe('Send to AI');
    expect(b.querySelector('.agnt-kbd-group')).not.toBeNull();
    const x = kit.button({ icon: 'x', iconOnly: true, label: 'Close', variant: 'ghost', size: 'sm' });
    expect(x.getAttribute('aria-label')).toBe('Close');
    expect(x.hasAttribute('data-icon-only')).toBe(true);
    expect(x.querySelector('svg[data-icon="x"]')).not.toBeNull();
    expect(kit.button({ variant: 'nope' }).getAttribute('data-variant')).toBe('secondary');
  });

  it('kbd renders platform glyphs', () => {
    const mac = boot({ platform: 'MacIntel' });
    expect([...mac.kit.kbd('Mod+Enter').querySelectorAll('kbd')].map((k) => k.textContent)).toEqual(['⌘', '↵']);
    rt.close();
    const linux = boot({ platform: 'Linux x86_64' });
    expect([...linux.kit.kbd('Mod+Enter').querySelectorAll('kbd')].map((k) => k.textContent)).toEqual(['Ctrl', 'Enter']);
    expect(linux.kit.keyLabels('Escape')).toEqual(['Esc']);
  });

  it('chip: tone, mono, remove', () => {
    const { kit } = boot();
    let removed = null;
    const c = kit.chip({ label: '.layout', tone: 'agent', mono: true, onRemove: (el) => { removed = el; } });
    expect(c.getAttribute('data-tone')).toBe('agent');
    expect(c.hasAttribute('data-mono')).toBe(true);
    c.querySelector('.agnt-chip-remove').click();
    expect(removed).toBe(c);
  });

  it('icons are one outline family: 24 grid, 1.75 stroke, round caps, currentColor', () => {
    const { kit } = boot();
    expect(kit.icons().length).toBeGreaterThanOrEqual(30);
    for (const name of kit.icons()) {
      const svg = kit.icon(name, 20);
      expect(svg.getAttribute('viewBox'), name).toBe('0 0 24 24');
      expect(svg.getAttribute('stroke-width'), name).toBe('1.75');
      expect(svg.getAttribute('stroke-linecap'), name).toBe('round');
      expect(svg.getAttribute('stroke'), name).toBe('currentColor');
      expect(svg.getAttribute('width'), name).toBe('20');
    }
  });

  it('status row keeps the whole sentence and updates in place', () => {
    const { kit, root } = boot();
    let clicked = 0;
    const row = kit.statusRow({ tone: 'warning', text: 'Overflow at 375px: the invoices table is 582px too wide', action: { label: 'Recheck', onClick: () => clicked++ } });
    expect(row.el.querySelector('.agnt-status-text').textContent).toBe('Overflow at 375px: the invoices table is 582px too wide');
    row.el.querySelector('button').click();
    expect(clicked).toBe(1);
    row.update({ tone: 'success', text: 'No horizontal overflow at 375px', action: null });
    expect(row.el.getAttribute('data-tone')).toBe('success');
    expect(row.el.querySelector('.agnt-status-action').hidden).toBe(true);
    const css = root.querySelector('#__devtool-kit-styles').textContent;
    const textRule = css.split('\n').find((l) => l.startsWith('.agnt-status-text'));
    expect(textRule).not.toContain('ellipsis');
    expect(textRule).toContain('white-space: normal');
  });
});

describe('activity bus: derived only from proxy frames', () => {
  it('surfaces cannot publish derived kinds', () => {
    const { bus } = boot();
    expect(bus.publish('agent.exec', { selector: '.x' })).toBeNull();
    expect(bus.publish('message.ack', { ref: 'm-1', status: 'delivered' })).toBeNull();
    expect(bus.publish('made.up', {})).toBeNull();
    expect(bus.publish('message.sent', { ref: 'm-1' }).kind).toBe('message.sent');
  });

  it('an execute frame becomes agent.exec with a human phrase and spotlights the element', async () => {
    const { bus, frame, root, win } = boot({ html: '<!doctype html><body><main class="layout">x</main></body>' });
    win.document.querySelector('main').getBoundingClientRect = () => ({ left: 10, top: 100, right: 310, bottom: 200, width: 300, height: 100 });
    const seen = [];
    bus.on('agent.*', (e) => seen.push(e));
    frame({ type: 'execute', id: 'exec-1', code: "__devtool.getBox('.layout')", frame_id: '' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ kind: 'agent.exec', selector: '.layout', verb: 'measuring', runsHere: true });
    expect(seen[0].phrase).toBe('AI is measuring .layout');
    const ring = root.querySelector('#__devtool-spotlight');
    expect(ring).not.toBeNull();
    expect(ring.getAttribute('data-tone')).toBe('agent');
    expect(ring.textContent).toBe('AI is measuring .layout');
    expect(ring.textContent).not.toContain('getBox');
    expect(ring.style.left).toBe('6px'); // 4px outside the element
    expect(ring.style.width).toBe('308px');
    expect(ring.hasAttribute('data-leaving')).toBe(false);
  });

  it('keeps the spotlight tag on screen near the right edge', () => {
    const { frame, root, win } = boot({
      html: '<!doctype html><body><td id="amt">$1,200</td><div class="amt">$1,200</div></body>',
      before: (w) => { w.innerWidth = 1280; w.innerHeight = 800; },
    });
    win.document.querySelector('.amt').getBoundingClientRect = () => ({ left: 1150, top: 300, right: 1270, bottom: 330, width: 120, height: 30 });
    win.HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.className === 'agnt-spot-tag') return { left: 0, top: 0, right: 260, bottom: 24, width: 260, height: 24 };
      return { left: 1150, top: 300, right: 1270, bottom: 330, width: 120, height: 30 };
    };
    frame({ type: 'execute', id: 'e-r', code: "document.querySelector('.amt').textContent", frame_id: '' });
    expect(root.querySelector('#__devtool-spotlight').hasAttribute('data-tag-end')).toBe(true);
  });

  it('a ring that is leaving still goes when the next one arrives meanwhile', async () => {
    const { kit, frame, root, win } = boot({ html: '<!doctype html><body><button id="next">Next</button><button id="back">Back</button></body>' });
    win.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 10, top: 100, right: 90, bottom: 130, width: 80, height: 30 });
    const rings = () => [...root.querySelectorAll('.agnt-spot')].map((e) => e.textContent);
    frame({ type: 'execute', id: 'e-1', code: "__devtool.inspect('#next')", frame_id: '' });
    kit.spotlight.clear();
    frame({ type: 'execute', id: 'e-2', code: "__devtool.inspect('#back')", frame_id: '' });
    await expect.poll(rings).toEqual(['AI is inspecting #back']);
    kit.spotlight.clear();
    await expect.poll(rings).toEqual([]);
  });

  it('never shows raw JS: code without a helper or selector gets a plain sentence and no ring', () => {
    const { bus, frame, root } = boot();
    frame({ type: 'execute', id: 'exec-2', code: 'JSON.stringify(window.performance.timing)', frame_id: '' });
    const e = bus.last('agent.exec');
    expect(e.phrase).toBe('AI is checking the page');
    expect(e.selector).toBe('');
    expect(root.querySelector('#__devtool-spotlight')).toBeNull();
  });

  it('describeExec reads selectors from helpers, screenshot(name, sel) and querySelector', () => {
    const { kit } = boot();
    expect(kit.describeExec("__devtool.inspect('#nav > a')").phrase).toBe('AI is inspecting #nav > a');
    expect(kit.describeExec("__devtool.screenshot('hero', '.hero')").selector).toBe('.hero');
    expect(kit.describeExec("document.querySelector(\".card\").getBoundingClientRect()").phrase).toBe('AI is looking at .card');
    expect(kit.describeExec('__devtool.diagnoseLayoutIssues()').phrase).toBe('AI is diagnosing the layout');
    expect(kit.describeExec('__devtool.inspect(`${x}`)').selector).toBe('');
  });

  it('the chrome shell publishes an untargeted exec but does not ring anything itself', () => {
    const { bus, frame, root } = boot({ role: 'chrome', html: '<!doctype html><body><main class="layout">x</main></body>' });
    frame({ type: 'execute', id: 'exec-3', code: "__devtool.inspect('.layout')", frame_id: '' });
    expect(bus.last('agent.exec')).toMatchObject({ runsHere: false, selector: '.layout' });
    expect(root.querySelector('#__devtool-spotlight')).toBeNull();
  });

  it('tool_event, panel_ack, toast, activity and agent_loop frames map to bus kinds', () => {
    const { bus, frame } = boot();
    frame({ type: 'tool_event', payload: { name: 'Edit', action: 'call', detail: '/srv/app/dashboard.html' } });
    expect(bus.last('agent.tool').phrase).toBe('AI is editing dashboard.html');
    frame({ type: 'panel_ack', client_id: 'm-7', status: 'logged' });
    expect(bus.last('message.ack')).toMatchObject({ ref: 'm-7', status: 'logged' });
    frame({ type: 'toast', payload: { type: 'info', title: 'Fixed', message: 'Removed the transform' } });
    expect(bus.last('agent.reply')).toMatchObject({ title: 'Fixed', text: 'Removed the transform' });
    frame({ type: 'panel_read', client_ids: ['m-7', 42] });
    expect(bus.last('message.read').refs).toEqual(['m-7']);
    frame({ type: 'exec_done', id: 'exec-9', ok: false, ms: 12, size: 0, error: 'TypeError: x is undefined' });
    expect(bus.last('agent.exec.done')).toMatchObject({ id: 'exec-9', ok: false, ms: 12, error: 'TypeError: x is undefined' });
    expect(bus.publish('agent.exec.done', { id: 'x' })).toBeNull();
    expect(bus.publish('message.read', { refs: ['m-7'] })).toBeNull();
    frame({ type: 'activity', payload: { active: true } });
    expect(bus.last('agent.presence').active).toBe(true);
    frame({ type: 'agent_loop', payload: { kind: 'incident', delivery: 'sent', items: [{ fp: 'abc', title: 'POST /x → 500' }] } });
    expect(bus.last('incident.sent')).toMatchObject({ delivery: 'sent', refs: ['abc'] });
    frame({ type: 'agent_loop', payload: { kind: 'pulled', fingerprints: ['abc'] } });
    expect(bus.last('incident.pulled').refs).toEqual(['abc']);
  });
});

describe('activity stepper', () => {
  it('advances only on events for its ref: ack → working (agent action) → replied', () => {
    const { kit, bus, frame } = boot();
    const s = kit.stepper({ flow: 'message', stage: 'sending' });
    document_append(s.el, rt.window);
    s.follow('m-1');
    expect(s.el.getAttribute('data-stage')).toBe('sending');
    frame({ type: 'execute', id: 'e0', code: "__devtool.inspect('.x')", frame_id: 'other' });
    expect(s.stage()).toBe('sending'); // no action is attributed before the ack
    frame({ type: 'panel_ack', client_id: 'm-other', status: 'delivered' });
    expect(s.stage()).toBe('sending');
    frame({ type: 'panel_ack', client_id: 'm-1', status: 'delivered' });
    expect(s.stage()).toBe('sent');
    frame({ type: 'execute', id: 'e1', code: "__devtool.getBox('.layout')", frame_id: 'other' });
    expect(s.stage()).toBe('working');
    expect(s.el.textContent).toContain('AI working · measuring .layout');
    expect(s.el.querySelector('[data-slot="received"]').getAttribute('data-state')).toBe('done');
    expect(s.el.querySelector('[data-slot="working"]').getAttribute('data-state')).toBe('live');
    frame({ type: 'toast', payload: { message: 'done' } });
    expect(s.stage()).toBe('replied');
    expect(s.set('working')).toBe(false); // never goes backwards
    expect(bus.history().length).toBeGreaterThan(0);
  });

  it('logged ack reads "Saved for your AI"; a failed ack is terminal', () => {
    const { kit, frame } = boot();
    const a = kit.stepper({ stage: 'sending' }).follow('m-a');
    frame({ type: 'panel_ack', client_id: 'm-a', status: 'logged' });
    expect(a.stage()).toBe('saved');
    expect(a.el.textContent).toContain('Saved for your AI');
    const b = kit.stepper({ stage: 'sending' }).follow('m-b');
    frame({ type: 'panel_ack', client_id: 'm-b', status: 'failed', error: 'session gone' });
    expect(b.stage()).toBe('failed');
    expect(b.el.textContent).toContain('Not sent · session gone');
    expect(b.set('sent')).toBe(false);
  });

  it('incident flow: sent → received on pull → verified with a measure on incident.verified', () => {
    const { kit, bus, frame } = boot();
    const s = kit.stepper({ flow: 'incident' }).follow('fp1');
    frame({ type: 'agent_loop', payload: { kind: 'incident', delivery: 'paused', items: [{ fp: 'fp1' }] } });
    expect(s.stage()).toBe('held');
    frame({ type: 'agent_loop', payload: { kind: 'pulled', fingerprints: ['fp1'] } });
    expect(s.stage()).toBe('received');
    bus.publish('incident.verified', { ref: 'fp1', measure: '500 → 201', detail: 'POST /api/customers' });
    expect(s.stage()).toBe('verified');
    expect(s.el.querySelector('.agnt-measure').textContent).toBe('500 → 201');
    expect(s.el.querySelector('.agnt-check')).not.toBeNull();
  });

  it('time alone never advances it', async () => {
    const { kit } = boot();
    const s = kit.stepper({ stage: 'sent' }).follow('m-t');
    await tick(30);
    expect(s.stage()).toBe('sent');
  });

  it('an agent action goes to the newest open receipt only', () => {
    const { kit, frame } = boot();
    const old = kit.stepper({ stage: 'sending' }).follow('m-old');
    document_append(old.el, rt.window);
    frame({ type: 'panel_ack', client_id: 'm-old', status: 'delivered' });
    const neu = kit.stepper({ stage: 'sending' }).follow('m-new');
    document_append(neu.el, rt.window);
    frame({ type: 'panel_ack', client_id: 'm-new', status: 'delivered' });
    frame({ type: 'tool_event', payload: { name: 'Read', action: 'call', detail: 'a.js' } });
    expect(neu.stage()).toBe('working');
    expect(old.stage()).toBe('sent');
  });

  it('verify() fills earlier steps by default (back-compatible)', () => {
    const { kit } = boot();
    const s = kit.stepper({ flow: 'incident', stage: 'sent' });
    s.verify({ measure: '500 \u2192 201' });
    for (const slot of ['sent', 'received', 'working']) {
      expect(s.el.querySelector(`[data-slot="${slot}"]`).getAttribute('data-state'), slot).toBe('done');
    }
    expect(s.el.querySelector('[data-unobserved]')).toBeNull();
  });

  it('verify({ observed: true }) keeps never-observed steps hollow', () => {
    const { kit, bus, frame } = boot();
    const s = kit.stepper({ flow: 'incident' }).follow('fp9');
    frame({ type: 'agent_loop', payload: { kind: 'incident', delivery: 'sent', items: [{ fp: 'fp9' }] } });
    // The fix lands before the agent ever pulled the incident.
    bus.publish('incident.verified', { ref: 'fp9', measure: '500 \u2192 201', observed: true });
    expect(s.stage()).toBe('verified');
    const state = (slot) => s.el.querySelector(`[data-slot="${slot}"]`);
    expect(state('sent').getAttribute('data-state')).toBe('done');
    for (const slot of ['received', 'working']) {
      expect(state(slot).getAttribute('data-state'), slot).toBe('pending');
      expect(state(slot).hasAttribute('data-unobserved'), slot).toBe(true);
    }
    expect(state('verified').getAttribute('data-state')).toBe('verified');
  });

  it('verify({ observed: [...] }) names the observed steps explicitly', () => {
    const { kit } = boot();
    const s = kit.stepper({ flow: 'check', stage: 'sent' });
    s.verify({ measure: '582px \u2192 0px', observed: ['sent', 'working'] });
    expect(s.el.querySelector('[data-slot="received"]').hasAttribute('data-unobserved')).toBe(true);
    expect(s.el.querySelector('[data-slot="working"]').getAttribute('data-state')).toBe('done');
  });

  it('a panel_read naming the ref moves a message to received', () => {
    const { kit, frame } = boot();
    const s = kit.stepper({ stage: 'sending' }).follow('m-r');
    frame({ type: 'panel_ack', client_id: 'm-r', status: 'logged' });
    frame({ type: 'panel_read', client_ids: ['m-other'] });
    expect(s.stage()).toBe('saved');
    frame({ type: 'panel_read', client_ids: ['m-other', 'm-r'] });
    expect(s.stage()).toBe('received');
  });

  it('compact variant shows one sentence', () => {
    const { kit } = boot();
    const s = kit.stepper({ compact: true, flow: 'check', stage: 'working', detail: 'checking overflow at 375px' });
    expect(s.el.querySelectorAll('.agnt-step')).toHaveLength(1);
    expect(s.el.textContent).toBe('AI working · checking overflow at 375px');
  });
});

function document_append(el, win) { win.document.body.appendChild(el); }

describe('layout contract', () => {
  const vp = { width: 1280, height: 800 };
  const ins = { top: 16, right: 16, bottom: 16, left: 16 };

  it('place() never covers the target and prefers the right side', () => {
    const { kit } = boot();
    const t = { left: 200, top: 200, right: 500, bottom: 300 };
    const r = kit.layout.place(t, { width: 300, height: 200 }, vp, { insets: ins });
    expect(r.side).toBe('right');
    expect(r.left).toBe(512);
  });

  it('place() steps around siblings when a side would cover them', () => {
    const { kit } = boot();
    const t = { left: 200, top: 200, right: 500, bottom: 300 };
    const sibling = { left: 510, top: 150, right: 900, bottom: 450 };
    const r = kit.layout.place(t, { width: 300, height: 200 }, vp, { insets: ins, soft: [sibling] });
    expect(r.side).not.toBe('right');
  });

  it('place() falls back to a capped sheet when nothing fits, opposite the target', () => {
    const { kit } = boot();
    const t = { left: 20, top: 500, right: 1260, bottom: 780 };
    const r = kit.layout.place(t, { width: 600, height: 700 }, vp, { insets: ins });
    expect(r.side).toBe('sheet');
    expect(r.top).toBe(16);
    expect(r.maxHeight).toBe(360);
  });

  it('place() keeps its side while that side is still collision-free', () => {
    const { kit } = boot();
    const t = { left: 400, top: 200, right: 600, bottom: 300 };
    const r = kit.layout.place(t, { width: 300, height: 200 }, vp, { insets: ins, keep: 'left' });
    expect(r.side).toBe('left');
  });

  it('safeInsets() stays out of a sticky host header', () => {
    const { kit, win } = boot({
      html: '<!doctype html><body><header id="h" style="position:sticky;top:0">nav</header><main>x</main></body>',
      before: (w) => { w.innerWidth = 1280; w.innerHeight = 800; },
    });
    const header = win.document.getElementById('h');
    header.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1280, bottom: 56, width: 1280, height: 56 });
    win.document.elementFromPoint = (x, y) => (y < 10 ? header : win.document.querySelector('main'));
    const s = kit.layout.safeInsets();
    expect(s.nav.top).toBe(56);
    expect(s.top).toBe(72);
    expect(s.bottom).toBe(16);
  });

  it('placeNear() writes the position and records the side', () => {
    const { kit, win } = boot({ before: (w) => { w.innerWidth = 1280; w.innerHeight = 800; } });
    win.document.elementFromPoint = () => null;
    const target = win.document.createElement('div');
    win.document.body.appendChild(target);
    target.getBoundingClientRect = () => ({ left: 100, top: 100, right: 300, bottom: 200, width: 200, height: 100 });
    const panel = win.document.createElement('div');
    const r = kit.layout.placeNear(target, panel, { size: { width: 320, height: 240 } });
    expect(r.side).toBe('right');
    expect(panel.style.left).toBe('312px');
    expect(panel.getAttribute('data-agnt-side')).toBe('right');
  });

  it('collapse() moves marked tools into "More" by priority and restores them', () => {
    const { kit, win } = boot();
    const bar = win.document.createElement('div');
    const names = ['pen', 'rect', 'text', 'eraser'];
    names.forEach((n, i) => {
      const b = kit.button({ label: n });
      b.setAttribute('data-agnt-collapse', String(i));
      bar.appendChild(b);
    });
    bar.appendChild(kit.button({ label: 'Attach', variant: 'primary' }));
    win.document.body.appendChild(bar);
    let room = 2;
    const visible = () => [...bar.children].filter((c) => c.tagName === 'BUTTON').length;
    const c = kit.collapse(bar, { fits: () => visible() <= room + 1 });
    expect(c.collapsed().map((b) => b.textContent)).toEqual(['eraser', 'text']);
    expect(c.menu.children).toHaveLength(2);
    expect(c.menu.firstChild.textContent).toBe('text'); // bar order inside the menu
    room = 10;
    c.update();
    expect(c.collapsed()).toHaveLength(0);
    expect([...bar.children].slice(0, 4).map((b) => b.textContent)).toEqual(names);
  });
});

describe('mode shell', () => {
  it('owns the header row, Escape, Mod+Enter, focus restore and devtool:mode events', async () => {
    const { kit, win, root } = boot({ platform: 'Linux x86_64' });
    const invoker = win.document.createElement('button');
    win.document.body.appendChild(invoker);
    invoker.focus();
    const events = [];
    win.document.addEventListener('devtool:mode', (e) => events.push(e.detail));
    let shipped = 0;
    let closedWith = null;
    const shell = kit.modeShell({ mode: 'sketch', label: 'Sketch', icon: 'pen',
      primary: { label: 'Attach sketch', onClick: () => shipped++ },
      onClose: (r) => { closedWith = r; },
      hint: [['Escape', 'Exit'], ['Mod+Enter', 'Attach']] });
    shell.tools.appendChild(kit.button({ icon: 'pointer', iconOnly: true, label: 'Select', variant: 'ghost' }));
    shell.tools.appendChild(kit.button({ icon: 'square', iconOnly: true, label: 'Rectangle', variant: 'ghost' }));
    await tick(10);
    expect(root.querySelector('.agnt-shell[data-mode="sketch"]')).not.toBeNull();
    expect(root.querySelector('#__devtool-mode-frame')).not.toBeNull();
    expect(root.querySelector('.agnt-hint').textContent).toContain('Exit');
    expect(events[0]).toMatchObject({ mode: 'sketch', open: true });
    expect(shell.el.querySelector('.agnt-shell-actions').lastChild.getAttribute('aria-label')).toBe('Exit Sketch');
    expect(shell.tools.getAttribute('role')).toBe('toolbar');
    // focus moved into the toolbar, one tab stop
    const tools = [...shell.tools.querySelectorAll('button')];
    expect(tools.map((b) => b.tabIndex)).toEqual([0, -1]);
    tools[0].dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(tools.map((b) => b.tabIndex)).toEqual([-1, 0]);

    win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    expect(shipped).toBe(1);

    // A popover opened inside the mode closes first.
    let popClosed = false;
    win.__devtoolOverlayStack.push('pop', () => { popClosed = true; });
    win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(popClosed).toBe(true);
    expect(shell.isOpen()).toBe(true);
    win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(shell.isOpen()).toBe(false);
    expect(closedWith).toBe('escape');
    expect(root.querySelector('.agnt-shell')).toBeNull();
    expect(root.querySelector('#__devtool-mode-frame')).toBeNull();
    expect(events.at(-1)).toMatchObject({ mode: 'sketch', open: false, reason: 'escape' });
    expect(win.document.activeElement).toBe(invoker);
  });

  it('Mod+Enter typed in a host page input is left to the page', () => {
    const { kit, win } = boot();
    let shipped = 0;
    const input = win.document.createElement('input');
    win.document.body.appendChild(input);
    const shell = kit.modeShell({ mode: 'design', label: 'Design', primary: { label: 'Send this option', onClick: () => shipped++ } });
    input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, composed: true }));
    expect(shipped).toBe(0);
    shell.close('api');
  });
});

describe('toast adopts the kit', () => {
  it('cards use the shield material and kit icons; the secret Save button is AA', () => {
    const { win, root, tokens } = boot();
    win.__devtool_toast.show({ type: 'success', title: 'Verified', message: '582px → 0px' });
    const card = root.querySelector('[data-agnt-toast="success"]');
    expect(card.style.cssText).toMatch(/box-shadow: 0 0 0 1px/);
    expect(card.querySelector('svg[data-icon="checkCircle"]')).not.toBeNull();
    win.__devtool_toast.show({ type: 'info', title: 'API key', message: 'Needed', input: 'secret', name: 'API_KEY' });
    const save = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Save');
    expect(save.style.background).not.toBe('');
    const pal = tokens.theme();
    expect(tokens.contrast(pal.onPrimary, pal.primarySolid)).toBeGreaterThanOrEqual(4.5);
  });

  it('keyboard focus holds the dismiss timer', async () => {
    const { win, root } = boot();
    win.__devtool_toast.show({ type: 'info', title: 'Hold', message: 'x', duration: 30, actions: [{ label: 'Open' }] });
    const card = root.querySelector('[data-agnt-toast="info"]');
    card.querySelector('[data-agnt-toast-action]').focus();
    card.dispatchEvent(new win.FocusEvent('focusin', { bubbles: true }));
    await tick(80);
    expect(card.isConnected && card.style.opacity !== '0').toBe(true);
  });
});
