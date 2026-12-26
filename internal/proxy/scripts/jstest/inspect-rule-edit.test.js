// @vitest-environment node
// E7b: In-place rule edits for Inspect multi-select.
// Covers CSSRule object identity, in-place preview, toggle check, per-property
// and shorthand longhand restoration, two edits on one rule, app mutation
// survival, revalidation (MutationObserver + <link> load + 500 ms poll +
// CSSOM normalisation + stop after Attach), conversion on reload (winning
// members only + gone members named with elementGone + undo), utility confirm,
// Keep/Drop overlapping per-element edits, frame session lock/refusal,
// Add to a rule ordering/filtering, and style-rule-edit golden parity.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadModules, moduleOrder, shipped, withLazyEditor, focusInspectRows, wait } from './load-bundle.js';

vi.setConfig({ testTimeout: 30000 });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../..');

let rt = null;
const rafTimers = new Set();
const rafShim = (fn) => { const id = setTimeout(() => { rafTimers.delete(id); fn(0); }, 0); rafTimers.add(id); return id; };
const cancelRafShim = (id) => { rafTimers.delete(id); clearTimeout(id); };

afterEach(() => {
  for (const id of rafTimers) clearTimeout(id);
  rafTimers.clear();
  if (rt) {
    try { if (rt.window && rt.window.__devtool_style_editor) rt.window.__devtool_style_editor.close(); } catch (e) { /* ignore */ }
    rt.close();
    rt = null;
  }
});

const PAGE = `<!doctype html><html><head><style id="main-sheet">
  :root { --space-5: 20px; }
  div { box-sizing: border-box; }
  .card {
    padding: 4px;
    color: rgb(0, 0, 0);
  }
  .featured { border-width: 1px; }
  #c6 { padding: 10px; }
  .p-4 { margin: 4px; }
  .mixed-tag { margin-top: 8px; }
  @media (min-width: 9999px) {
    .card { letter-spacing: 2px; }
  }
</style></head><body>
  <div class="card featured" id="c1">Card one</div>
  <div class="card featured" id="c2">Card two</div>
  <div class="card" id="c3">Card three</div>
  <div class="card" id="c4">Card four</div>
  <div class="card" id="c5">Card five</div>
  <div class="card" id="c6">Card six</div>
  <div class="mixed-tag" id="mt1">Mixed div</div>
  <section class="mixed-tag" id="mt2">Mixed section</section>
  <div class="p-4" id="u1">u1</div>
  <div class="p-4" id="u2">u2</div>
  <div class="p-4" id="u3">u3</div>
  <div class="p-4" id="u4">u4</div>
  <div class="p-4" id="u5">u5</div>
  <div class="p-4" id="u6">u6</div>
  <div class="p-4" id="u7">u7</div>
  <div class="p-4" id="u8">u8</div>
  <div class="p-4" id="u9">u9</div>
  <div class="p-4" id="u10">u10</div>
</body></html>`;

const MODULES = new Set([
  'frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom', 'toast',
  'palette', 'style-editor-loader', 'style-editor', 'override-store', 'transform',
]);

const tick = (ms = 10) => wait(ms);

// jsdom parses <style> into a static internal cascade snapshot and does NOT
// recompute getComputedStyle() after CSSStyleRule.style.setProperty /
// removeProperty. This helper makes getComputedStyle() read the live CSSOM
// cascade (specificity, !important, source order, inline styles), matching
// real browser behavior so the synchronous toggle check runs genuinely.
function installLiveCssomComputedStyle(win) {
  const origGCS = win.getComputedStyle.bind(win);
  const spec = (sel) => {
    const s = String(sel).replace(/"[^"]*"|'[^']*'/g, '');
    const ids = (s.match(/#[\w-]+/g) || []).length;
    const cls = (s.match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g) || []).length;
    const types = (s.replace(/#[\w-]+|\.[\w-]+|\[[^\]]*\]|:[\w-]+(\([^)]*\))?/g, ' ')
      .match(/(^|[\s>+~])([a-zA-Z][\w-]*)/g) || []).length;
    return ids * 10000 + cls * 100 + types;
  };
  win.getComputedStyle = (el, pseudo) => {
    const base = origGCS(el, pseudo);
    if (pseudo || !el || el.nodeType !== 1) return base;
    return new Proxy(base, {
      get(target, prop) {
        if (prop === 'getPropertyValue') {
          return (p) => {
            if (!p || p.indexOf('--') === 0) return target.getPropertyValue(p);
            const inlVal = el.style ? el.style.getPropertyValue(p) : '';
            const inlImp = el.style ? el.style.getPropertyPriority(p) === 'important' : false;
            if (inlVal && inlImp) return inlVal;
            let best = null;
            let order = 0;
            const visit = (rules) => {
              for (let i = 0; i < rules.length; i++) {
                const r = rules[i];
                order++;
                if (r.cssRules && !r.selectorText) {
                  if (r.media && r.conditionText && !win.matchMedia(r.conditionText).matches) continue;
                  // jsdom has no container layout. The fixture's size container
                  // satisfies the width query, but only for its own name.
                  if (r.containerName && r.containerName !== win.document.body.style.containerName) continue;
                  visit(r.cssRules);
                  continue;
                }
                if (!r.selectorText || !r.style) continue;
                const val = r.style.getPropertyValue(p);
                if (!val) continue;
                const imp = r.style.getPropertyPriority(p) === 'important';
                for (const part of r.selectorText.split(',')) {
                  const pt = part.trim();
                  if (!pt || /:(hover|focus|active)/.test(pt)) continue;
                  let ok = false;
                  try { ok = el.matches(pt); } catch (e) { ok = false; }
                  if (!ok) continue;
                  const sp = spec(pt);
                  if (!best || (imp !== best.imp ? imp : (sp !== best.sp ? sp > best.sp : order >= best.order))) {
                    best = { val, imp, sp, order };
                  }
                }
              }
            };
            const sheets = [...(win.document.styleSheets || []), ...(win.document.adoptedStyleSheets || [])];
            for (const sh of sheets) {
              if (!sh || sh.disabled) continue;
              if (sh.ownerNode && sh.ownerNode.isConnected === false) continue;
              let rules = null;
              try { rules = sh.cssRules; } catch (e) { continue; }
              if (rules) visit(rules);
            }
            if (best && best.imp) return best.val;
            if (inlVal) return inlVal;
            if (best) return best.val;
            if (/^(padding|margin|border-radius|margin-top)/.test(p)) return '0px';
            if (p === 'color') return 'rgb(0, 0, 0)';
            return target.getPropertyValue(p);
          };
        }
        const v = target[prop];
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  };
}

const scripts = new Map();
async function boot(html = PAGE) {
  rt = loadModules(withLazyEditor(moduleOrder()).filter((n) => MODULES.has(n)), {
    scripts,
    html,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = rafShim;
      win.cancelAnimationFrame = cancelRafShim;
      if (typeof win.matchMedia !== 'function') {
        win.matchMedia = (q) => ({
          media: q,
          matches: !/min-width:\s*9999px/i.test(String(q || '')),
          addEventListener: () => {},
          removeEventListener: () => {},
        });
      }
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  await focusInspectRows(win, ['padding', 'margin', 'display', 'color', 'background-color']);
  if (win.document.readyState === 'loading') {
    await new Promise((r) => win.document.addEventListener('DOMContentLoaded', r));
  }
  installLiveCssomComputedStyle(win);
  for (const s of rt.sockets) s.open();

  const root = win.__devtoolGetMountRoot();
  const attached = [];
  win.__devtool_indicator = { addAttachment: (type, data) => attached.push({ type, data }) };

  return {
    win,
    root,
    attached,
    se: win.__devtool_style_editor,
    el: (id) => win.document.getElementById(id),
    panel: () => root.querySelector('#__devtool-style-panel'),
  };
}

async function loadIndicator() {
  const mods = withLazyEditor(moduleOrder()).filter((n) => n !== 'bootstrap');
  const inst = loadModules(mods, {
    html: '<!doctype html><html><body><div class="card" id="c1">A</div></body></html>',
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = rafShim;
      win.cancelAnimationFrame = cancelRafShim;
    },
  });
  expect(inst.errors).toEqual({});
  const win = inst.window;
  if (win.document.readyState === 'loading') {
    await new Promise((r) => win.document.addEventListener('DOMContentLoaded', r));
  }
  return {
    win,
    root: win.__devtoolGetMountRoot(),
    ind: win.__devtool_indicator,
    sockets: inst.sockets,
    close: () => inst.close(),
  };
}

function press(win, el) {
  el.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true }));
  el.dispatchEvent(new win.MouseEvent('mouseup', { bubbles: true, composed: true }));
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
}

const toasts = (t) => [...t.root.querySelectorAll('#__devtool-toast-container > *')].map((n) => n.textContent).join('\n');
const key = (t, k, mods = {}) => t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }));
const undo = (t) => key(t, 'z', { ctrlKey: true });
const attach = (t) => {
  press(t.win, t.panel().querySelector('#__devtool-style-attach-btn'));
  press(t.win, t.panel().querySelector('[data-review-send]'));
};
const resetAll = (t) => press(t.win, [...t.panel().querySelectorAll('button')].find((b) => b.textContent === 'Reset All'));

function palEdit(t, id, value) {
  const input = t.root.querySelector(`#__devtool-palette [data-palette-ctl="${id}"] input`);
  input.value = value;
  input.dispatchEvent(new t.win.Event('input', { bubbles: true }));
}

function findCardRule(win, sheetIdx = 0) {
  const sheet = win.document.styleSheets[sheetIdx];
  return [...sheet.cssRules].find((r) => r.selectorText === '.card');
}

