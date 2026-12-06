// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// design.js: selecting an element swaps on-scheme options into the page in
// place at once (no agent round trip), the agent message leaves in the same
// tick, and agent alternatives with off-scheme colours or fonts are refused.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const PAGE = `<!doctype html><html><head><style>
  :root { --brand: #2563eb; }
  body { color: rgb(17, 24, 39); background-color: rgb(255, 255, 255); font-family: Inter, sans-serif; }
  .card { padding: 16px; border-radius: 8px; background-color: rgb(255, 255, 255); }
  .btn { background-color: rgb(37, 99, 235); color: rgb(255, 255, 255); padding: 8px; border-radius: 6px;
         box-shadow: rgba(0, 0, 0, 0.1) 0px 1px 3px 0px; }
  .tight { padding: 4px; }
  .roomy { padding: 24px; }
</style></head><body>
  <div class="list">
    <div class="card" id="target"><h3>Plan</h3><a class="btn" href="#buy">Buy</a></div>
    <div class="card"><h3>Other</h3></div>
  </div>
  <p class="tight">a</p><p class="roomy">b</p>
</body></html>`;

async function boot(html = PAGE, opts = {}) {
  rt = loadModules(['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'toast', 'override-store', 'design'], {
    html,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0);
      win.cancelAnimationFrame = (id) => clearTimeout(id);
      if (opts.before) opts.before(win);
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  if (win.document.readyState === 'loading') {
    await new Promise((r) => win.document.addEventListener('DOMContentLoaded', r));
  }
  for (const s of rt.sockets) s.open();
  return win;
}

function designFrames(type) {
  return rt.sockets.flatMap((s) => s.sent).filter((m) => m && m.type === type);
}

function swapped(win) {
  return win.document.querySelector('[data-devtool-design-swap]');
}

describe('design mode', () => {
  it('swaps instant on-scheme options into the page and sends the agent message in the same tick', async () => {
    const win = await boot();
    const design = win.__devtool_design;
    const target = win.document.getElementById('target');

    design.start();
    design.selectElement(target);

    // Agent message left synchronously: nothing (rasterising, screenshots) waits in front of it.
    const states = designFrames('design_state');
    expect(states).toHaveLength(1);
    const data = states[0].data;
    expect(data.instantVariants.length).toBeGreaterThanOrEqual(2);
    expect(data.pageThumb).toBeUndefined();

    // First instant option is in the page, in the element's place, with its classes.
    const st = design.getState();
    expect(st.currentIndex).toBe(1);
    expect(st.alternativesCount).toBe(1 + data.instantVariants.length);
    // The built-ins are counted as instant, never as agent alternatives.
    expect(st.instantCount).toBe(data.instantVariants.length);
    expect(st.agentCount).toBe(0);
    const clone = swapped(win);
    expect(clone).not.toBeNull();
    expect(clone.classList.contains('card')).toBe(true);
    expect(clone.id).toBe('');
    expect(clone.previousElementSibling).toBe(target);
    expect(target.style.getPropertyValue('display')).toBe('none');
    expect(target.style.getPropertyPriority('display')).toBe('important');
    expect(clone.innerHTML).toBe(target.innerHTML);

    // Every instant option only uses values the page already has.
    for (const note of data.instantVariants) {
      expect(note).toMatch(/^(Compact|Spacious|Emphasis|Elevated) — /);
    }
    expect(data.instantVariants.some((n) => n.startsWith('Compact — 8px'))).toBe(true);
    expect(data.instantVariants.some((n) => n.startsWith('Spacious — 24px'))).toBe(true);

    // Stepping back to the original removes the swap entirely.
    design.applyAlternative(0);
    expect(swapped(win)).toBeNull();
    expect(target.style.getPropertyValue('display')).toBe('');
  });

  it('refuses agent alternatives with off-scheme colours or fonts and swaps in on-scheme ones', async () => {
    const win = await boot();
    const design = win.__devtool_design;
    const target = win.document.getElementById('target');
    design.start();
    design.selectElement(target);
    const before = design.getState().alternativesCount;

    const bad = design.addAlternative('<h3 style="color:#ff00ff">Plan</h3>', { label: 'variation', note: 'loud' });
    expect(bad.error).toBe('off-scheme');
    expect(bad.clashes).toEqual(['colour #ff00ff']);
    const badFont = design.addAlternative('<h3 style="font-family: \'Comic Sans MS\'">Plan</h3>');
    expect(badFont.clashes).toEqual(['font comic sans ms']);
    const badWrapper = design.addAlternative('<h3>Plan</h3>', { style: 'background: hsl(120, 100%, 50%)' });
    expect(badWrapper.clashes).toEqual(['colour hsl(120, 100%, 50%)']);
    expect(design.getState().alternativesCount).toBe(before);

    // Near-palette (rounding), var() tokens, generic fonts and anchor hrefs all pass.
    const res = design.addAlternatives([
      { html: '<h3 style="color:#2563ea;font-family:var(--font), sans-serif">Plan</h3><a href="#add">Buy</a>', note: 'stack' },
      { html: '<h3 style="color:var(--brand)">Plan</h3>', style: 'background-color:#fff', note: 'airy' },
      { html: '<h3 style="color:rgb(250,0,0)">Plan</h3>', note: 'red' },
    ]);
    expect(res.added).toBe(2);
    expect(res.rejected).toEqual([{ index: 2, clashes: ['colour rgb(250,0,0)'] }]);
    expect(res.hint).toMatch(/page palette/);
    expect(design.getState().alternativesCount).toBe(before + 2);
    // Agent-pushed options count as agent alternatives; the instant count holds.
    expect(design.getState().agentCount).toBe(2);
    expect(design.getState().instantCount).toBe(before - 1);
    const clone = swapped(win);
    expect(clone.innerHTML).toBe('<h3 style="color:var(--brand)">Plan</h3>');
    expect(clone.getAttribute('style')).toContain('background-color:#fff');
  });

  it('puts the swap back when the framework re-renders the slot, and stop() restores the page', async () => {
    const win = await boot();
    const design = win.__devtool_design;
    const target = win.document.getElementById('target');
    target.style.setProperty('display', 'flex');
    design.start();
    design.selectElement(target);
    expect(swapped(win)).not.toBeNull();

    // A re-render that rewrites the target's inline style is undone.
    target.style.display = 'block';
    await new Promise((r) => setTimeout(r, 0));
    expect(target.style.getPropertyValue('display')).toBe('none');

    // A re-render that drops our foreign node.
    swapped(win).remove();
    await new Promise((r) => setTimeout(r, 0));
    const back = swapped(win);
    expect(back).not.toBeNull();
    expect(back.previousElementSibling).toBe(target);
    expect(win.document.querySelectorAll('[data-devtool-design-swap]')).toHaveLength(1);

    design.stop();
    expect(swapped(win)).toBeNull();
    expect(target.style.getPropertyValue('display')).toBe('flex');
    expect(target.style.getPropertyPriority('display')).toBe('');
  });

  it('docks the panel beside the target without stretching it to the viewport foot', async () => {
    const win = await boot();
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.getElementById('target'));
    const mount = win.__devtoolGetMountRoot ? win.__devtoolGetMountRoot() : win.document;
    const host = mount.querySelector('#__devtool-design-panel') || win.document.getElementById('__devtool-design-panel');
    const dock = host && (host.shadowRoot || host).querySelector('.dock');
    expect(dock).not.toBeNull();
    // '' would fall back to the stylesheet's right/bottom: 16px and, with top
    // set, stretch the panel into a tall slab down to the viewport foot.
    expect(dock.style.top).not.toBe('');
    expect(dock.style.bottom).toBe('auto');
    expect(dock.style.right).toBe('auto');
  });

  it('docks below the selection instead of over its sibling card', async () => {
    const win = await boot();
    const design = win.__devtool_design;
    const target = win.document.getElementById('target');
    const sibling = target.nextElementSibling;
    const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
    const proto = win.HTMLElement.prototype;
    const orig = proto.getBoundingClientRect;
    // The target, and the clone that stands in its slot while swapped in.
    proto.getBoundingClientRect = function () {
      if (this === target || this.hasAttribute('data-devtool-design-swap')) return rect(16, 40, 300, 120);
      if (this === sibling) return rect(332, 40, 300, 120);
      return orig.call(this);
    };
    design.start();
    design.selectElement(target);
    expect(swapped(win)).not.toBeNull();
    const dock = panelRoot(win).querySelector('.dock');
    const left = parseFloat(dock.style.left), top = parseFloat(dock.style.top), width = parseFloat(dock.style.width);
    const hits = (r) => left < r.left + r.width && left + width > r.left && top < r.top + r.height && top + 150 > r.top;
    expect(hits({ left: 332, top: 40, width: 300, height: 120 })).toBe(false);
    expect(hits({ left: 16, top: 40, width: 300, height: 120 })).toBe(false);
    expect(top).toBe(40 + 120 + 12);
  });

  it('builds structurally distinct, labelled instant layouts for a stat card, with the role accent', async () => {
    const win = await boot(METRIC_PAGE);
    const design = win.__devtool_design;
    const target = win.document.querySelector('.cards .card');
    const texts = Array.from(target.children).map((e) => e.textContent).sort();
    design.start();
    design.selectElement(target);
    const notes = designFrames('design_state')[0].data.instantVariants;
    const names = notes.map((n) => n.split(' — ')[0]);
    // Three different decisions, not one card with its lines shuffled.
    expect(names).toEqual(['Value first', 'Change first', 'Compact row']);
    // The accent is the var NAMED for the role, not the saturated border colour.
    expect(design.getState().accent).toMatchObject({ cssVar: '--acc', source: 'css-var' });
    const seen = new Set();
    for (let i = 1; i <= names.length; i++) {
      design.applyAlternative(i);
      const clone = swapped(win);
      expect(design.getState().currentName).toBe(names[i - 1]);
      // Same content verbatim, different structure each time.
      const leaves = Array.from(clone.querySelectorAll('.label, .num, .delta')).map((e) => e.textContent).sort();
      expect(leaves).toEqual(texts);
      // Label, value, change and its period are all kept: nothing to flag.
      expect(design.getState().contentChanges).toEqual([]);
      const shape = clone.innerHTML.replace(/>[^<]*</g, '><') + '|' + (clone.getAttribute('style') || '');
      expect(seen.has(shape)).toBe(false);
      seen.add(shape);
    }
    // The value leads in "Value first"; the change leads in "Change first".
    design.applyAlternative(1);
    expect(swapped(win).firstElementChild.className).toBe('num');
    design.applyAlternative(2);
    expect(swapped(win).firstElementChild.textContent).toBe('▲ 12.4% vs last week');
    design.applyAlternative(1);
    // The header shows the name in full, not a truncated "2 / 5 [Instant · …".
    expect(panelRoot(win).querySelector('.name').textContent).toBe('Value first');
    expect(panelRoot(win).querySelector('.kind').textContent).toBe('Instant');
  });

  it('shows an off-scheme refusal as an inline card in the panel, not a toast', async () => {
    let toasts = 0;
    const win = await boot();
    win.__devtool_toast.warning = () => { toasts++; };
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.getElementById('target'));
    const res = design.addAlternative('<h3 style="color:#ff00ff">Plan</h3>', { note: 'neon — loud' });
    expect(res.error).toBe('off-scheme');
    const guard = panelRoot(win).querySelector('.guard');
    expect(guard.classList.contains('on')).toBe(true);
    expect(guard.textContent).toContain('Refused 1 AI option');
    expect(guard.textContent).toContain('#ff00ff');
    expect(guard.textContent).toContain('neon');
    expect(toasts).toBe(0);
    expect(design.getState().refused).toBe(1);
    // Batch refusals join the same card; dismissing clears it.
    design.addAlternatives([{ html: '<h3 style="color:rgb(250,0,0)">Plan</h3>', note: 'red' }]);
    expect(guard.textContent).toContain('Refused 2 AI options');
    // The saturated refusal maps to the page's saturated blue, not a grey.
    const magenta = Array.from(guard.querySelectorAll('.chip')).find((c) => c.title.startsWith('#ff00ff'));
    expect(magenta.title).toMatch(/nearest page colour (#2563eb|rgb\(37, 99, 235\))( \(--brand\))?$/);
    // The chip says what to use instead, by token name.
    expect(magenta.textContent).toContain('--brand');
    // An on-scheme option landing folds the card to one visible line.
    design.addAlternative('<h3 style="color:var(--brand)">Plan</h3>', { note: 'calm' });
    expect(guard.classList.contains('min')).toBe(true);
    expect(guard.textContent).toContain('Refused 2 AI options');
    guard.querySelector('.g-x').click();
    expect(guard.classList.contains('on')).toBe(false);
  });

  it('does not suggest a page colour that is far from the refused one', async () => {
    const win = await boot();
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.getElementById('target'));
    // Yellow is > 250 (RGB distance) from every page colour: blue, near-black, white.
    design.addAlternative('<h3 style="color:#ffff00">Plan</h3>', { note: 'yellow' });
    const guard = panelRoot(win).querySelector('.guard');
    const chip = Array.from(guard.querySelectorAll('.chip')).find((c) => c.title.startsWith('#ffff00'));
    expect(chip.title).toBe('#ffff00 is not on this page, and no page colour is close to it');
    expect(chip.textContent).toContain('no close page colour');
  });

  it('renders Side-by-side inside a copy of the element wrapper chain', async () => {
    const win = await boot();
    const design = win.__devtool_design;
    const target = win.document.getElementById('target');
    design.start();
    design.selectElement(target);
    design.addAlternative('<h3 class="t2">Plan B</h3>', { note: 'b' });
    design.setMode('side');
    // Both specimens, stacked, each labelled with its name and real width.
    const frames = panelRoot(win).querySelectorAll('iframe.frender');
    expect(frames).toHaveLength(2);
    const caps = Array.from(panelRoot(win).querySelectorAll('.pv-cap b')).map((b) => b.textContent);
    expect(caps).toEqual(['Original', 'B']);
    const frame = frames[1];
    const doc = new win.DOMParser().parseFromString(frame.srcdoc, 'text/html');
    const wrapper = doc.querySelector('.list > .card');
    expect(wrapper).not.toBeNull();
    expect(wrapper.querySelector('h3.t2').textContent).toBe('Plan B');
    expect(wrapper.getAttribute('style') || '').not.toMatch(/display\s*:\s*none/);
    expect(doc.querySelector('.list').getAttribute('style')).toMatch(/display:block/);
    // The page's own CSS rides along.
    expect(frame.srcdoc).toContain('.card { padding: 16px;');
  });

  it('ships the current option, steps with the keyboard, and reports honest status', async () => {
    const win = await boot();
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.getElementById('target'));
    const root = panelRoot(win);
    expect(root.querySelector('.status').textContent).toMatch(/request sent to your AI/);

    const key = (k) => win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true }));
    key('1');
    expect(design.getState().currentIndex).toBe(0);
    key('ArrowRight');
    expect(design.getState().currentIndex).toBe(1);
    key('ArrowLeft');
    expect(design.getState().currentIndex).toBe(0);
    // Ship is disabled on the original; on an option it sends the exact element.
    expect(root.querySelector('button[aria-label="Ship this option"]').disabled).toBe(true);
    key('2');
    root.querySelector('button[aria-label="Ship this option"]').click();
    const chats = designFrames('design_chat');
    expect(chats).toHaveLength(1);
    expect(chats[0].data.message).toMatch(/^Ship option 2 of \d+ \(“Compact”\)/);
    expect(chats[0].data.currentHTML).toMatch(/^<div class="card" id="target" style="[^"]*padding:8px/);
    expect(root.querySelector('.status').textContent).toMatch(/Ship request sent for “Compact”/);
    expect(chats[0].data.intent).toBe('ship');
    // A second request for the same option is suppressed, and the button says so.
    const shipBtn = root.querySelector('button[aria-label="Ship this option"]');
    expect(shipBtn.disabled).toBe(true);
    expect(shipBtn.textContent).toContain('Ship requested');

    // A dead socket is said out loud, never "sent".
    for (const s of rt.sockets) s.readyState = 3;
    key('3');
    root.querySelector('button[aria-label="Ship this option"]').click();
    expect(root.querySelector('.status').textContent).toMatch(/Not sent/);
    expect(root.querySelector('.status').className).toContain('error');
  });

  it('builds its chrome from the kit: live token vars, the agnt type ramp and the mode shell', async () => {
    const win = await boot();
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.getElementById('target'));
    const root = panelRoot(win);
    const css = root.querySelector('style:not(#__devtool-kit-styles)').textContent;
    // Colours are var(--agnt-*) references: they follow the host scheme live.
    expect(css).toContain('var(--agnt-');
    // agnt's own font, never the host page's.
    expect(css).toContain(win.__devtoolTokens.font.sans);
    expect(css).not.toContain('Inter, sans-serif;');
    // The header is the kit mode shell; Ship is its primary action.
    const shell = root.querySelector('.dock .agnt-shell');
    expect(shell).not.toBeNull();
    expect(shell.textContent).toContain('Design');
    expect(shell.querySelector('[data-agnt-primary]').getAttribute('aria-label')).toBe('Ship this option');
    for (const label of ['In place', 'Compare with original', 'Side-by-side', 'Overlay']) {
      expect(root.querySelector('button[aria-label="' + label + '"]')).not.toBeNull();
    }
    expect(root.querySelector('button[aria-label="Previous alternative"]')).not.toBeNull();
    expect(root.querySelector('button[aria-label="Next alternative"]')).not.toBeNull();
    expect(root.querySelector('input[placeholder="Describe changes…"]')).not.toBeNull();
    expect(root.querySelector('button[aria-label="Close design panel"]')).not.toBeNull();
    // Escape closes design mode through the shared overlay stack.
    win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(design.getState().isActive).toBe(false);
    expect(swapped(win)).toBeNull();
  });
});

function panelRoot(win) {
  const mount = win.__devtoolGetMountRoot ? win.__devtoolGetMountRoot() : win.document;
  const host = mount.querySelector('#__devtool-design-panel') || win.document.getElementById('__devtool-design-panel');
  return host.shadowRoot || host;
}

const METRIC_PAGE = `<!doctype html><html><head><style>
  :root { --line: #263a8f; --bg: #0f1117; --panel: #171a23; --txt: #e6e9ef; --acc: #4f8cff; --acc2: #22c55e; }
  body { background: var(--bg); color: rgb(230, 233, 239); font-family: Inter, sans-serif; }
  .cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
  .card { background-color: rgb(23, 26, 35); border: 1px solid rgb(38, 58, 143); border-radius: 12px; padding: 18px; }
  .card .label { font-size: 13px; }
  .card .num { font-size: 28px; font-weight: 700; margin-top: 6px; }
  .card .delta { font-size: 13px; margin-top: 6px; }
  .badge { border-radius: 99px; padding: 2px 9px; font-size: 12px; }
  h1 { font-size: 22px; margin: 0 0 4px; }
</style></head><body>
  <h1>Dashboard</h1>
  <div class="cards">
    <div class="card"><div class="label">Revenue</div><div class="num">$48,250</div><div class="delta up">▲ 12.4% vs last week</div></div>
    <div class="card"><div class="label">Active users</div><div class="num">3,182</div><div class="delta up">▲ 4.1%</div></div>
    <div class="card"><div class="label">Open tickets</div><div class="num">27</div><div class="delta">▼ 6 today</div></div>
  </div>
  <span class="badge">Paid</span>
</body></html>`;

// ── Phase B (round 11): ring, motion, fit + meaning guards, verified ship,
// docking against occupied space, compare scrubber, delivery acks. ─────────

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

function overlayRoot(win) {
  const mount = win.__devtoolGetMountRoot ? win.__devtoolGetMountRoot() : win.document;
  const host = mount.querySelector('#__devtool-design-overlay-preview');
  return host.shadowRoot || host;
}

function serverFrame(msg) {
  const s = rt.sockets.at(-1);
  s.onmessage({ data: JSON.stringify(msg) });
}

// stubGeometry lays the Revenue card out: original 324 × 130 in a 3-column
// row; the swapped option is `cloneRect(clone)`; a text leaf containing
// `wrapText` is 72px tall (4+ lines).
function stubGeometry(win, { cloneRect = () => rect(16, 40, 324, 130), wrapText = null, extra = () => null } = {}) {
  const proto = win.HTMLElement.prototype;
  const orig = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function () {
    const x = extra(this);
    if (x) return x;
    if (this.hasAttribute('data-devtool-design-swap')) return cloneRect(this);
    if (this.matches('.cards > .card:first-child')) return rect(16, 40, 324, 130);
    if (this.matches('.cards > .card:nth-child(2)')) return rect(356, 40, 324, 130);
    if (this.matches('.cards > .card:nth-child(3)')) return rect(696, 40, 324, 130);
    if (wrapText && this.closest('[data-devtool-design-swap]') && this.children.length === 0 && this.textContent.includes(wrapText)) return rect(30, 60, 40, 72);
    if (this.closest('.cards')) return rect(30, 60, 200, 18);
    return orig.call(this);
  };
}

describe('design mode · round 11', () => {
  it('rings the element being redesigned on the page, tagged with the option and its place', async () => {
    const win = await boot(METRIC_PAGE);
    stubGeometry(win);
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.querySelector('.cards .card'));
    const ring = overlayRoot(win).querySelector('.ring');
    expect(ring.style.display).toBe('block');
    expect(ring.querySelector('.ring-tag').textContent).toBe('Revenue · Value first · 2 of 4');
    expect(ring.classList.contains('draft')).toBe(true); // instant options are drafts
    // 4px outside the slot, radius = element radius + 4.
    expect(ring.style.left).toBe('12px');
    expect(ring.style.width).toBe('332px');
    design.next();
    expect(ring.querySelector('.ring-tag').textContent).toBe('Revenue · Change first · 3 of 4');
    // Holding O shows the original, and the tag says so.
    win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'o', bubbles: true }));
    expect(ring.querySelector('.ring-tag').textContent).toBe('Original');
    win.document.dispatchEvent(new win.KeyboardEvent('keyup', { key: 'o', bubbles: true }));
    expect(ring.querySelector('.ring-tag').textContent).toContain('Change first');
    // The ring never enters the page DOM.
    expect(win.document.body.querySelector('.ring')).toBeNull();
  });

  it('animates option changes in the direction of travel, never a hard cut; a held-O peek is instant', async () => {
    const calls = [];
    const win = await boot(METRIC_PAGE, {
      before: (w) => { w.HTMLElement.prototype.animate = function (kf, o) { calls.push({ el: this, kf, o }); return { cancel() {} }; }; },
    });
    // Option 2 is shorter than option 1: the box eases between the heights.
    stubGeometry(win, { cloneRect: (c) => rect(16, 40, 324, c.getAttribute('data-devtool-design-swap') === '2' ? 96 : 130) });
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.querySelector('.cards .card'));
    calls.length = 0;
    design.next();
    expect(calls[0].kf[0].transform).toBe('translate(6px, 0px)');
    expect(calls[0].kf[0].opacity).toBe(0);
    expect(calls[0].o.duration).toBe(180);
    const height = calls.find((c) => c.kf[0].height);
    expect(height.kf[0].height).toBe('130px');
    expect(height.kf[1].height).toBe('96px');
    calls.length = 0;
    design.previous();
    expect(calls[0].kf[0].transform).toBe('translate(-6px, 0px)');
    calls.length = 0;
    win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'o', bubbles: true }));
    win.document.dispatchEvent(new win.KeyboardEvent('keyup', { key: 'o', bubbles: true }));
    expect(calls).toHaveLength(0);
    // Reduced motion: an opacity-only fade.
    win.__devtoolTokens.motion = () => ({ reduce: true, dur: { fast: 0, base: 0, slow: 0, deliberate: 0 }, ease: win.__devtoolTokens.ease, transition: () => 'none', t: () => 'none' });
    calls.length = 0;
    design.next();
    expect(calls).toHaveLength(1);
    expect(calls[0].kf[0]).toEqual({ opacity: 0.4 });
  });

  it('flags an option that breaks its slot (fit guard) and sends the measured issues on request', async () => {
    const win = await boot(METRIC_PAGE);
    stubGeometry(win, {
      cloneRect: (c) => (c.innerHTML.includes('dense') ? rect(16, 40, 324, 196) : rect(16, 40, 324, 130)),
      wrapText: 'this week',
    });
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.querySelector('.cards .card'));
    const root = panelRoot(win);
    // An option that fits is not flagged.
    expect(design.getState().fitIssues).toEqual([]);
    expect(root.querySelector('.check.fit').classList.contains('on')).toBe(false);

    const dense = '<div class="dense" style="display:flex;gap:16px"><div class="num">$48,250</div><div><div class="label">Revenue</div><div class="delta up">▲ 12.4% vs last week this week</div></div></div>';
    const res = design.addAlternative(dense, { label: 'variation', note: 'dense row' });
    expect(res.success).toBe(true);
    const issues = design.getState().fitIssues;
    expect(issues.some((s) => /wraps onto \d+ lines at 324px$/.test(s))).toBe(true);
    expect(issues).toContain('Height changes 130 → 196px (+51%)');
    const card = root.querySelector('.check.fit');
    expect(card.classList.contains('on')).toBe(true);
    expect(card.textContent).toContain('Tight fit · “Dense row” breaks its slot');
    expect(root.querySelector('.meta .flag-fit').textContent).toBe('Tight fit');
    expect(root.querySelector('.dot.on').classList.contains('flag')).toBe(true);
    expect(overlayRoot(win).querySelector('.ring').classList.contains('flag')).toBe(true);

    Array.from(card.querySelectorAll('button')).find((b) => b.textContent.includes('Ask your AI to fix the fit')).click();
    const chats = designFrames('design_chat');
    expect(chats).toHaveLength(1);
    expect(chats[0].data.intent).toBe('fit');
    expect(chats[0].data.constraints.fitIssues).toEqual(issues);
    expect(chats[0].data.message).toMatch(/^Fix the fit of “Dense row” at 324px: /);
  });

  it('flags an option that changes what the metric says, and makes shipping it an explicit choice', async () => {
    const win = await boot(METRIC_PAGE);
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.querySelector('.cards .card'));
    // Kept meaning: nothing flagged.
    expect(design.checkContent('<div class="num">$48,250</div><div class="label">Revenue</div><div class="delta">▲ 12.4% vs last week</div>')).toEqual([]);
    // Period rewritten, change dropped, label dropped: each named.
    expect(design.checkContent('<div class="label">Revenue</div><div class="num">$48,250</div><div class="delta">▲ 12.4% this week</div>'))
      .toEqual(['Comparison changed: vs last week → this week']);
    expect(design.checkContent('<div class="label">Revenue</div><div class="num">$48,250</div><div class="delta">12.4%</div>'))
      .toEqual(['Comparison period dropped: “vs last week”']);
    expect(design.checkContent('<div class="num">$48,250</div>')).toEqual([
      'Label “Revenue” is missing', 'Change “▲ 12.4% vs last week” is missing', 'Comparison period dropped: “vs last week”']);

    const res = design.addAlternative('<div class="label">Revenue</div><div class="num">$48,250</div><div class="delta up">▲ 12.4% this week</div>', { note: 'strip' });
    expect(res.flagged).toEqual(['Comparison changed: vs last week → this week']);
    const root = panelRoot(win);
    expect(root.querySelector('.check.meaning').textContent).toContain('Comparison changed: vs last week → this week');
    expect(root.querySelector('.meta .flag-meaning').textContent).toBe('Meaning changed');

    // Ship is held behind "Ship anyway".
    root.querySelector('button[aria-label="Ship this option"]').click();
    expect(designFrames('design_chat')).toHaveLength(0);
    const status = root.querySelector('.status');
    expect(status.textContent).toContain('changes what the metric says: Comparison changed: vs last week → this week');
    Array.from(status.querySelectorAll('button')).find((b) => b.textContent === 'Ship anyway').click();
    const chats = designFrames('design_chat');
    expect(chats).toHaveLength(1);
    expect(chats[0].data.intent).toBe('ship');
    expect(chats[0].data.constraints.contentChanges).toEqual(['Comparison changed: vs last week → this week']);
  });

  it('stands the period check down when the user asked about the period', async () => {
    const win = await boot(METRIC_PAGE);
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.querySelector('.cards .card'));
    design.chat('show this week instead of the weekly comparison');
    expect(design.checkContent('<div class="label">Revenue</div><div class="num">$48,250</div><div class="delta">▲ 12.4% this week</div>')).toEqual([]);
  });

  it('reports delivery from the proxy ack: whole sentences, never truncated', async () => {
    const win = await boot(METRIC_PAGE);
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.querySelector('.cards .card'));
    const [st] = designFrames('design_state');
    expect(st.data.client_id).toMatch(/^design-/);
    const root = panelRoot(win);
    const text = () => root.querySelector('.agnt-status-text').textContent;
    expect(text()).toBe('3 instant options ready · request sent to your AI');
    serverFrame({ type: 'panel_ack', client_id: st.data.client_id, status: 'logged' });
    expect(text()).toBe('3 instant options ready · saved in agnt’s proxy log; no AI session is attached');
    expect(root.querySelector('.status').getAttribute('data-tone')).toBe('warning');
    // The status text is never clipped by CSS.
    const kitCss = root.querySelector('#__devtool-kit-styles').textContent;
    expect(kitCss).toMatch(/\.agnt-status-text \{[^}]*white-space: normal/);

    design.chat('tighter');
    const [chatMsg] = designFrames('design_chat');
    serverFrame({ type: 'panel_ack', client_id: chatMsg.data.client_id, status: 'delivered' });
    expect(text()).toBe('Sent “tighter” · your AI has it');
    // The agent visibly acting is the only thing that says "working".
    serverFrame({ type: 'execute', id: 'x1', code: "__devtool.inspect('.cards .card')", frame_id: '' });
    expect(text()).toMatch(/^Sent “tighter” · AI working · .+ · 0:0\d$/);
    design.addAlternative('<div class="label">Revenue</div><div class="num">$48,250</div><div class="delta up">▲ 12.4% vs last week</div>', { note: 'calm' });
    expect(text()).toBe('1 new option received for “tighter”');
    // The arrival is tied to the prompt that asked for it.
    expect(root.querySelector('.cap').textContent).toBe('for “tighter”');
  });

  it('keeps the view when the user is stepping through options; new arrivals wait behind View', async () => {
    const win = await boot(METRIC_PAGE);
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.querySelector('.cards .card'));
    design.chat('tighter');
    const root = panelRoot(win);
    root.querySelector('button[aria-label="Previous alternative"]').click();
    expect(design.getState().currentIndex).toBe(0);
    design.addAlternative('<div class="label">Revenue</div><div class="num">$48,250</div><div class="delta up">▲ 12.4% vs last week</div>', { note: 'calm' });
    expect(design.getState().currentIndex).toBe(0);
    const view = Array.from(root.querySelectorAll('.status button')).find((b) => b.textContent === 'View');
    view.click();
    expect(design.getState().currentIndex).toBe(4);
  });

  it('ship is a request: the receipt advances on the ack, the agent acting, and a measured match', async () => {
    const win = await boot(METRIC_PAGE);
    const design = win.__devtool_design;
    design.start();
    stubGeometry(win);
    const target = win.document.querySelector('.cards .card');
    design.selectElement(target);
    const html = '<div class="label">Revenue</div><div class="num" style="font-size:22px">$48,250</div><div class="delta up">▲ 12.4% vs last week</div>';
    design.addAlternative(html, { note: 'compact strip' });
    const root = panelRoot(win);
    root.querySelector('button[aria-label="Ship this option"]').click();
    const [shipMsg] = designFrames('design_chat');
    const rcpt = root.querySelector('.rcpt .agnt-stepper');
    expect(rcpt.getAttribute('data-stage')).toBe('sending');
    expect(rcpt.textContent).toContain('edit requested for “Compact strip”');
    // The record survives a reload, with the preview's measured signature.
    const rec = JSON.parse(win.sessionStorage.getItem('__devtool_design:ship:/page'));
    expect(rec).toMatchObject({ name: 'Compact strip', selector: expect.any(String) });
    expect(rec.sig.text).toBe('Revenue$48,250▲ 12.4% vs last week');
    serverFrame({ type: 'panel_ack', client_id: shipMsg.data.client_id, status: 'delivered' });
    expect(rcpt.getAttribute('data-stage')).toBe('sent');
    serverFrame({ type: 'tool_event', payload: { name: 'Edit', action: 'call', detail: '/srv/app/dashboard.html' } });
    expect(rcpt.getAttribute('data-stage')).toBe('working');
    expect(rcpt.textContent).toContain('dashboard.html');

    // The dev server hot-swaps the element: it is compared with the preview.
    target.innerHTML = html;
    await tick(350);
    expect(rcpt.getAttribute('data-stage')).toBe('verified');
    expect(rcpt.textContent).toContain('Matches preview');
    expect(root.querySelector('.agnt-status-text').textContent).toBe('Shipped · “Compact strip” matches the preview');
    expect(win.sessionStorage.getItem('__devtool_design:ship:/page')).toBeNull();
    expect(win.__devtoolKit.spotlight.current()).toMatchObject({ tone: 'success', label: 'Shipped · matches the preview' });
  });

  it('says Differs, with what differs, when the re-rendered element is not the preview', async () => {
    const win = await boot(METRIC_PAGE);
    const design = win.__devtool_design;
    design.start();
    const target = win.document.querySelector('.cards .card');
    design.selectElement(target);
    design.addAlternative('<div class="label">Revenue</div><div class="num">$48,250</div><div class="delta up">▲ 12.4% vs last week</div><div class="label">new</div>', { note: 'extra' });
    const root = panelRoot(win);
    root.querySelector('button[aria-label="Ship this option"]').click();
    target.innerHTML = '<div class="label">Revenue</div><div class="num">$48,250</div>';
    await tick(350);
    const rcpt = root.querySelector('.rcpt .agnt-stepper');
    expect(rcpt.getAttribute('data-stage')).toBe('working');
    expect(root.querySelector('.agnt-status-text').textContent).toBe('Element re-rendered · differs from the preview of “Extra”');
    expect(root.querySelector('.agnt-status-detail').textContent).toContain('Text differs from the preview');
    Array.from(root.querySelectorAll('.status button')).find((b) => b.textContent === 'Ask your AI to match').click();
    const match = designFrames('design_chat').at(-1);
    expect(match.data.intent).toBe('match');
    expect(match.data.message).toContain('Text differs from the preview');
  });

  it('verifies a ship after the page reloads: Matches preview, from a measured comparison', async () => {
    const sig = { text: 'Revenue$48,250▲ 12.4% vs last week', leaves: [], tags: 'div div div', width: 0, height: 0 };
    const win = await boot(METRIC_PAGE, {
      before: (w) => w.sessionStorage.setItem('__devtool_design:ship:/page', JSON.stringify({
        ref: 'design-x', index: 4, name: 'Compact strip', target: 'Revenue', selector: '.cards > .card:nth-child(1)', sig, at: Date.now(), loads: 0,
      })),
    });
    await tick(900);
    const mount = win.__devtoolGetMountRoot();
    const host = mount.querySelector('#__devtool-design-result');
    expect(host).not.toBeNull();
    const card = host.shadowRoot;
    expect(card.querySelector('.agnt-stepper').getAttribute('data-stage')).toBe('verified');
    expect(card.textContent).toContain('Shipped · “Compact strip” matches the preview');
    expect(win.sessionStorage.getItem('__devtool_design:ship:/page')).toBeNull();
  });

  it('a reload that finds a different element keeps the check open and says Differs', async () => {
    const sig = { text: 'Revenue$48,250 12.4%', leaves: [], tags: 'div div div', width: 0, height: 0 };
    const win = await boot(METRIC_PAGE, {
      before: (w) => w.sessionStorage.setItem('__devtool_design:ship:/page', JSON.stringify({
        ref: 'design-y', index: 4, name: 'Compact strip', target: 'Revenue', selector: '.cards > .card:nth-child(1)', sig, at: Date.now(), loads: 0,
      })),
    });
    await tick(900);
    const card = win.__devtoolGetMountRoot().querySelector('#__devtool-design-result').shadowRoot;
    expect(card.textContent).toContain('Page reloaded · differs from the preview of “Compact strip”');
    expect(card.querySelector('.agnt-status').getAttribute('data-tone')).toBe('warning');
    const kept = JSON.parse(win.sessionStorage.getItem('__devtool_design:ship:/page'));
    expect(kept.loads).toBe(1);
  });

  it('docks against free space: not over the next section, and collapses when every spot covers content', async () => {
    const win = await boot(METRIC_PAGE.replace('<span class="badge">Paid</span>', '<section class="invoices">Recent invoices</section><span class="badge">Paid</span>'));
    Object.defineProperty(win, 'innerWidth', { value: 1600, configurable: true });
    Object.defineProperty(win, 'innerHeight', { value: 900, configurable: true });
    const section = rect(16, 186, 1004, 700);
    stubGeometry(win, {
      extra: (el) => {
        if (el.matches('.cards')) return rect(16, 40, 1004, 130);
        if (el.matches('.invoices')) return section;
        if (el.matches('h1')) return rect(16, 4, 300, 28);
        return null;
      },
    });
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.querySelector('.cards .card'));
    const dock = panelRoot(win).querySelector('.dock');
    const box = { left: parseFloat(dock.style.left), top: parseFloat(dock.style.top), width: parseFloat(dock.style.width), height: 150 };
    const hits = (r) => box.left < r.right && box.left + box.width > r.left && box.top < r.bottom && box.top + box.height > r.top;
    expect(hits(section)).toBe(false);
    expect(hits(rect(16, 40, 1004, 130))).toBe(false);
    expect(box.left).toBe(1020 + 12); // right of the card row
    expect(dock.hasAttribute('data-compact')).toBe(false);

    // A narrow viewport: every spot covers something, so the panel collapses.
    Object.defineProperty(win, 'innerWidth', { value: 1040, configurable: true });
    win.dispatchEvent(new win.Event('resize'));
    expect(dock.hasAttribute('data-compact')).toBe(true);
  });

  it('compares inside the element: a divider over the option, moved with [ ] and flipped by holding O', async () => {
    const win = await boot(METRIC_PAGE);
    stubGeometry(win);
    const design = win.__devtool_design;
    design.start();
    design.selectElement(win.document.querySelector('.cards .card'));
    panelRoot(win).querySelector('button[aria-label="Compare with original"]').click();
    expect(design.getState().previewMode).toBe('compare');
    // The option stays in the real slot.
    expect(swapped(win)).not.toBeNull();
    const cmp = overlayRoot(win).querySelector('.cmp');
    expect(cmp.style.display).toBe('block');
    expect(cmp.style.width).toBe('324px');
    const frame = cmp.querySelector('.cmp-orig iframe');
    const doc = new win.DOMParser().parseFromString(frame.srcdoc, 'text/html');
    expect(doc.querySelector('.cards > .card .num').textContent).toBe('$48,250');
    expect(doc.querySelector('.cards > .card').getAttribute('style')).toContain('width:324px');
    const divider = cmp.querySelector('[role="slider"]');
    expect(divider.getAttribute('aria-valuenow')).toBe('50');
    expect(divider.style.left).toBe('50%');
    expect(cmp.querySelector('.cmp-tag.l').textContent).toBe('Original');
    expect(cmp.querySelector('.cmp-tag.r').textContent).toBe('Value first');
    const key = (type, k) => win.document.dispatchEvent(new win.KeyboardEvent(type, { key: k, bubbles: true }));
    key('keydown', ']');
    expect(divider.getAttribute('aria-valuenow')).toBe('60');
    key('keydown', 'o');
    expect(divider.getAttribute('aria-valuenow')).toBe('100');
    key('keyup', 'o');
    expect(divider.getAttribute('aria-valuenow')).toBe('60');
    // Leaving compare takes the layer down.
    design.setMode('inplace');
    expect(cmp.style.display).toBe('none');
  });
});