describe('E7b: In-place rule edits', () => {
  it('per-element is the default with shared:, and Apply to the rule edits the CSSRule in place without a scoped copy rule', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2'), t.el('c3')]);
    await tick();

    const cardRule = findCardRule(t.win);
    expect(cardRule.style.getPropertyValue('padding')).toBe('4px');

    // Default edit goes per-element, never mutating the stylesheet rule.
    palEdit(t, 'padding', '20');
    await tick();
    expect(cardRule.style.getPropertyValue('padding')).toBe('4px');
    expect(t.el('c1').style.getPropertyValue('padding')).toBe('20px');
    expect(t.el('c2').style.getPropertyValue('padding')).toBe('20px');
    expect(t.el('c3').style.getPropertyValue('padding')).toBe('20px');
    expect(t.el('c4').style.getPropertyValue('padding')).toBe('');
    expect(t.se.getRuleEdits()).toHaveLength(0);
    expect(t.se.getChanges(t.el('c1')).find((c) => c.property === 'padding').source.shared).toBe(5);

    // Row offers "Apply to the rule" for padding in base scope.
    const applyBtn = t.panel().querySelector('[data-property-row="padding"] [data-apply-to-rule]');
    expect(applyBtn).not.toBeNull();
    expect(applyBtn.textContent).toBe('Apply to .card');

    const sheetsBefore = t.win.document.styleSheets.length;
    // Click Apply to the rule -> overlap dialog (since c1..c3 have per-element edits) -> Drop so rule shows.
    press(t.win, applyBtn);
    await tick();
    const dropBtn = t.panel().querySelector('[data-rule-overlap-drop]');
    expect(dropBtn).not.toBeNull();
    press(t.win, dropBtn);
    await tick();

    // Edited directly on the CSSRule in place — no scoped copy rule or extra <style>.
    expect(cardRule.style.getPropertyValue('padding')).toBe('20px');
    expect((t.win.document.getElementById('__devtool_scoped_edits') || {}).textContent || '').toBe('');
    expect(t.win.document.styleSheets.length).toBe(sheetsBefore);
    expect(t.el('c1').style.getPropertyValue('padding')).toBe('');
    expect(t.win.getComputedStyle(t.el('c4')).getPropertyValue('padding')).toBe('20px');
    // More specific #c6 rule still wins on the page.
    expect(t.win.getComputedStyle(t.el('c6')).getPropertyValue('padding')).toBe('10px');

    attach(t);
    expect(t.attached).toHaveLength(1);
    expect(t.attached[0].type).toBe('style-rule-edit');
    expect(t.attached[0].data.selector).toBe('.card');
    expect(t.attached[0].data.matches).toBe(6);
    expect(t.attached[0].data.members.map((m) => m.id)).toEqual(['c1', 'c2', 'c3']);
    expect(t.attached[0].data.changes[0].property).toBe('padding');
    expect(t.attached[0].data.changes[0].current).toBe('20px');
  });

  it('rule identity holds by CSSRule object across two identical .card rules in two sheets and in @layer blocks', async () => {
    const html = `<!doctype html><html><head>
      <style id="s1">.card { padding: 4px; }</style>
      <style id="s2">.card { padding: 8px; }</style>
    </head><body>
      <div class="card" id="c1">One</div>
      <div class="card" id="c2">Two</div>
    </body></html>`;
    const t = await boot(html);
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();

    const rule1 = t.win.document.styleSheets[0].cssRules[0];
    const rule2 = t.win.document.styleSheets[1].cssRules[0];
    expect(rule1.selectorText).toBe('.card');
    expect(rule2.selectorText).toBe('.card');
    expect(rule1).not.toBe(rule2);

    const res = t.se.applyToRule('padding', '24px', { confirmedUtility: true });
    expect(res.ok).toBe(true);
    // Winning rule (sheet 2) edited in place; sheet 1 untouched.
    expect(rule2.style.getPropertyValue('padding')).toBe('24px');
    expect(rule1.style.getPropertyValue('padding')).toBe('4px');

    // Removing sheet 2 invalidates the rule edit even though sheet 1 has an
    // identical ".card" selectorText. Identity by selector text would miss this!
    t.win.document.getElementById('s2').remove();
    await tick(20);
    t.se.revalidateRuleEdits('test');

    expect(t.se.getRuleEdits().filter((r) => !r.attached && !r.converted)).toHaveLength(0);
    expect(t.el('c1').style.getPropertyValue('padding')).toBe('24px');
    expect(t.el('c2').style.getPropertyValue('padding')).toBe('24px');
    expect(rule1.style.getPropertyValue('padding')).toBe('4px');

    // Also verify CSSRule object identity across two @layer blocks with identical ".card" selectors.
    t.se.close();
    const mkDecl = (init) => {
      const map = { ...init };
      return {
        get cssText() { return Object.entries(map).map(([k, v]) => `${k}: ${v};`).join(' '); },
        getPropertyValue: (p) => map[p] || '',
        getPropertyPriority: () => '',
        setProperty: (p, v) => { map[p] = v; },
        removeProperty: (p) => { delete map[p]; },
      };
    };
    const layerRuleA = { selectorText: '.card', style: mkDecl({ color: 'rgb(1, 2, 3)' }) };
    const layerRuleB = { selectorText: '.card', style: mkDecl({ color: 'rgb(4, 5, 6)' }) };
    const layerA = { name: 'base', cssRules: [layerRuleA], cssText: '@layer base { .card { color: rgb(1, 2, 3); } }' };
    const layerB = { name: 'theme', cssRules: [layerRuleB], cssText: '@layer theme { .card { color: rgb(4, 5, 6); } }' };
    const fakeSheet = { href: null, ownerNode: { id: 'layered', isConnected: true, hasAttribute: () => false }, cssRules: [layerA, layerB] };
    Object.defineProperty(t.win.document, 'styleSheets', { configurable: true, get: () => [fakeSheet] });
    t.win.getComputedStyle = () => ({
      getPropertyValue: (p) => (p === 'color' ? (layerRuleB.style.getPropertyValue('color') || layerRuleA.style.getPropertyValue('color')) : ''),
    });

    t.se.open(t.el('c1'));
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    const layerRes = t.se.applyToRule('color', 'rgb(9, 8, 7)', { confirmedUtility: true });
    expect(layerRes.ok).toBe(true);
    expect(layerRuleB.style.getPropertyValue('color')).toBe('rgb(9, 8, 7)');
    expect(layerRuleA.style.getPropertyValue('color')).toBe('rgb(1, 2, 3)');

    // Drop layerB while layerA still has ".card" -> must invalidate immediately.
    fakeSheet.cssRules = [layerA];
    t.se.revalidateRuleEdits('layer-drop');
    expect(t.se.getRuleEdits().filter((r) => !r.attached && !r.converted)).toHaveLength(0);
    expect(t.el('c1').style.getPropertyValue('color')).toBe('rgb(9, 8, 7)');
  });

  it('distinguishes equal weaker and stronger declarations at preview and Attach', async () => {
    const t = await boot(PAGE.replace('div {', 'div { padding:10px;'));
    const rule = findCardRule(t.win);
    t.se.open(t.el('c1'));
    t.se.setSelection([t.el('c1'), t.el('c6')]);
    await tick();
    const result = t.se.addToRule(rule, 'padding', '10px', { confirmedUtility: true });
    expect(result.ok).toBe(true);
    expect(result.effectiveMembers.map(el => el.id)).toEqual(['c1']);
    expect(result.losingMembers.map(el => el.id)).toEqual(['c6']);
    expect(rule.style.getPropertyValue('padding')).toBe('10px');
    attach(t);
    expect(t.attached[0].data.members.map(el => el.id)).toEqual(['c1']);
    expect(rule.style.getPropertyValue('padding')).toBe('10px');
    expect(rule.style.getPropertyPriority('padding')).toBe('');
  });

  it('refuses a rule when computed style cannot be read during the probe', async () => {
    const t = await boot();
    const rule = findCardRule(t.win);
    const el = t.el('c1');
    t.se.open(el);
    await tick();
    const computed = t.win.getComputedStyle.bind(t.win);
    t.win.getComputedStyle = (node, pseudo) => {
      const style = computed(node, pseudo);
      if (node !== el || !el.style.transitionProperty || rule.style.padding === '10px') return style;
      return new Proxy(style, { get(target, key) {
        if (key === 'getPropertyValue') return prop => {
          if (prop === 'padding') throw Error('cannot read padding');
          return target.getPropertyValue(prop);
        };
        return target[key];
      }});
    };
    const result = t.se.addToRule(rule,'padding','10px',{confirmedUtility:true});
    expect(result.ok).toBe(false);
    expect(rule.style.padding).toBe('4px');
    expect(t.panel().querySelector('[data-rule-losing-banner]').textContent).toContain('Could not verify');
  });

  it('separates a known override and an unreadable probe in one warning', async () => {
    const t = await boot(), rule = findCardRule(t.win);
    const nodes = ['c1','c2','c6'].map(t.el);
    t.se.open(nodes[0]);
    t.se.setSelection(nodes);
    await tick();
    const computed = t.win.getComputedStyle.bind(t.win);
    t.win.getComputedStyle = (node,pseudo) => {
      const style = computed(node,pseudo);
      if (!nodes.includes(node)) return style;
      return new Proxy(style, {get(target,key) {
        if (key === 'getPropertyValue') return p => {
          if (p !== 'padding') return target.getPropertyValue(p);
          if (node === nodes[1] && node.style.transitionProperty) throw Error('cannot read padding');
          return node === nodes[2] ? '20px' : rule.style.padding;
        };
        return target[key];
      }});
    };
    t.se.addToRule(rule,'padding','20px',{confirmedUtility:true});
    expect(t.panel().querySelector('[data-rule-losing-message]').textContent)
      .toBe('Another rule wins on 1 of 3 selected elements, and we could not verify that this rule wins on 1 more');
  });

  it('toggle check marks a member where a stronger rule gives the same value as not effective and offers per-element edits there', async () => {
    const t = await boot();
    const cardRule = findCardRule(t.win);
    // Make #c6's stronger rule produce the EXACT same value (20px) we will set on .card.
    const c6Rule = [...t.win.document.styleSheets[0].cssRules].find((r) => r.selectorText === '#c6');
    c6Rule.style.setProperty('padding', '20px');

    // Stub getComputedStyle so it reflects live rule cascade cleanly in jsdom.
    const origGCS = t.win.getComputedStyle.bind(t.win);
    t.win.getComputedStyle = (el) => {
      const base = origGCS(el);
      return new Proxy(base, {
        get(target, prop) {
          if (prop === 'getPropertyValue') {
            return (p) => {
              if (p === 'padding') {
                if (el.style.getPropertyValue('padding')) return el.style.getPropertyValue('padding');
                if (el.id === 'c6') return c6Rule.style.getPropertyValue('padding') || cardRule.style.getPropertyValue('padding') || '0px';
                if (el.classList && el.classList.contains('card')) return cardRule.style.getPropertyValue('padding') || '0px';
              }
              return target.getPropertyValue(p);
            };
          }
          const v = target[prop];
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
    };

    t.se.open(t.el('c1'));
    await tick();
    // Apply to c1, c2, c6 using c1's shared rule via explicit rule edit (since #c6 has a stronger rule,
    // test toggle check directly by applying to the .card rule while c1, c2, c6 are selected).
    t.se.setSelection([t.el('c1'), t.el('c2'), t.el('c6')]);
    await tick();

    // Add to rule or apply directly against .card rule (c6's #c6 rule gives 20px, same value).
    const res = t.se.addToRule(cardRule, 'padding', '20px', { confirmedUtility: true });
    expect(res.ok).toBe(true);
    expect(res.effectiveMembers.map((e) => e.id)).toEqual(['c1', 'c2']);
    expect(res.losingMembers.map((e) => e.id)).toEqual(['c6']);

    // Panel reports losing count and offers per-element edits for the losing member.
    const banner = t.panel().querySelector('[data-rule-losing-banner]');
    expect(banner).not.toBeNull();
    expect(banner.dataset.uiKit).toBe('toolbar');
    expect(banner.style.background).toBe(t.win.__devtoolTokens.theme().warningBg);
    expect(banner.textContent).toContain("Another rule wins on 1 of 3 selected elements");

    // Nothing queued in the rule edit for losing member c6.
    const re = t.se.getRuleEdits()[0];
    expect(re.members.map((e) => e.id)).toEqual(['c1', 'c2']);

    // Clicking the offered button queues a per-element edit on c6 only.
    const perElBtn = banner.querySelector('[data-rule-losing-per-element]');
    expect(perElBtn).not.toBeNull();
    press(t.win, perElBtn);
    await tick();
    expect(t.se.getChanges(t.el('c6')).find((c) => c.property === 'padding')?.current).toBe('20px');
    expect(t.el('c6').style.getPropertyValue('padding')).toBe('20px');
  });

  it('reports a late override without offering edits on the old selection', async () => {
    const t = await boot();
    const shown = [];
    t.win.__devtool_toast = {show: o => shown.push(o)};
    t.se.open(t.el('c1'));
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    expect(t.se.addToRule(findCardRule(t.win), 'padding', '20px', {confirmedUtility:true}).ok).toBe(true);
    t.se.setSelection([t.el('c3')]);
    t.el('c2').style.padding = '30px';
    attach(t);
    expect(shown.some(o => o.message.includes('no longer wins'))).toBe(true);
    expect(t.panel().querySelector('[data-rule-losing-banner]')).toBeNull();
  });

  it('reports overrides in the panel without a duplicate toast', async () => {
    const t = await boot();
    const shown = [], dismissed = [];
    t.win.__devtool_toast = { show: (o) => { shown.push(o); return shown.length; }, dismiss: (id) => dismissed.push(id) };
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2'), t.el('c6')]);
    await tick();
    expect(t.se.addToRule(findCardRule(t.win), 'padding', '20px', { confirmedUtility: true }).losingMembers.length).toBe(1);
    expect(shown).toEqual([]);
    expect(t.panel().querySelector('[data-rule-losing-banner]')).toBeTruthy();
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    expect(t.panel().querySelector('[data-rule-losing-banner]')).toBeNull();
    t.se.close();
    expect(dismissed).toEqual([]);
    expect(t.panel()?.querySelector('[data-rule-losing-banner]') || null).toBeNull();
  });

  it('two edits on one rule: undo of the second keeps the first in both orders', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();

    const cardRule = findCardRule(t.win);

    // Order A: padding then color.
    expect(t.se.applyToRule('padding', '20px', { confirmedUtility: true }).ok).toBe(true);
    expect(t.se.applyToRule('color', 'rgb(255, 0, 0)', { confirmedUtility: true }).ok).toBe(true);
    expect(cardRule.style.getPropertyValue('padding')).toBe('20px');
    expect(cardRule.style.getPropertyValue('color')).toBe('rgb(255, 0, 0)');

    undo(t);
    expect(cardRule.style.getPropertyValue('color')).toBe('rgb(0, 0, 0)');
    expect(cardRule.style.getPropertyValue('padding')).toBe('20px');
    expect(t.se.getRuleEdits().map((r) => r.property)).toEqual(['padding']);

    undo(t);
    expect(cardRule.style.getPropertyValue('padding')).toBe('4px');
    expect(t.se.getRuleEdits()).toHaveLength(0);

    // Order B: color then padding.
    expect(t.se.applyToRule('color', 'rgb(0, 128, 0)', { confirmedUtility: true }).ok).toBe(true);
    expect(t.se.applyToRule('padding', '32px', { confirmedUtility: true }).ok).toBe(true);
    undo(t);
    expect(cardRule.style.getPropertyValue('padding')).toBe('4px');
    expect(cardRule.style.getPropertyValue('color')).toBe('rgb(0, 128, 0)');
    undo(t);
    expect(cardRule.style.getPropertyValue('color')).toBe('rgb(0, 0, 0)');
  });

  it('an app change to another property of the same rule survives undo, row reset, and Reset All', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();

    const cardRule = findCardRule(t.win);
    expect(t.se.applyToRule('padding', '24px', { confirmedUtility: true }).ok).toBe(true);

    // Application mutates another property on the SAME CSSRule while our edit is queued.
    cardRule.style.setProperty('opacity', '0.5');

    // Undo restores padding without clobbering opacity.
    undo(t);
    expect(cardRule.style.getPropertyValue('padding')).toBe('4px');
    expect(cardRule.style.getPropertyValue('opacity')).toBe('0.5');

    // Row reset restores padding without clobbering another app property.
    expect(t.se.applyToRule('padding', '28px', { confirmedUtility: true }).ok).toBe(true);
    cardRule.style.setProperty('z-index', '42');
    const rowReset = t.panel().querySelector('[data-property-row="padding"] button[title="Reset to original"]');
    expect(rowReset).not.toBeNull();
    press(t.win, rowReset);
    await tick();
    expect(cardRule.style.getPropertyValue('padding')).toBe('4px');
    expect(cardRule.style.getPropertyValue('z-index')).toBe('42');
    expect(cardRule.style.getPropertyValue('opacity')).toBe('0.5');

    // Reset All also preserves app properties on the rule.
    expect(t.se.applyToRule('padding', '36px', { confirmedUtility: true }).ok).toBe(true);
    cardRule.style.setProperty('letter-spacing', '1px');
    resetAll(t);
    await tick();
    expect(cardRule.style.getPropertyValue('padding')).toBe('4px');
    expect(cardRule.style.getPropertyValue('letter-spacing')).toBe('1px');
  });

  it('shorthand longhands are restored accurately on undo and reset', async () => {
    const html = `<!doctype html><html><head><style>
      .card { padding: 4px 8px 12px 16px; color: rgb(1, 2, 3); }
    </style></head><body>
      <div class="card" id="c1">One</div>
      <div class="card" id="c2">Two</div>
    </body></html>`;
    const t = await boot(html);
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();

    const cardRule = findCardRule(t.win);
    expect(t.se.applyToRule('padding', '20px', { confirmedUtility: true }).ok).toBe(true);
    expect(cardRule.style.getPropertyValue('padding-top')).toBe('20px');
    expect(cardRule.style.getPropertyValue('padding-left')).toBe('20px');

    undo(t);
    expect(cardRule.style.getPropertyValue('padding-top')).toBe('4px');
    expect(cardRule.style.getPropertyValue('padding-right')).toBe('8px');
    expect(cardRule.style.getPropertyValue('padding-bottom')).toBe('12px');
    expect(cardRule.style.getPropertyValue('padding-left')).toBe('16px');
    expect(cardRule.style.getPropertyValue('color')).toBe('rgb(1, 2, 3)');
  });

  it('a replaced sheet converts the rule edit at once on winning members only, with notice, and undo reverts the conversion', async () => {
    const t = await boot();
    const cardRule = findCardRule(t.win);
    const c6Rule = [...t.win.document.styleSheets[0].cssRules].find((r) => r.selectorText === '#c6');
    const origGCS = t.win.getComputedStyle.bind(t.win);
    t.win.getComputedStyle = (el) => {
      const base = origGCS(el);
      return new Proxy(base, {
        get(target, prop) {
          if (prop === 'getPropertyValue') {
            return (p) => {
              if (p === 'padding') {
                if (el.style.getPropertyValue('padding')) return el.style.getPropertyValue('padding');
                if (el.id === 'c6') return c6Rule.style.getPropertyValue('padding') || '10px';
                if (el.classList && el.classList.contains('card')) return cardRule.style.getPropertyValue('padding') || '0px';
              }
              return target.getPropertyValue(p);
            };
          }
          const v = target[prop];
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
    };

    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2'), t.el('c6')]);
    await tick();

    const res = t.se.addToRule(cardRule, 'padding', '20px', { confirmedUtility: true });
    expect(res.ok).toBe(true);
    expect(res.effectiveMembers.map((e) => e.id)).toEqual(['c1', 'c2']);
    expect(res.losingMembers.map((e) => e.id)).toEqual(['c6']);

    // Replace the <style> sheet (simulating HMR). MutationObserver triggers immediately.
    t.win.document.getElementById('main-sheet').remove();
    const freshStyle = t.win.document.createElement('style');
    freshStyle.textContent = '.card { padding: 4px; } #c6 { padding: 10px; }';
    t.win.document.head.appendChild(freshStyle);
    await tick(30);

    // Winning members (c1, c2) converted to previewed per-element changes.
    expect(t.el('c1').style.getPropertyValue('padding')).toBe('20px');
    expect(t.el('c2').style.getPropertyValue('padding')).toBe('20px');
    expect(t.se.getChanges(t.el('c1')).find((c) => c.property === 'padding')?.current).toBe('20px');
    expect(t.se.getChanges(t.el('c2')).find((c) => c.property === 'padding')?.current).toBe('20px');

    // Losing member (c6) left completely untouched.
    expect(t.el('c6').style.getPropertyValue('padding')).toBe('');
    expect(t.se.getChanges(t.el('c6'))).toHaveLength(0);

    expect(toasts(t)).toContain('The stylesheet was reloaded; the change now applies to the 2 elements selected when you made it');

    // Undo reverts the conversion cleanly.
    undo(t);
    expect(t.el('c1').style.getPropertyValue('padding')).toBe('');
    expect(t.el('c2').style.getPropertyValue('padding')).toBe('');
    expect(t.se.getChanges(t.el('c1'))).toHaveLength(0);
    expect(t.se.getChanges(t.el('c2'))).toHaveLength(0);
  });

  it.each(['identical', 'other text', 'CSSOM', 'media', 'same sheet', 'other node', 'sheet identity', 'disabled', 'deleted'])(
    'style text replacement: %s', async mode => {
      const t = await boot();
      t.se.open(t.el('c1'));
      await tick();
      const style = t.el('main-sheet');
      const old = findCardRule(t.win);
      const original = old.style.cssText;
      expect(t.se.applyToRule('padding', '20px', { confirmedUtility: true }).ok).toBe(true);
      if (mode === 'other node') style.replaceWith(style.cloneNode(true));
      else if (mode === 'same sheet') {
        old.style.cssText = original;
        t.se.revalidateRuleEdits('poll');
      } else style.textContent += mode === 'other text' ? '/* changed */' : '';
      if (mode === 'CSSOM') findCardRule(t.win).style.padding = '12px';
      if (mode === 'media') style.media = 'print';
      if (mode === 'sheet identity') style.id = 'renamed';
      if (mode === 'disabled') style.sheet.disabled = true;
      if (mode === 'deleted') {
        while (style.sheet.cssRules.length > 2) style.sheet.deleteRule(2);
      }
      await tick(30);
      if (mode === 'deleted') {
        expect(t.el('c1').style.padding).toBe('20px');
        return;
      }
      const rule = findCardRule(t.win);
      if (mode === 'identical') {
        expect(rule).not.toBe(old);
        expect(rule.style.padding).toBe('20px');
        expect(t.el('c1').style.padding).toBe('');
        expect(t.se.undo()).toBe(true);
        expect(rule.style.padding).toBe('4px');
        expect(t.se.redo()).toBe(true);
        expect(rule.style.padding).toBe('20px');
      } else {
        expect(rule.style.padding).toBe(mode === 'CSSOM' ? '12px' : '4px');
        expect(t.el('c1').style.padding).toBe('20px');
        expect(toasts(t)).toContain('The stylesheet was reloaded');
      }
    });

  it('MutationObserver waits for a new <link rel="stylesheet"> load event before revalidating', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();

    expect(t.se.applyToRule('padding', '20px', { confirmedUtility: true }).ok).toBe(true);
    // Append a new <link rel="stylesheet"> with no .sheet yet (not loaded yet).
    const link = t.win.document.createElement('link');
    link.setAttribute('rel', 'stylesheet');
    link.setAttribute('href', '/reloaded.css');
    t.win.document.head.appendChild(link);
    await tick(20);
    // Still valid until the sheet actually replaces/loads.
    expect(t.se.getRuleEdits().filter((r) => !r.attached && !r.converted)).toHaveLength(1);

    // Simulate the old sheet being dropped right as the new <link> finishes loading.
    const oldSheet = t.win.document.styleSheets[0];
    Object.defineProperty(oldSheet, 'disabled', { configurable: true, value: true });
    link.dispatchEvent(new t.win.Event('load'));
    await tick(10);
    expect(t.se.getRuleEdits().filter((r) => !r.attached && !r.converted)).toHaveLength(0);
    expect(t.el('c1').style.getPropertyValue('padding')).toBe('20px');
  });

  it('gone members are named in the reload notice and kept in the attachment with elementGone', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2'), t.el('c3')]);
    await tick();

    expect(t.se.applyToRule('padding', '20px', { confirmedUtility: true }).ok).toBe(true);

    // c2 leaves the DOM before the sheet is replaced.
    t.el('c2').remove();
    t.win.document.getElementById('main-sheet').remove();
    await tick(30);

    const msg = toasts(t);
    expect(msg).toContain('The stylesheet was reloaded');
    expect(msg).toContain('#c2');

    attach(t);
    expect(t.attached.length).toBeGreaterThanOrEqual(1);
    const hasGoneAttachment = t.attached.some((a) => a.data.elementGone === true && (
      (a.data.elements && a.data.elements.some((e) => e.id === 'c2')) ||
      (a.data.element && a.data.element.id === 'c2')
    ));
    expect(hasGoneAttachment).toBe(true);
  });

  it('the 500 ms poll catches direct rule.style.setProperty and replaceSync, and CSSOM-normalised values stay valid', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();

    const cardRule = findCardRule(t.win);
    // Write hex #fff which CSSOM normalises to rgb(255, 255, 255) — must NOT false-fail revalidation.
    expect(t.se.applyToRule('color', '#fff', { confirmedUtility: true }).ok).toBe(true);
    expect(t.se.revalidateRuleEdits('norm-check')).toBe(false);
    expect(t.se.getRuleEdits().filter((r) => !r.attached && !r.converted)).toHaveLength(1);

    // Direct rule.style.setProperty by page script — no DOM mutation, caught by the 500 ms poll.
    cardRule.style.setProperty('color', 'rgb(12, 34, 56)');
    await tick(620);

    expect(t.se.getRuleEdits().filter((r) => !r.attached && !r.converted)).toHaveLength(0);
    expect(t.el('c1').style.getPropertyValue('color')).not.toBe('');
    expect(toasts(t)).toContain('The stylesheet was reloaded');

    // Also verify replaceSync on an adoptedStyleSheet is caught by the 500 ms poll.
    t.se.close();
    const mkDecl = (init) => {
      const map = { ...init };
      return {
        get cssText() { return Object.entries(map).map(([k, v]) => `${k}: ${v};`).join(' '); },
        getPropertyValue: (p) => map[p] || '',
        getPropertyPriority: () => '',
        setProperty: (p, v) => { map[p] = v; },
        removeProperty: (p) => { delete map[p]; },
      };
    };
    const adoptedRule = { selectorText: '.card', style: mkDecl({ 'border-radius': '4px' }) };
    const adoptedSheet = {
      href: null,
      cssRules: [adoptedRule],
      replaceSync(text) {
        this.cssRules = [{ selectorText: '.card', style: mkDecl({ 'border-radius': '4px' }), cssText: text }];
      },
    };
    Object.defineProperty(t.win.document, 'adoptedStyleSheets', { configurable: true, get: () => [adoptedSheet] });
    t.se.open(t.el('c1'));
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    expect(t.se.applyToRule('border-radius', '12px', { confirmedUtility: true }).ok).toBe(true);
    adoptedSheet.replaceSync('.card { border-radius: 4px; }');
    await tick(620);
    expect(t.se.getRuleEdits().filter((r) => !r.attached && !r.converted)).toHaveLength(0);
    expect(t.el('c1').style.getPropertyValue('border-radius')).toBe('12px');
  });

  it('after Attach, revalidation stops and undo on a reloaded rule touches only agnt previews', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();

    const cardRule = findCardRule(t.win);
    expect(t.se.applyToRule('padding', '20px', { confirmedUtility: true }).ok).toBe(true);
    attach(t);
    expect(t.attached).toHaveLength(1);
    expect(t.attached[0].type).toBe('style-rule-edit');

    // Simulate AI edit reloading the stylesheet after Attach.
    const setSpy = vi.spyOn(cardRule.style, 'setProperty');
    const rmSpy = vi.spyOn(cardRule.style, 'removeProperty');
    t.win.document.getElementById('main-sheet').remove();
    const reloaded = t.win.document.createElement('style');
    reloaded.textContent = '.card { padding: 20px; }';
    t.win.document.head.appendChild(reloaded);

    await tick(620);
    // Must NOT convert an attached rule edit.
    expect(t.se.getChanges(t.el('c1'))).toHaveLength(0);
    expect(t.el('c1').style.getPropertyValue('padding')).toBe('');

    // Undo after reload writes NOTHING to the orphaned rule and shows the reload notice.
    undo(t);
    expect(setSpy).not.toHaveBeenCalled();
    expect(rmSpy).not.toHaveBeenCalled();
    expect(toasts(t)).toContain('the stylesheet was reloaded; the attachment still carries this change');
  });

  it('utility confirm appears for rules matching >3x selection or other tags', async () => {
    const t = await boot();
    t.win.eval(shipped('style-editor-ext-source.js'));
    t.se.open(t.el('u1'));
    await tick();
    // 2 selected, 10 matching .p-4 (10 > 2 * 3) -> utility confirm required.
    t.se.setSelection([t.el('u1'), t.el('u2')]);
    await tick();

    const p4Rule = [...t.win.document.styleSheets[0].cssRules].find((r) => r.selectorText === '.p-4');
    const pending = t.se.applyToRule('margin', '16px');
    expect(pending.ok).toBe(false);
    expect(pending.pending).toBe('utility-confirm');

    const dlg = t.panel().querySelector('[data-rule-utility-confirm]');
    expect(dlg).not.toBeNull();
    expect(dlg.textContent).toContain('.p-4 matches 10 elements on this page');
    expect(p4Rule.style.getPropertyValue('margin')).toBe('4px');

    // Cancel leaves rule untouched.
    press(t.win, dlg.querySelector('[data-rule-utility-cancel]'));
    await tick();
    expect(p4Rule.style.getPropertyValue('margin')).toBe('4px');

    // Re-trigger and accept -> rule changes in place.
    t.se.applyToRule('margin', '16px');
    await tick();
    press(t.win, t.panel().querySelector('[data-rule-utility-accept]'));
    await tick();
    expect(p4Rule.style.getPropertyValue('margin')).toBe('16px');

    // The fixture's .p-4 is not in a Tailwind-generated sheet (no --tw-*
    // declaration or banner), so it is not called a utility: it is just a
    // rule without a source map.
    expect(t.se.attachChanges().changes[0].sourceMap).toEqual({
      kind: 'unmapped',
      reason: 'no source map for this stylesheet',
    });

    // Other-tag trigger: mt1 (div) selected, .mixed-tag also matches mt2 (section).
    t.se.setSelection([t.el('mt1')]);
    await tick();
    const tagPending = t.se.applyToRule('margin-top', '24px');
    expect(tagPending.pending).toBe('utility-confirm');
    const tagDlg = t.panel().querySelector('[data-rule-utility-confirm]');
    expect(tagDlg.textContent).toContain('div, section');
  });

  it('Keep and Drop for overlapping per-element changes (including !important override and single-step undo)', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();

    const cardRule = findCardRule(t.win);
    // Make .card padding !important to verify Keep writes !important on the element preview.
    cardRule.style.setProperty('padding', '4px', 'important');

    // Per-element edit on c1 only.
    t.se.setSelection([t.el('c1')]);
    palEdit(t, 'padding', '32');
    await tick();
    expect(t.el('c1').style.getPropertyValue('padding')).toBe('32px');

    // Select c1, c2 and Apply to the rule -> overlap dialog offers Keep and Drop.
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();
    const res = t.se.applyToRule('padding', '20px', { confirmedUtility: true });
    expect(res.pending).toBe('overlap-confirm');

    const ovDlg = t.panel().querySelector('[data-rule-overlap-dialog]');
    expect(ovDlg).not.toBeNull();
    expect(ovDlg.querySelector('[data-rule-overlap-keep]').textContent).toBe('Keep their own values');
    expect(ovDlg.querySelector('[data-rule-overlap-drop]').textContent).toBe('Drop them so the rule shows');

    // Choose Keep: c1 keeps 32px with !important, overridesRuleEdit set, both attached.
    press(t.win, ovDlg.querySelector('[data-rule-overlap-keep]'));
    await tick();
    expect(cardRule.style.getPropertyValue('padding')).toBe('20px');
    expect(t.el('c1').style.getPropertyValue('padding')).toBe('32px');
    expect(t.el('c1').style.getPropertyPriority('padding')).toBe('important');
    const c1Ch = t.se.getChanges(t.el('c1')).find((c) => c.property === 'padding');
    expect(c1Ch.overridesRuleEdit).toBeTruthy();
    expect(c1Ch.overridesRuleSelector).toBe('.card');

    attach(t);
    expect(t.attached.map((a) => a.type)).toEqual(['style-edit', 'style-rule-edit']);
    expect(t.attached[0].data.changes[0].overridesRuleSelector).toBe('.card');

    // Now test Drop in a fresh edit: dropping is part of the same history step.
    t.se.setSelection([t.el('c2')]);
    await tick();
    const colorInput = t.panel().querySelector('[data-property-row="color"] input[type="text"]');
    expect(colorInput).not.toBeNull();
    colorInput.value = 'rgb(10, 20, 30)';
    colorInput.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    colorInput.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await tick(25);
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();
    t.se.applyToRule('color', 'rgb(200, 100, 50)', { confirmedUtility: true });
    await tick();
    press(t.win, t.panel().querySelector('[data-rule-overlap-drop]'));
    await tick();

    expect(cardRule.style.getPropertyValue('color')).toBe('rgb(200, 100, 50)');
    expect(t.el('c2').style.getPropertyValue('color')).toBe('');
    expect(t.se.getChanges(t.el('c2'))).toHaveLength(0);

    // One undo reverts BOTH the rule edit and restores c2's dropped per-element change.
    undo(t);
    expect(cardRule.style.getPropertyValue('color')).toBe('rgb(0, 0, 0)');
    expect(t.el('c2').style.getPropertyValue('color')).toBe('rgb(10, 20, 30)');
    expect(t.se.getChanges(t.el('c2')).find((c) => c.property === 'color')?.current).toBe('rgb(10, 20, 30)');
  });

  it('rule actions appear only on a row the user changed, one element or several', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick();
    expect(t.panel().querySelector('[data-apply-to-rule], [data-add-to-rule]')).toBeNull();
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();
    expect(t.panel().querySelector('[data-apply-to-rule], [data-add-to-rule]')).toBeNull();
    t.se.editProperty('padding', '20px');
    await tick();
    expect(t.panel().querySelector('[data-property-row="padding"] [data-apply-to-rule], [data-property-row="padding"] [data-add-to-rule]')).not.toBeNull();
    expect(t.panel().querySelector('[data-property-row="display"] [data-apply-to-rule], [data-property-row="display"] [data-add-to-rule]')).toBeNull();
  });

  it('keeps readable Apply and Add with an unreadable CDN sheet and verifies each member', async () => {
    const t = await boot();
    const doc = t.win.document;
    const sheets = doc.styleSheets;
    const cdn = { href: 'https://cdn.example/fonts.css', get cssRules() { throw new Error('SecurityError'); } };
    Object.defineProperty(doc, 'styleSheets', { configurable: true, get: () => [...sheets, cdn] });
    t.se.open(t.el('c1'));
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    t.se.editProperty('padding', '20px');
    const slot = t.panel().querySelector('[data-rule-edit-slot="padding"]');
    expect(slot.querySelector('[data-apply-to-rule]')).toBeTruthy();
    expect(slot.querySelector('small').textContent).toBe('1 cross-origin stylesheet could not be read; the edit was checked on the page');
    expect(t.se.applyToRule('padding', '20px', { confirmedUtility: true, overlapMode: 'drop' }).ok).toBe(true);
    expect(t.se.getRuleEdits()[0].unreadable).toBe(1);
    t.se.undo();
    t.se.undo();
    t.se.setSelection([t.el('c1'), t.el('c2'), t.el('c6')]);
    expect(t.se.findSharedRule('padding')).toMatchObject({ mode: 'add', unreadable: 1 });
    const result = t.se.addToRule(findCardRule(t.win), 'padding', '20px', { confirmedUtility: true });
    expect(result.ok).toBe(true);
    expect(result.losingMembers.map(el => el.id)).toEqual(['c6']);
    attach(t);
    expect(t.attached[0].data.unreadable).toBe(1);
    expect(t.attached[0].data.changes[0]).toMatchObject({verifiedCount:2,overriddenCount:1});
    expect(t.attached[0].data.members.map(m => m.id)).toEqual(['c1', 'c2']);
  });

  it('Add to a rule orders by fewest extra matches, filters inactive/@container, and hides both outside matching scopes or in cross-origin sheets', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();

    // letter-spacing is not declared by any active shared rule (the @media min-width: 9999px one is inactive).
    const candRes = t.se.findCandidateRules('letter-spacing');
    // .featured matches 2 (0 extra) < .card matches 6 (4 extra) < div matches many.
    expect(candRes.candidates.length).toBeGreaterThanOrEqual(3);
    expect(candRes.candidates[0].selector).toBe('.featured');
    expect(candRes.candidates[0].extraMatches).toBe(0);
    expect(candRes.candidates[1].selector).toBe('.card');
    expect(candRes.candidates[1].extraMatches).toBe(4);
    expect(candRes.candidates.some((c) => c.media && c.media.includes('9999px'))).toBe(false);

    // UI button appears in base scope on a changed row (display is in
    // computed styles, declared by no shared rule).
    t.se.editProperty('display', 'flex');
    await tick();
    const addBtn = t.panel().querySelector('[data-property-row="display"] [data-add-to-rule]');
    expect(addBtn).not.toBeNull();
    expect(addBtn.textContent).toBe('Add to a rule');
    press(t.win, addBtn);
    await tick();
    const opts = [...t.panel().querySelectorAll('[data-add-to-rule-menu] [data-add-rule-option]')];
    expect(opts[0].getAttribute('data-rule-selector')).toBe('.featured');
    expect(opts[1].getAttribute('data-rule-selector')).toBe('.card');

    // No queued edits in these scopes.
    t.se.setScope(':hover');
    expect(t.panel().querySelector('[data-apply-to-rule]')).toBeNull();
    expect(t.panel().querySelector('[data-add-to-rule]')).toBeNull();

    t.win.innerWidth = 768;
    t.se.setScope('max');
    expect(t.panel().querySelector('[data-apply-to-rule]')).toBeNull();
    expect(t.panel().querySelector('[data-add-to-rule]')).toBeNull();

    // Cross-origin stylesheet hides both buttons.
    t.se.setScope('base');
    const xoSheet = {
      href: 'https://cdn.example.com/styles.css',
      ownerNode: { id: 'xo', isConnected: true, hasAttribute: () => false },
      get cssRules() { throw new Error('SecurityError: cross-origin'); },
    };
    Object.defineProperty(t.win.document, 'styleSheets', { configurable: true, get: () => [xoSheet] });
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();
    expect(t.panel().querySelector('[data-apply-to-rule]')).toBeNull();
    expect(t.panel().querySelector('[data-add-to-rule]')).toBeNull();
  });

  it('a frame session is refused for an element an unattached rule edit matches, and rule buttons disable while a frame session is open', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick();

    expect(t.se.applyToRule('padding', '20px', { confirmedUtility: true }).ok).toBe(true);

    // c4 is NOT selected, but matches .card -> frame session must be refused.
    expect(t.se._frameSync.hasUnattachedRuleEditMatching(t.el('c4'))).toBe(true);
    t.se.setSelection([t.el('c4')]);
    t.win.innerWidth = 768;
    t.se.setScope('max');
    expect(t.se.showAtThisWidth({})).toBe(false);
    expect(toasts(t)).toContain('Attach or undo the rule edit first');

    // After Attach, the rule edit is attached so frame session is allowed again.
    t.se.setScope('base');
    attach(t);
    expect(t.se._frameSync.hasUnattachedRuleEditMatching(t.el('c4'))).toBe(false);

    // While a frame session is open for c1, Apply/Add to rule are disabled for selections including c1.
    const ch = new MessageChannel();
    try {
      t.se.setSelection([t.el('c1')]);
      t.se._frameSync.openSessionWithPort(t.el('c1'), 766, 'max', '@media (max-width: 767px)', '(max-width: 767px)', ch.port1);
      await tick();
      t.se.setScope('base');
      const applyBtn = t.panel().querySelector('[data-property-row="padding"] [data-apply-to-rule]');
      expect(applyBtn).not.toBeNull();
      expect(applyBtn.disabled).toBe(true);
      expect(t.se.applyToRule('padding', '28px', { confirmedUtility: true }).reason).toBe('frame-locked');
      t.se._frameSync.endMainSession({ closeResponsive: false });
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('edits the winning subject state and restores dropped previews on undo', async () => {
    const t = await boot(PAGE.replace('</style>', `
      .card:hover { padding: 5px; }
      .featured:hover { padding: 7px; }
      .card:focus, .card:focus-visible, body:hover .card, .card:hover:active { padding: 9px; }
    </style>`));
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    t.se.setScope(':hover');
    expect(t.se.findCandidateRules('display').candidates.map(c => c.selector)).toEqual(['.featured:hover', '.card:hover']);
    const rule = t.se.findSharedRule('padding').rule;
    expect(rule.selectorText).toBe('.featured:hover');
    t.se.editProperty('padding', '21px');
    const button = t.panel().querySelector('[data-apply-to-rule][data-rule-property="padding"]');
    expect(button.textContent).toBe('Apply to .featured:hover');
    press(t.win, button);
    press(t.win, t.panel().querySelector('[data-rule-overlap-drop]'));
    expect(rule.style.padding).toBe('21px');
    expect(t.se.getChanges()).toHaveLength(0);
    expect(t.el('__devtool_forced_state').textContent).toContain('21px');
    expect(t.se._frameSync.hasUnattachedRuleEditMatching(t.el('c2'))).toBe(true);
    t.se.undo();
    expect(rule.style.padding).toBe('7px');
    expect(t.se.getScopedValue(t.el('c2'), ':hover', 'padding')).toBe('21px');
    t.se.redo();
    expect(rule.style.padding).toBe('21px');
    expect(t.se.addToRule(rule, 'letter-spacing', '3px', { confirmedUtility: true }).ok).toBe(true);
    t.se.setScope('base');
    t.se.attachStyleEdits();
    expect(t.attached[0].data).toMatchObject({ scope: ':hover', matches: 2, selector: '.featured:hover' });
    expect(t.attached[0].data.changes[0].verifiedCount).toBeUndefined();
  });

  it('resolves a nested subject before matching its pseudo-class', async () => {
    const t = await boot(PAGE.replace('</style>', `
      .featured { &:hover { padding: 7px; } &:focus { padding: 8px; } }
      body:hover { & .featured { padding: 10px; } }
    </style>`));
    t.se.open(t.el('c1'));
    await tick();
    t.se.setScope(':hover');
    const candidates = t.se.findCandidateRules('padding').candidates;
    expect(candidates.map(c => c.selector)).toEqual(['&:hover']);
    const source = t.se.authoredSource(t.el('c1'), 'padding', '', ':hover');
    expect(source).toMatchObject({ selector: '&:hover', nestedIn: '.featured', value: '7px', shared: 1 });
    expect(t.se.applyToRule('padding', '16px', { confirmedUtility: true }).ok).toBe(true);
    expect(candidates[0].rule.style.padding).toBe('16px');
    expect(t.se.revalidateRuleEdits('same context')).toBe(false);
  });

  it('resets only the current state and converts when the same rule loses its state', async () => {
    const t = await boot(PAGE.replace('</style>', `
      .card:focus-visible { padding: 9px; }
      .card:active { padding: 10px; }
    </style>`));
    t.se.open(t.el('c1'));
    await tick();
    t.se.setScope(':focus-visible');
    const focus = t.se.applyToRule('padding', '17px', { confirmedUtility: true }).ruleEdit;
    t.se.setScope(':active');
    const active = t.se.applyToRule('padding', '18px', { confirmedUtility: true }).ruleEdit;
    press(t.win, t.panel().querySelector('[data-property-row="padding"] button[title="Reset to original"]'));
    expect(active.rule.style.padding).toBe('10px');
    expect(focus.rule.style.padding).toBe('17px');
    focus.rule.selectorText = '.card:focus';
    expect(t.se.revalidateRuleEdits('selector')).toBe(true);
    expect(focus.rule.style.padding).toBe('9px');
    expect(t.se.getChanges()[0]).toMatchObject({ scope: ':focus-visible', current: '17px' });
    t.se.undo();
    expect(t.se.getChanges()).toHaveLength(0);
  });

  it('uses the exact inactive media condition and converts to that scope on reload', async () => {
    const t = await boot(PAGE.replace('</style>', `
      @media (min-width: 768px) { .card { padding: 6px; } }
      @media (min-width: 7680px) { .card { padding: 8px; } }
      @media screen and (min-width: 768px) { .card { padding: 9px; } }
    </style>`));
    t.win.matchMedia = () => ({ matches: false });
    t.se.open(t.el('c1'));
    await tick();
    t.se.setScope('mq:(min-width:   768px)');
    const scope = '@media (min-width: 768px)';
    expect(t.se.findCandidateRules('padding').candidates.map(c => c.media)).toEqual([scope]);
    t.panel().querySelector('[data-cascade-button="padding"]').click();
    expect(t.panel().querySelector('[data-cascade-rule]').textContent).toContain(scope);
    t.se.editProperty('padding', '22px');
    const btn = t.panel().querySelector('[data-apply-to-rule][data-rule-property="padding"]');
    expect(btn.textContent).toBe('Apply to .card (inside ' + scope + ')');
    expect(btn.title).toContain('visible when the window matches it');
    const result = t.se.applyToRule('padding', '22px', { confirmedUtility: true, overlapMode: 'drop' });
    expect(result.ruleEdit.original).toBe('6px');
    expect(t.panel().querySelector('[data-rule-summary]').textContent).toContain(scope);
    expect(t.se.attachChanges().scope).toBe(scope);
    t.el('main-sheet').textContent = '.card { padding: 6px; }';
    expect(t.se.revalidateRuleEdits('reload')).toBe(true);
    expect(t.se.getChanges()[0]).toMatchObject({ scope, current: '22px' });
    expect(t.el('c1').style.padding).toBe('');
    expect(t.el('__devtool_scoped_edits').textContent).toContain(scope);
    t.se.undo();
    expect(t.se.getChanges()[0].current).toBe('22px');
    t.se.undo();
    expect(t.el('__devtool_scoped_edits').textContent).toBe('');
  });

  it('lists distinct matching containers, disables missing names and previews inside the query', async () => {
    const t = await boot(PAGE.replace('</style>', `
      @container card (min-width: 400px) { .card { padding: 8px; } .featured { color: red; } }
      @container other (min-width: 400px) { .card { padding: 9px; } }
      @container (min-width: 200px) { .card { opacity: .5; } }
      @container card (min-width: 300px) { .absent { padding: 10px; } }
    </style>`));
    const key = 'cq:card|(min-width: 400px)';
    const scope = '@container card (min-width: 400px)';
    t.win.document.body.style.cssText = 'container-name: card; container-type: inline-size';
    t.se.open(t.el('c1'));
    await tick();
    const options = [...scopeChoices(t).querySelectorAll('[data-scope-choice^="cq:"]')];
    expect(options.map(o => o.firstChild.textContent)).toEqual([scope, '@container other (min-width: 400px)', '@container (min-width: 200px)']);
    expect(options[0].disabled).toBe(false);
    expect(options[1].disabled).toBe(true);
    expect(options[1].title).toBe('No container named other around this element');
    t.se.setScope(key);
    t.panel().querySelector('[data-cascade-button="padding"]').click();
    expect(t.panel().querySelector('[data-cascade-rule]').textContent).toContain(scope);
    t.se.editProperty('padding', '18px');
    expect(t.el('__devtool_scoped_edits').textContent).toContain(scope + ' { [');
    expect(t.se.getChanges()[0]).toMatchObject({ scope, source: { container: scope } });
    expect(t.se.findCandidateRules('padding').candidates.map(c => c.container)).toEqual([scope, scope]);
    expect(t.se.applyToRule('padding', '18px', { confirmedUtility: true, overlapMode: 'drop' }).ok).toBe(true);
    t.se.attachStyleEdits();
    expect(t.attached[0].data).toMatchObject({ scope, source: { container: scope } });
  });

  it('indicator style-rule-edit formatter matches internal/agentmsg/testdata/style-edit/rule-edit.txt line for line', async () => {
    const jsonPath = path.join(REPO_ROOT, 'internal/agentmsg/testdata/style-edit/rule-edit.json');
    const txtPath = path.join(REPO_ROOT, 'internal/agentmsg/testdata/style-edit/rule-edit.txt');
    const fixture = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const expected = fs.readFileSync(txtPath, 'utf8').trimEnd();

    const indRt = await loadIndicator();
    rt = indRt;
    const { win, ind, root, sockets } = indRt;
    for (const s of sockets) s.open();

    for (const name of ['new-rule', 'rule-edit-scoped', 'rule-edit-scoped-container', 'rule-edit-scoped-state', 'style-edit-container', 'style-edit-pseudo']) {
      const file = path.join(path.dirname(jsonPath), name);
      const data = JSON.parse(fs.readFileSync(file + '.json', 'utf8'));
      const format = data.type === 'style-edit' ? ind.formatStyleEdit : ind.formatStyleRuleEdit;
      expect(format(data)).toBe(fs.readFileSync(file + '.txt', 'utf8').trimEnd());
    }

    // Direct formatter parity check.
    expect(ind.formatStyleRuleEdit(fixture)).toBe(expected);

    // End-to-end handleSend check.
    ind.togglePanel(true);
    ind.addAttachment('style-rule-edit', fixture);
    ind.setMessage('Apply rule edit');
    press(win, root.querySelector('.__devtool-send'));

    const sent = sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'panel_message');
    expect(sent).toHaveLength(1);
    const last = sent[0];
    const msg = (last.payload && last.payload.payload && last.payload.payload.message)
      || (last.payload && last.payload.message)
      || (last.data && last.data.payload && last.data.payload.message)
      || '';
    expect(msg).toContain(expected);

    // Also verify overridesRuleEdit note line in style-edit formatter.
    const overrideText = ind.formatStyleEdit({
      selector: '#c1',
      element: { tag: 'div', id: 'c1', classes: ['card'], text: 'Card one' },
      changes: [{
        property: 'padding',
        scope: 'inline',
        original: '4px',
        current: '32px',
        overridesRuleEdit: 're-1',
        overridesRuleSelector: '.card',
      }],
    });
    expect(overrideText).toContain('    note: this element also overrides the rule edit for .card below');
  });
});

it('excludes an active breakpoint from base Apply and Add', async () => {
  const t = await boot('<style>@media (min-width: 600px){.card{padding:8px}}</style><div id="c1" class="card">One</div>');
  t.se.open(t.el('c1'));
  expect(t.se.findSharedRule('padding').mode).toBe('none');
  expect(t.se.findCandidateRules('margin').candidates).toHaveLength(0);
  t.se.editProperty('padding','12px');
  expect(t.se.getChanges()[0]).toMatchObject({scope:'inline',current:'12px',source:{none:true}});
});

it('excludes extra active conditions from a media rule action', async () => {
  const t = await boot('<style>@media (min-width: 600px){@media (prefers-color-scheme: dark){.card{padding:8px}}}</style><div id="c1" class="card">One</div>');
  t.se.open(t.el('c1'));
  t.se.setScope('mq:(min-width: 600px)');
  expect(t.se.findSharedRule('padding').mode).toBe('none');
  expect(t.se.findCandidateRules('margin').candidates).toHaveLength(0);
});

it('ignores layers and only matching supports blocks for rule actions', async () => {
  const t = await boot('<style>@layer app{@supports (display: grid){.card{padding:8px}}}</style><div id="c1" class="card">One</div>');
  t.win.CSS = t.win.CSS || {};
  t.win.CSS.supports = () => true;
  t.se.open(t.el('c1'));
  expect(t.se.findSharedRule('padding').mode).toBe('apply');
  t.win.CSS.supports = () => false;
  expect(t.se.findSharedRule('padding').mode).toBe('none');
  t.win.CSS.supports = undefined;
  expect(t.se.findSharedRule('padding').mode).toBe('none');
});

describe('Inspect pseudo-elements and cascade', () => {
  it('reads the pseudo box, isolates its source and selects its winning rule without writing', async () => {
    const t = await boot(PAGE.replace('</style>', `
      #c1::before { content: "tag"; background-color: red }
      .card::before { background-color: blue }
      .card::after { background-color: yellow }
      @media (min-width: 1px) { #c1::before { background-color: black } }
    </style>`));
    const el = t.el('c1'), computed = t.win.getComputedStyle;
    const pseudo = t.win.document.createElement('span').style;
    pseudo.cssText = 'content: "tag"; background-color: rgb(255, 0, 0); width: 39px';
    t.win.getComputedStyle = (node, scope) => scope === '::before' ? pseudo : computed(node);
    t.se.open(el);
    expect(scopeChoices(t).querySelector('[value="::before"]').firstChild.textContent).toBe('::before');
    expect(scopeChoices(t).querySelector('[value="::after"]').firstChild.textContent).toBe('Add ::after');
    scopeChoices(t).querySelector('[value="::before"]').click();
    expect(t.se.getChanges()).toHaveLength(0);
    expect(t.se.extractComputedStyles(el).find(e => e.property === 'width').value).toBe('39px');
    expect(t.se.authoredSource(el, 'color', '', '::before').none).toBe(true);
    expect(t.se.authoredSource(el, 'background-color', '', '::before').selector).toBe('#c1::before');
    t.panel().querySelector('[data-cascade-button="background-color"]').click();
    const lines = [...t.panel().querySelectorAll('[data-cascade-rule]')];
    expect(lines.map(l => l.dataset.cascadeRule)).toEqual(['#c1::before', '.card::before']);
    expect(lines[0].dataset.uiKit).toBe('button');
    expect(lines[0].textContent).toContain('wins');
    expect(lines[1].style.textDecoration).toBe('');
    expect(lines[1].querySelector('span').style.textDecoration).toBe('line-through');
    expect(lines[1].querySelector('span').textContent).toMatch(/^background-color:/);
    lines[0].click();
    expect(t.panel().querySelector('[data-scope-picker]').textContent).toContain('#c1::before');
    expect(t.se.getRuleEdits()).toHaveLength(0);
    t.se.editProperty('background-color', 'green');
    expect(t.se.getRuleEdits()[0].rule.style.backgroundColor).toBe('green');
    expect(el.style.backgroundColor).toBe('');
    expect(t.el('__devtool_forced_state')?.textContent || '').toBe('');
  });

  it('orders important declarations, shows inherited sources and counts blocked sheets once', async () => {
    const t = await boot(PAGE.replace('</style>', `
      .featured, div.featured { padding: 2px !important }
      #c1 { padding: 12px }
      body { color: red }
    </style>`));
    Object.defineProperty(t.win.document, 'adoptedStyleSheets', { value: [1, 2].map(() => ({
      get cssRules() { throw new Error('blocked'); },
    })) });
    t.se.open(t.el('c1'));
    t.panel().querySelector('[data-cascade-button="padding"]').click();
    const lines = [...t.panel().querySelectorAll('[data-cascade-rule]')];
    expect(lines.map(l => l.dataset.cascadeRule)).toEqual(['div.featured', '#c1', '.card']);
    expect(lines[0].textContent).toContain('2px !important');
    expect(lines[0].textContent).toContain('<style>');
    t.panel().querySelector('[data-cascade-button="color"]').click();
    const pop = t.panel().querySelector('[data-cascade-popover]');
    expect(pop.querySelector('[data-ui-kit="header"]')).toBeTruthy();
    expect(pop.textContent).toContain('inherited from html > body');
    expect(pop.textContent).toMatch(/2 stylesheets could not be read$/);
  });

  it('limits state choices to relevant selections and forces each state', async () => {
    const t = await boot(PAGE.replace('</style>', `
      input:checked { opacity: 0.3 }
      input:disabled { opacity: 0.4 }
      #c1:focus-within { opacity: 0.5 }
    </style>`).replace('Card one', '<input id="check" type="checkbox">'));
    t.se.open(t.el('c1'));
    const options = () => [...scopeChoices(t).querySelectorAll('[data-scope-choice]')].map(o => o.value);
    expect(options()).toContain(':focus-within');
    expect(options()).not.toContain(':checked');
    expect(options()).not.toContain(':disabled');
    t.se.setScope(':focus-within');
    expect(t.el('__devtool_forced_state').textContent).toContain('opacity: 0.5');
    t.se.setSelection([t.el('check')]);
    expect(options()).not.toContain(':focus-within');
    for (const [scope, val] of [[':checked', '0.3'], [':disabled', '0.4']]) {
      expect(options()).toContain(scope);
      t.se.setScope(scope);
      expect(t.el('__devtool_forced_state').textContent).toContain('opacity: ' + val);
      expect(t.se.authoredSource(t.el('check'), 'opacity', '', scope).selector).toBe('input' + scope);
    }
    expect(t.el('check').checked || t.el('check').disabled).toBe(false);
  });
});

it('orders layers before specificity and reverses layer order for important rules', async () => {
  const t = await boot(`<style>
    @layer first { #c1 { padding: 5px; margin: 3px !important } }
    @layer second { .card { padding: 7px; margin: 6px !important } }
  </style><div id="c1" class="card">One</div>`);
  t.se.open(t.el('c1'));
  for (const [property, layer] of [['padding', 'second'], ['margin', 'first']]) {
    t.panel().querySelector('[data-cascade-button="' + property + '"]').click();
    const entries = t.panel().querySelectorAll('[data-cascade-rule]');
    expect(entries).toHaveLength(2);
    expect(entries[0].textContent).toContain('@layer ' + layer);
    expect(t.se.authoredSource(t.el('c1'), property, '').selector).toBe(entries[0].dataset.cascadeRule);
  }
});

function typeTarget(t, selector) {
  t.panel().querySelector('[data-scope-picker]').click();
  const input = t.panel().querySelector('[data-target-selector]');
  input.value = selector;
  input.dispatchEvent(new t.win.KeyboardEvent('keydown', {key: 'Enter'}));
}

describe('Scope picker', () => {
  it('proposes common classes and pairs, validates input and flags every losing match', async () => {
    const t = await boot(PAGE);
    t.se.open(t.el('c1'));
    await tick();
    t.se.setSelection([t.el('c1'), t.el('c3')]);
    const button = t.panel().querySelector('[data-scope-picker]');
    expect(button.dataset.editTarget).toBe('elements');
    expect(t.panel().querySelectorAll('[data-scope-picker]')).toHaveLength(1);
    expect(t.panel().querySelector('#__devtool-style-scope')).toBeNull();
    typeTarget(t, '[');
    expect(t.panel().querySelector('[data-target-popover] [role="alert"]').textContent).toContain('Invalid');
    expect(button.dataset.editTarget).toBe('elements');
    const options = [...t.panel().querySelectorAll('[data-target-kind="selector"]')];
    expect(options.map(b => b.firstChild.textContent)).toEqual(expect.arrayContaining(['.card', 'div.card']));
    options.find(b => b.firstChild.textContent === '.card').click();
    expect(button.textContent).toContain('.card · 6 matches');
    expect(t.root.querySelectorAll('[data-selection-outline]')).toHaveLength(6);
    t.se.editProperty('padding', '20px');
    expect(t.root.querySelector('[data-target-overridden="#c6"]').style.borderStyle).toBe('dashed');
    expect(t.panel().querySelector('[data-rule-losing-message]').textContent).toBe('Another rule wins on 1 of 6 matching elements');
    button.click();
    const sheet = t.panel().querySelector('[data-target-popover]');
    expect(sheet.querySelector('[data-ui-kit=toolbar]')).toBeNull();
    expect([...sheet.querySelectorAll('h4')].map(h => h.textContent)).toEqual(expect.arrayContaining(['Base','States','Widths']));
    expect(sheet.querySelector('[data-scope-group=States]').style.gridTemplateColumns).toContain('repeat(2');
    expect(sheet.querySelector('[data-target-selector]').style.fontFamily).toBe('monospace');
    expect(sheet.querySelector('[data-target-kind=elements]').textContent).toContain('Edits only these elements');
    expect(sheet.querySelector('[data-scope-choice=":hover"]').title).toContain('pointer');
    expect(sheet.querySelector('[data-target-kind=rule][aria-current=true]').textContent).toContain('Changes the .card rule for every match');
    expect([...sheet.querySelectorAll('h3')].map(h => h.textContent)).toEqual(
      ['What to edit', 'A selector', 'A rule', 'Overridden on', 'Where to apply edits']);
    expect(sheet.querySelector('[data-popover-scroll]').textContent).toContain('#c6 wins');
    expect(sheet.querySelector('[data-target-kind=rule][aria-current=true]').textContent).toContain('✓ .card');
    t.panel().querySelector('#__devtool-style-attach-btn').click();
    t.panel().querySelector('[data-review-send]').click();
    expect(t.attached[0]).toMatchObject({type:'style-rule-edit',data:{selector:'.card',matches:6,
      changes:[{property:'padding',verifiedCount:5,overriddenCount:1, overriddenBy:[{element:'#c6',selector:'#c6'}]}]}});
  });

  it('creates one preview rule, undoes declarations separately and places it after the winner', async () => {
    const t = await boot(PAGE);
    t.se.open(t.el('c1'));
    await tick();
    typeTarget(t, '.card.featured');
    t.se.editProperty('padding', '20px');
    t.se.editProperty('margin', '7px');
    const rules = t.el('__devtool_scoped_targets').sheet.cssRules;
    expect(rules).toHaveLength(1);
    expect(rules[0].style.padding).toBe('20px');
    t.se.undo();
    expect(rules[0].style.margin).toBe('');
    t.se.undo();
    expect(rules).toHaveLength(0);
    t.se.redo();
    t.panel().querySelector('#__devtool-style-attach-btn').click();
    t.panel().querySelector('[data-review-send]').click();
    expect(t.attached[0]).toMatchObject({type:'style-new-rule',data:{matches:2,
      declarations:[{property:'padding',current:'20px',token:'--space-5'}],placement:expect.stringContaining('after .card ')}});
  });

  it('caps outlines and member descriptions with an honest no-stylesheet fallback', async () => {
    const t = await boot('<!doctype html><body>' + '<article class="item"></article>'.repeat(202));
    t.se.open(t.win.document.querySelector('article'));
    await tick();
    typeTarget(t, '.item');
    expect(t.panel().querySelector('[data-scope-picker]').textContent).toMatch(/202 matches.*200 outlined/);
    expect(t.root.querySelectorAll('[data-selection-outline]')).toHaveLength(200);
    t.se.editProperty('padding', '16px');
    t.panel().querySelector('#__devtool-style-attach-btn').click();
    t.panel().querySelector('[data-review-send]').click();
    expect(t.attached[0].data.members).toHaveLength(20);
    expect(t.attached[0].data.placement).toContain('no readable stylesheet');
  });
});

describe('Target resolution', () => {
  it('uses the same selector only in the chosen scope and normalizes combinators', async () => {
    const t = await boot(PAGE.replace('</style>', 'body > .card {padding:5px}</style>'));
    t.win.matchMedia = () => ({ matches: false });
    t.se.open(t.el('c1'));
    await tick();
    typeTarget(t, 'body>.card');
    t.se.editProperty('padding', '18px');
    expect(t.se.attachChanges()).toMatchObject({type:'style-rule-edit',selector:'body > .card'});
    t.se.undo();
    t.se.setScope('mq:(min-width: 9999px)');
    t.se.editProperty('padding', '25px');
    expect(t.se.attachChanges()).toMatchObject({type:'style-new-rule',scope:'@media (min-width: 9999px)'});
    expect(t.el('__devtool_scoped_targets').sheet.cssRules[0].cssRules[0].style.padding).toBe('25px');
    t.se.undo();
    typeTarget(t, '.card');
    t.se.editProperty('padding', '24px');
    expect(t.se.attachChanges()).toMatchObject({type:'style-rule-edit',scope:'@media (min-width: 9999px)'});
    expect(findCardRule(t.win).style.padding).toBe('4px');
  });

  it('asks before editing a broad cascade rule, preserving selection and inline overrides', async () => {
    const t = await boot(PAGE);
    t.el('c3').style.padding = '13px';
    t.se.open(t.el('c6'));
    await tick();
    t.panel().querySelector('[data-cascade-button="padding"]').click();
    t.panel().querySelector('[data-cascade-rule=".card"]').click();
    expect(t.panel().querySelector('[data-scope-picker]').dataset.editTarget).toBe('rule');
    t.se.editProperty('padding', '25px');
    expect(findCardRule(t.win).style.padding).toBe('4px');
    t.panel().querySelector('[data-rule-utility-accept]').click();
    expect(findCardRule(t.win).style.padding).toBe('25px');
    expect(t.se.attachChanges().changes[0].overriddenBy).toMatchObject([
      {element:'#c3',selector:'inline style'}, {element:'#c6',selector:'#c6'}
    ]);
    t.panel().querySelector('[data-scope-picker]').click();
    expect(t.panel().querySelector('[data-target-kind=rule][aria-current]').textContent).toContain('✓ .card');
    t.panel().querySelector('[data-target-kind="elements"]').click();
    t.se.editProperty('margin', '10px');
    expect(t.el('c6').style.margin).toBe('10px');
    expect(t.el('c1').style.margin).toBe('');
  });

  it('offers a component anchor and bounds the override list while rechecking at Attach', async () => {
    const t = await boot('<!doctype html><style>.blocked {padding:5px!important}</style>' +
      '<section class="product"><div id="lead" class="card"></div>' +
      '<div class="card blocked"></div>'.repeat(22) + '</section>');
    t.el('lead').parentElement.__vueParentComponent = {};
    t.se.open(t.el('lead'));
    await tick();
    t.panel().querySelector('[data-scope-picker]').click();
    const choices = [...t.panel().querySelectorAll('[data-target-kind="selector"]')];
    expect(choices.map(b => b.firstChild.textContent)).toContain('.product');
    choices.find(b => b.firstChild.textContent === '.card').click();
    t.se.editProperty('padding', '20px');
    expect(t.se.attachChanges().declarations[0].overriddenCount).toBe(22);
    t.el('lead').nextElementSibling.classList.remove('blocked');
    attach(t);
    expect(t.attached[0].data.declarations[0].overriddenCount).toBe(21);
    expect(t.attached[0].data.declarations[0].overriddenBy).toHaveLength(20);
    expect(t.attached[0].data.placement).toContain('after .blocked');
  });
});

it('keeps a target row focused and undoes each committed number in one step', async () => {
  const t = await boot(PAGE);
  t.se.open(t.el('c1'));
  await tick();
  typeTarget(t, '.card');
  const input = t.panel().querySelector('[data-property-control="padding"] input[type="number"]');
  input.focus();
  for (const n of ['2', '25', '30']) {
    input.value = n;
    input.dispatchEvent(new t.win.Event('input'));
    await tick(35);
    expect(input.isConnected).toBe(true);
    expect(findCardRule(t.win).style.padding).toBe(n + 'px');
    if (n === '25') input.dispatchEvent(new t.win.Event('change'));
  }
  t.se.undo();
  expect(findCardRule(t.win).style.padding).toBe('25px');
  t.se.undo();
  expect(findCardRule(t.win).style.padding).toBe('4px');
});

it('closing the editor tells the palette the scope is back to base', async () => {
  const t = await boot();
  const labels = [];
  t.win.document.addEventListener('devtool:design-state', e => { if (e.detail.kind === 'scope') labels.push(e.detail.label); });
  t.se.open(t.el('c1'));
  await tick();
  t.se.setScope('mq:(min-width: 1024px)');
  expect(labels.at(-1)).toBe('@media (min-width: 1024px)');
  t.se.close();
  expect(labels.at(-1)).toBe('');
});

it('numbers inline blocks and repeated selectors inside a block', async () => {
  const t = await boot('<style>.card:hover{padding:1px}</style><style>.card:hover{padding:2px}.card:hover{padding:3px}</style><style>body{margin:0}</style><div id="a" class="card"></div>');
  expect(t.se.authoredSource(t.el('a'),'padding','',':hover').sheet).toBe('the 2nd <style> block in the page (of 3) (occurrence 2 of .card:hover in that block)');
});

it.each(['@layer utilities{.card{padding:4px}}','/*! tailwindcss */.card{padding:4px}'])('avoids generated placement for %s', async css => {
  const t = await boot('<style>'+css+'</style><div id="a" class="card featured"></div>');
  t.se.open(t.el('a'));
  await tick();
  typeTarget(t,'.card.featured');
  t.se.editProperty('padding','20px');
  expect(t.se.attachChanges().placement).toContain("project's own CSS file");
});

it('keeps separate winners for each new declaration', async () => {
  const t = await boot('<style>#a{padding:4px!important}#b{margin:5px!important}</style><div id="a" class="card"></div><div id="b" class="card"></div>');
  t.se.open(t.el('a'));
  await tick();
  typeTarget(t,'.card');
  t.se.editProperty('padding','20px');
  t.se.editProperty('margin','10px');
  expect(t.se.attachChanges().declarations.map(d=>d.overriddenBy.map(o=>o.element))).toEqual([['#a'],['#b']]);
});

it('identifies repeated selectors in a linked sheet and avoids unverified placement', async () => {
  const t = await boot('<style>.card{padding:1px}.card{padding:2px}</style><div id="a" class="card featured"></div>');
  Object.defineProperty(t.win.document.styleSheets[0],'href',{value:new t.win.URL('/styles.css', t.win.location.href).href});
  expect(t.se.authoredSource(t.el('a'),'padding','','').sheet).toBe('/styles.css (occurrence 2 of .card in that sheet)');
  t.se.open(t.el('a'));
  await tick();
  typeTarget(t,'.card.featured');
  t.se.editProperty('padding','20px');
  expect(t.se.attachChanges().placement).toContain('could not be verified');
});

describe('combined scopes', () => {
  it('keeps media on the source of a combined state and pseudo-element edit', async () => {
    const t = await boot(PAGE.replace('</style>', '@media (min-width: 1024px) { .card:hover:focus-visible::before { padding:4px } }</style>'));
    t.se.open(t.el('c1'));
    t.el('c1').tabIndex = 0;
    t.se.setScope('mq:(min-width: 1024px) · :hover:focus-visible::before');
    expect(t.se.editScopeLabel()).toBe('@media (min-width: 1024px) · :hover:focus-visible::before');
    t.se.editProperty('padding','20px');
    expect(t.se.getChanges()[0].source).toMatchObject({selector:'.card:hover:focus-visible::before',media:'@media (min-width: 1024px)'});
  });
  it('selects only the exact media and subject, previews and edits its rule in place', async () => {
    const t = await boot(PAGE.replace('</style>', `
      .card:hover { padding: 6px; }
      @media (min-width: 1024px) {
        .card:hover { padding: 8px; }
        .card { padding: 12px; }
        body:hover .card { padding: 13px; }
        .card:hover, .card { padding: 16px; }
        @supports (display: flex) { .card:hover { padding: 18px; } }
        @media (max-width: 1500px) { .card:hover { padding: 17px; } }
      }
      @media (min-width: 1200px) { .card:hover { padding: 19px; } }
    </style>`));
    t.win.CSS.supports = () => true;
    t.win.eval(shipped('style-editor-ext-widths.js'));
    t.se.open(t.el('c1'));
    await tick();
    await t.se._loadExtension('widths');
    function choose(value) {
      scopeChoices(t).querySelector('[value="' + value + '"]').click();
    }
    choose(':hover');
    t.se.editProperty('color', 'red');
    choose('mq:(min-width: 1024px)');
    const label = '@media (min-width: 1024px) · :hover';
    expect(t.panel().querySelector('[data-scope-picker]').textContent).toContain(label);
    expect(t.se.editScopeLabel()).toBe(label);
    expect(t.el('c1').getAttribute('data-agnt-force-state')).toBe('conditional-hover');
    expect(t.el('__devtool_forced_state').textContent).toMatch(/^@media \(min-width: 1024px\) \{ .*padding: 18px/);
    expect(t.se.findCandidateRules('display').candidates.filter(c => !c.disabledReason).map(c => c.selector)).toEqual(['.card:hover', '.card:hover']);
    const rule = t.se.findSharedRule('padding').rule;
    t.se.editProperty('padding', '22px');
    expect(t.se.getChanges().find(c => c.scope === label)).toMatchObject({
      original: '18px', widths: '1024px and up', source: { selector: '.card:hover', media: '@media (min-width: 1024px)' }
    });
    expect(t.se.applyToRule('padding', '22px', { confirmedUtility: true, overlapMode: 'drop' }).ok).toBe(true);
    expect(rule.style.padding).toBe('22px');
    expect(t.el('__devtool_forced_state').textContent).toContain('22px');
    t.se.undo();
    expect(rule.style.padding).toBe('18px');
    expect(t.el('__devtool_forced_state').textContent).toContain('18px');
    t.se.redo();
    expect(rule.style.padding).toBe('22px');
    choose('clear-state');
    expect(t.se.editScopeLabel()).toBe('@media (min-width: 1024px)');
    choose(':hover');
    choose('clear-condition');
    expect(t.se.editScopeLabel()).toBe(':hover');
  });

  it('discovers a query containing only a pseudo-element and targets its rule', async () => {
    const t = await boot(PAGE.replace('</style>', `
      @container card (min-width: 400px) { .card::before { content: "x"; margin-left: 3px; } }
    </style>`));
    t.win.document.body.style.cssText = 'container-name: card; container-type: inline-size';
    t.se.open(t.el('c1'));
    await tick();
    const key = 'cq:card|(min-width: 400px)';
    expect(scopeChoices(t).querySelector('[data-scope-choice="' + key + '"]')).toBeTruthy();
    t.se.setScope(key);
    scopeChoices(t).querySelector('[value="::before"]').click();
    expect(t.se.getChanges()).toHaveLength(0);
    expect(t.se.editScopeLabel()).toBe('@container card (min-width: 400px) · ::before');
    const rule = t.se.findSharedRule('margin-left').rule;
    t.se.editProperty('margin-left', '7px');
    expect(t.el('__devtool_scoped_edits').textContent).toMatch(/@container card \(min-width: 400px\) \{ [^{}]+::before \{ margin-left: 7px/);
    expect(t.se.applyToRule('margin-left', '7px', { confirmedUtility: true, overlapMode: 'drop' }).ok).toBe(true);
    expect(rule.style.marginLeft).toBe('7px');
  });

  it('refuses a missing ancestor or invalid subject without changing the selected scope', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick();
    const wrapper = t.win.document.createElement('div');
    wrapper.style.cssText = 'container-name: card; container-type: inline-size';
    t.el('c1').before(wrapper);
    wrapper.appendChild(t.el('c1'));
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    t.se.setScope(':hover');
    t.se.setScope('cq:card|(min-width: 400px)');
    expect(toasts(t)).toContain('No container named card');
    expect(t.se.editScopeLabel()).toBe(':hover');
    t.se.setScope('mq:(min-width: 1024px) · :hover');
    const image = t.win.document.createElement('img');
    t.win.document.body.appendChild(image);
    t.se.setSelection([t.el('c1'), image]);
    for (const invalid of [':checked', ':focus-visible', '::before']) {
      t.se.setScope('mq:(min-width: 1024px) · ' + invalid);
      expect(toasts(t)).toContain('Cannot preview ' + invalid);
      expect(t.se.editScopeLabel()).toBe('@media (min-width: 1024px) · :hover');
    }
  });
});

it('setScope replaces hover with a standalone container after a rule edit', async () => {
  const t = await boot(PAGE.replace('</style>', `
    .card:hover { letter-spacing: 2px; }
    @container card (min-width: 400px) { .card { margin-top: 3px; } }
  </style>`));
  t.win.document.body.style.cssText = 'container-name: card; container-type: inline-size';
  const margin = id => t.win.getComputedStyle(t.el(id)).getPropertyValue('margin-top');
  t.se.open(t.el('c1'));
  await tick();
  t.se.setScope(':hover');
  const hover = t.se.applyToRule('letter-spacing', '6px', { confirmedUtility: true });
  expect(hover.ok).toBe(true);

  t.se.setScope('cq:card|(min-width: 400px)');
  const initial = margin('c1');
  const candidates = t.se.findCandidateRules('margin-top').candidates;
  const query = t.se.applyToRule('margin-top', '17px', { confirmedUtility: true });
  expect(query.ok, query.reason + ' in ' + t.se.editScopeLabel()).toBe(true);
  expect(query.ruleEdit.scope).toBe('@container card (min-width: 400px)');
  expect(candidates.map(c => c.selector)).toEqual(['.card']);
  expect(t.el('c1').hasAttribute('data-agnt-force-state')).toBe(false);
  expect(hover.ruleEdit.rule.style.letterSpacing).toBe('6px');
  expect(initial).toBe('3px');
  expect([margin('c1'), margin('c2')]).toEqual(['17px', '17px']);
});

it.each([['card p-4 rounded-lg bg-white featured','.card.featured'],['card utility featured','.card.featured'],['p-4 rounded-lg','.p-4.rounded-lg']])(
  'suggests component selectors for %s and keeps a utility-only fallback', async (classes,expected) => {
    const t = await boot('<!doctype html><style>*,::before,::after{--tw-x:0}.utility{padding:1rem}</style>' +
      '<div id="c1" class="'+classes+'"></div>');
    t.se.open(t.el('c1'));
    t.panel().querySelector('[data-scope-picker]').click();
    const options = [...t.panel().querySelectorAll('[data-target-kind=selector]')].map(b=>b.firstChild.textContent);
    expect(options).toContain(expected);
    if (classes.includes('card')) expect(options.join(' ')).not.toMatch(/p-4|rounded-lg|bg-white|utility/);
  });

it('badges generated reset and utility rules without blocking authored rules', async () => {
  const t = await boot('<!doctype html><style>*,::before,::after{--tw-ring-offset-width:0px}.p-4{padding:1rem}</style><style>#c1{padding:24px}</style><div id="c1" class="p-4"></div>');
  t.se.open(t.el('c1'));
  t.panel().querySelector('[data-scope-picker]').click();
  const dialog = t.panel().querySelector('[data-target-popover]');
  expect(dialog.querySelector('[data-popover-scroll]').scrollTop).toBe(0);
  expect([...dialog.querySelectorAll('[data-target-kind=rule]:disabled')].map(b => b.textContent).join(' ')).toMatch(/reset.*utility|utility.*reset/);
  expect(dialog.querySelector('[data-target-kind=rule]:enabled').textContent).toContain('#c1');
  expect([...dialog.querySelectorAll('[data-target-kind=selector]')].map(n => n.firstChild.textContent)).not.toContain('.p-4');
  const selector = dialog.querySelector('[data-target-selector]');
  selector.value = '.p-4';
  selector.dispatchEvent(new t.win.KeyboardEvent('keydown', {key:'Enter'}));
  expect(dialog.querySelector('[role=alert]').textContent).toContain('Tailwind utility');
  dialog.querySelector('[data-popover-close]').click();
  t.panel().querySelector('[data-cascade-button=padding]').click();
  expect(t.panel().querySelector('[data-cascade-rule=".p-4"]').textContent).toContain('utility');
  expect(t.panel().querySelector('[data-cascade-popover]').textContent).toContain('Click an editable rule');
});

it('keeps a standalone universal rule editable and explains a shared universal list', async () => {
  const t = await boot('<!doctype html><style>*{margin:0}*,::before,::after{box-sizing:border-box}.p-4{--tw-x:1}</style><div id="c1" class="p-4"></div>');
  t.se.open(t.el('c1'));
  t.panel().querySelector('[data-scope-picker]').click();
  const buttons = [...t.panel().querySelectorAll('[data-target-kind=rule]')];
  expect(buttons.find(b => b.textContent.includes('before')).title).toContain('selector list');
  expect(buttons.find(b => b.firstChild.textContent === '*').disabled).toBe(false);
});

function scopeChoices(t) {
  t.panel().querySelector('[data-scope-picker]').click();
  return t.panel().querySelector('[data-target-popover]');
}

it('accepts active supports inside combined conditions only', async () => {
  const t = await boot('<style>@media (min-width: 1px){@supports (display:grid){.card:hover{padding:8px}}}</style><div id="c1" class="card"></div>');
  t.win.CSS.supports = () => true;
  t.se.open(t.el('c1'));
  t.se.setScope('@media (min-width: 1px) · :hover');
  expect(t.se.findSharedRule('padding').mode).toBe('apply');
  t.win.CSS.supports = () => false;
  expect(t.se.findSharedRule('padding').mode).toBe('none');
});

it.each(['inline', ':hover', '::before', '@media (min-width: 1px)', '@media (min-width: 1px) · :hover'])(
  'refuses a shared selector list in %s', async scope => {
    const pseudo = scope.split(' · ').at(-1);
    let css = '.card' + (pseudo.startsWith(':') ? pseudo : '') + ', .featured {padding:8px}';
    if (scope.startsWith('@')) css = '@media (min-width: 1px){' + css + '}';
    const t = await boot('<style>' + css + '</style><div id="c1" class="card"></div>');
    t.se.open(t.el('c1'));
    t.se.setScope(scope);
    expect(t.se.editScopeLabel()).toBe(scope);
    expect(t.se.applyToRule('padding','12px',{confirmedUtility:true})).toMatchObject({ok:false,reason:expect.stringContaining('selector list')});
    expect(t.se.findCandidateRules('padding').candidates[0].disabledReason).toContain('selector list');
  });

it('hides style actions outside element targets and still guards shortcuts', async () => {
  const t = await boot(PAGE);
  t.se.open(t.el('c1'));
  function check(reason) {
    const buttons = t.panel().querySelectorAll('[data-style-clipboard]');
    expect(buttons).toHaveLength(2);
    expect(t.panel().querySelector('[data-style-actions]').style.display).toBe(reason ? 'none' : 'flex');
    expect(t.panel().querySelector('[data-palette-float]').style.display).toBe(reason ? 'none' : '');
    for (const button of buttons) expect(button.title).toContain('Ctrl');
  }
  t.se.setScope('::before');
  check('pseudo-element');
  const notices = [];
  t.win.__devtool_toast = {show: o => notices.push(o.message)};
  t.win.dispatchEvent(new t.win.KeyboardEvent('keydown',{code:'KeyV',ctrlKey:true,altKey:true}));
  expect(notices[0]).toContain('pseudo-element');
  t.se.setScope('inline');
  check();
  let calls = 0;
  t.win.__devtool_style_editor_ext_register('clipboard', () => ({paste: () => { calls++; }}));
  t.panel().querySelector('[data-style-clipboard=Paste]').click();
  typeTarget(t,'.card.featured');
  await tick();
  expect(calls).toBe(0);
  check('Selected elements');
  scopeChoices(t).querySelector('[data-target-kind=rule]').click();
  check('Selected elements');
  scopeChoices(t).querySelector('[data-target-kind=elements]').click();
  check();
});

it('distinguishes a nested selector list from a comma inside :is()', async () => {
  const t = await boot('<style>.card, .featured { &:hover {padding:8px} } :is(.card,.featured):hover {margin:1px}</style><div id="c1" class="card"></div>');
  t.se.open(t.el('c1'));
  t.se.setScope(':hover');
  expect(t.se.findSharedRule('padding').disabledReason).toContain('selector list');
  expect(t.se.findSharedRule('margin').disabledReason).toBe('');
});
