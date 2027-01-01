// Reading the page: every component, style and link in it.
window.__devtool_part('design-lib/reading', [
  'design-lib/shared', 'design-lib/limits', 'design-lib/css-values', 'design-lib/page-fonts',
  'design-lib/element-facts', 'design-lib/component-kind', 'design-lib/variables', 'design-lib/spacing',
  'design-lib/copies', 'design-lib/selectors', 'design-lib/rule-states', 'design-lib/settling'
], function(
  shared, limits, cssValues, pageFonts, elementFacts, componentKind, variables, spacing, copies,
  selectors, ruleStates, settling
) {
  'use strict';

  function pageDom() { return window.__devtool_page; }

  function extract(opts) {
    opts = opts || {};
    var pd = pageDom();
    var doc = pd.doc();
    var win = pd.win();
    var vw = win.innerWidth || 1280, vh = win.innerHeight || 800;
    var sx = win.scrollX || 0, sy = win.scrollY || 0;
    var maxNodes = opts.maxNodes || limits.MAX_NODES;
    var nameEl = opts.walk ? selectors.structuralSelector : selectors.selectorOf;

    var colors = { text: {}, background: {}, border: {}, icon: {}, all: {} };
    var tokens = { font_family: {}, text_style: {}, font_size: {}, font_weight: {}, spacing: {}, radius: {}, shadow: {}, gradient: {} };
    var comps = {};
    var compOrder = [];
    var boxes = {};
    var fonts = {}, fontReaders = [];
    // A frame's own document says which fonts it has.
    function readFont(el, cs) {
      var d = el.ownerDocument || doc;
      for (var i = 0; i < fontReaders.length; i++) if (fontReaders[i].doc === d) return fontReaders[i].read(cs);
      fontReaders.push({ doc: d, read: pageFonts.fontReader(d) });
      return fontReaders[fontReaders.length - 1].read(cs);
    }
    shared.styledIds = opts.walk ? selectors.idsInCSS(pd.cssRules(), Object.create(null)) : {};
    shared.ownNames = spacing.spacingClasses(pageDom().cssRules(), Object.create(null));
    var styled = 0, truncated = [], variantsSeen = 0;
    var seenEls = typeof Set === 'function' ? new Set() : null;
    var knownFPs = {};

    function recordTokens(el, cs) {
      var tag = el.localName;
      var isField = tag === 'input' || tag === 'select' || tag === 'textarea';
      var text = elementFacts.hasDirectText(el);
      if (text || isField) {
        var tc = cssValues.colorHex(cs.color);
        elementFacts.bump(colors.text, tc, el, 'color');
        elementFacts.bump(colors.all, tc, el);
        var fam = cssValues.family(cs.fontFamily);
        var size = cssValues.pxNum(cs.fontSize);
        elementFacts.bump(tokens.font_family, fam, el);
        var font = readFont(el, cs);
        if (font.asked) {
          var fk = JSON.stringify(font);
          if (!fonts[fk]) fonts[fk] = { font: font, n: 0, el: el };
          fonts[fk].n++;
        }
        if (size !== null) elementFacts.bump(tokens.font_size, cssValues.pxToken(size), el);
        elementFacts.bump(tokens.font_weight, cssValues.weight(cs.fontWeight), el);
        var lh = cssValues.pxNum(cs.lineHeight);
        elementFacts.bump(tokens.text_style, fam + ' ' + (size !== null ? cssValues.pxToken(size) : '?') + '/' + (lh !== null ? cssValues.pxToken(lh) : 'normal') + ' ' + cssValues.weight(cs.fontWeight), el, /^h[1-6]$/.test(tag) ? tag : '');
        if (isField && el.getAttribute('placeholder')) {
          try {
            var pcs = pd.computed(el, '::placeholder');
            var pc = cssValues.colorHex(pcs && pcs.color);
            if (pc && pc !== tc) {
              elementFacts.bump(colors.text, pc, el, 'placeholder-color');
              elementFacts.bump(colors.all, pc, el);
            }
          } catch (e) { /* unsupported pseudo */ }
        }
      }
      if (tag === 'svg') {
        // The browser's own default, a black fill, is not a colour anyone chose.
        var ic = cssValues.colorHex(cs.stroke) || (cs.fill === 'rgb(0, 0, 0)' ? '' : cssValues.colorHex(cs.fill));
        elementFacts.bump(colors.icon, ic, el, cssValues.colorHex(cs.stroke) ? 'stroke' : 'fill');
        elementFacts.bump(colors.all, ic, el);
      }
      var bgc = cssValues.colorHex(cs.backgroundColor);
      elementFacts.bump(colors.background, bgc, el, 'background-color');
      elementFacts.bump(colors.all, bgc, el);
      var grad = cssValues.gradientOf(cs);
      if (grad) elementFacts.bump(tokens.gradient, grad, el, 'background-image');
      for (var bi = 0; bi < 4; bi++) {
        if (cssValues.drawn(cs, bi)) {
          var bc = cssValues.colorHex(cs['border' + cssValues.SIDES[bi] + 'Color']);
          elementFacts.bump(colors.border, bc, el, 'border-' + cssValues.SIDES[bi].toLowerCase() + '-color');
          elementFacts.bump(colors.all, bc, el);
        }
      }
      // Horizontal margins are left out: "margin: 0 auto" computes to
      // whatever centres the box, which is layout, not a spacing token.
      ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginTop', 'marginBottom', 'rowGap', 'columnGap'].forEach(function(p) {
        var n = cssValues.pxNum(cs[p]);
        if (n !== null && n > 0) elementFacts.bump(tokens.spacing, cssValues.pxToken(n), el, p.replace(/[A-Z]/g, function(m) { return '-' + m.toLowerCase(); }));
      });
      cssValues.corners(cs).forEach(function(r) {
        var rn = cssValues.pxNum(r);
        if (rn !== null ? rn > 0 : (r && r !== '0px' && /%$/.test(r))) elementFacts.bump(tokens.radius, r, el, 'border-radius');
      });
      if (cs.boxShadow && cs.boxShadow !== 'none') elementFacts.bump(tokens.shadow, cs.boxShadow.slice(0, 300), el, 'box-shadow');
    }

    function recordComponent(el, cs, rect, openState) {
      var kind = componentKind.kindOf(el, cs, rect, vw, vh, opts);
      if (!kind) return;
      var fam2 = elementFacts.fnv(kind + '|' + componentKind.structure(el, kind, cs));
      var st = componentKind.styleOf(cs);
      var height = opts.ignoreLayout ? 0 : Math.round(rect.height / 2) * 2;
      var vkey = fam2 + '|' + st.bg + '|' + st.bg_image + '|' + st.color + '|' + st.border + '|' + st.radius + '|' + st.padding + '|' + st.font + '|' + st.shadow + '|' + (kind === 'button' || kind === 'input' || kind === 'badge' ? height : '');
      var fp = elementFacts.fnv(vkey);
      if (openState && knownFPs[fp]) return;
      var c = comps[fp];
      if (!c) {
        variantsSeen++;
        c = comps[fp] = { fp: fp, family: fam2, kind: kind, name: componentKind.nameOf(el, kind, opts.walk), style: st, n: 0, el: el, owners: {},
          state: openState ? 'open' : '',
          rect: opts.ignoreLayout ? null : { x: Math.round(rect.left + sx), y: Math.round(rect.top + sy), w: Math.round(rect.width), h: Math.round(rect.height) } };
        compOrder.push(fp);
      }
      c.n++;
      var owner = selectors.ownerOf(el);
      if (owner && (c.owners[owner.name] || Object.keys(c.owners).length < limits.MAX_OWNERS)) {
        c.owners[owner.name] = c.owners[owner.name] || { name: owner.name, src: owner.src, n: 0 };
        c.owners[owner.name].n++;
      }
      if (!openState) knownFPs[fp] = true;
    }

    // visit reads one element. openState: a second pass, after menus were
    // opened, that adds only what the first one did not see.
    // It answers false once the page's element budget is spent.
    function visit(el, openState) {
      if (el === doc.documentElement || el.localName === 'head' || el.localName === 'script' || el.localName === 'style' || el.localName === 'noscript' || el.localName === 'template') return;
      if (styled >= maxNodes) { truncated.push('nodes'); return false; }
      var cs;
      try { cs = pd.computed(el); } catch (e) { return; }
      if (!elementFacts.visible(el, cs, opts)) return;
      if (!openState || !seenEls || !seenEls.has(el)) {
        styled++;
        if (seenEls) seenEls.add(el);
        recordTokens(el, cs);
        spacing.recordBox(boxes, el, cs);
      }
      var rect = opts.ignoreLayout ? { x: 0, y: 0, width: 0, height: 0 } : el.getBoundingClientRect();
      recordComponent(el, cs, rect, openState);
    }

    function finalize() {
      // Most-used variants first; a page keeps MAX_COMPONENTS.
      compOrder.sort(function(a, b) { return comps[b].n - comps[a].n; });
      if (compOrder.length > limits.MAX_COMPONENTS) { truncated.push('components'); compOrder.length = limits.MAX_COMPONENTS; }
      var rulesForStates = opts.walk ? ruleStates.stateRules(pd) : [];
      var components = compOrder.map(function(fp) {
        var c = comps[fp];
        var modifiers = Array.from(c.el.classList).filter(function (token) {
          return /^[a-z][\w-]*--[a-z][\w-]*$/i.test(token) && token.length <= 40 && !componentKind.UTILITY.test(token);
        }).sort().slice(0, 4);
        var out = { fp: c.fp, family: c.family, kind: c.kind, name: c.name, style: c.style, n: c.n, sel: nameEl(c.el, truncated), rect: c.rect };
        if (modifiers.length) out.modifiers = modifiers;
        if (c.state) out.state = c.state;
        var owners = Object.keys(c.owners).map(function(k) { return c.owners[k]; });
        if (owners.length) out.owners = owners.sort(function(a, b) { return b.n - a.n; });
        if (opts.walk && (c.kind === 'button' || c.kind === 'link' || c.kind === 'input')) {
          var states = ruleStates.declaredStates(c.el, c.style, rulesForStates);
          if (states) out.states = states;
        }
        return out;
      });

      var boxList = Object.keys(boxes).map(function(k) { return boxes[k]; });
      var boxesTotal = boxList.length;
      boxList.sort(function(a, b) { return b.n - a.n; });
      if (boxesTotal > limits.MAX_BOXES) { truncated.push('boxes'); boxList.length = limits.MAX_BOXES; }
      var boxesOut = boxList.map(function(b) {
        var out = { k: b.k, v: b.v, fs: b.fs, n: b.n, sel: nameEl(b.el, truncated) };
        if (b.m.length) out.m = b.m.slice(0, 4);
        return out;
      });

      var fontKeys = Object.keys(fonts).sort(function(a, b) { return fonts[b].n - fonts[a].n; });
      if (fontKeys.length > limits.MAX_FONTS) { truncated.push('fonts'); fontKeys.length = limits.MAX_FONTS; }
      var fontsOut = fontKeys.map(function(k) {
        var f = fonts[k].font;
        return { asked: f.asked, drawn: f.drawn, how: f.how, missing: f.missing, n: fonts[k].n, sel: nameEl(fonts[k].el, truncated) };
      });

      var outTokens = {};
      var finish = function(map) {
        var out = {};
        Object.keys(map).forEach(function(k) {
          out[k] = { n: map[k].n, ex: map[k].ex.map(function(el) { return nameEl(el, truncated); }).filter(Boolean), props: Object.keys(map[k].props || {}) };
        });
        return out;
      };
      outTokens.color_text = finish(colors.text);
      outTokens.color_background = finish(colors.background);
      outTokens.color_border = finish(colors.border);
      outTokens.color_icon = finish(colors.icon);
      // color_all counts each element once per colour, whatever its roles: the
      // colour's use count (an element with text and border in one colour is
      // one use).
      outTokens.color_all = finish(colors.all);
      Object.keys(tokens).forEach(function(k) { outTokens[k] = finish(tokens[k]); });

      var links = [];
      var linksTotal = 0;
      var seen = {};
      var anchors = opts.walk ? [] : pd.queryAll('a[href]'); // a walk goes where the person goes
      var origin = '';
      try { origin = win.location.origin; } catch (e) { origin = ''; }
      var linksUnsafe = 0;
      for (var i = 0; i < anchors.length; i++) {
        var u;
        var a = anchors[i];
        // A link that says it is not a plain page load (Rails/Laravel
        // data-method, a download) is never followed.
        var dm = (a.getAttribute('data-method') || a.getAttribute('data-turbo-method') || '').toLowerCase();
        if ((dm && dm !== 'get') || a.hasAttribute('download') ||
            a.hasAttribute('hx-post') || a.hasAttribute('hx-put') || a.hasAttribute('hx-patch') || a.hasAttribute('hx-delete') ||
            a.hasAttribute('data-confirm') || a.hasAttribute('data-turbo-confirm')) { linksUnsafe++; continue; }
        try { u = new URL(a.getAttribute('href'), win.location.href); } catch (e) { continue; }
        if (u.origin !== origin || (u.protocol !== 'http:' && u.protocol !== 'https:')) continue;
        u.searchParams.delete('__devtool_frame');
        var p = u.pathname + u.search;
        if (seen[p]) continue;
        seen[p] = true;
        linksTotal++;
        if (links.length >= limits.MAX_LINKS) { truncated.push('links'); continue; }
        if (p.length > 512) { truncated.push('links'); p = p.slice(0, 512); }
        links.push(p);
      }

      // Each custom property is resolved where the page resolves it (on the
      // root) through a probe element, so "1rem", "hsl(...)" and "oklch(...)"
      // come back as the px and #hex the tokens are keyed by.
      var vars = {}, varsTotal = 0;
      var varUses = variables.collectVarUses(pd);
      try {
        var declared = pd.customProperties();
        var names = Object.keys(declared).sort();
        varsTotal = names.length;
        if (names.length > limits.MAX_VARS) truncated.push('vars');
        if (opts.walk) { // a walk changes nothing in the page, so it uses no probe
          var root = pd.computed(pd.html());
          names.slice(0, limits.MAX_VARS).forEach(function(name) {
            var entry = variables.plainVar(('' + (root.getPropertyValue(name) || '')).trim(), cssValues.pxNum(root.fontSize) || 16);
            if (!entry) return;
            if (varUses[name]) entry.uses = Object.keys(varUses[name]).sort();
            vars[name.slice(0, 64)] = entry;
          });
          names = [];
        }
        var probe = opts.walk ? null : doc.createElement('span');
        if (probe) {
          probe.setAttribute('data-agnt-ui', '');
          probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;width:0;height:0';
          (doc.body || doc.documentElement).appendChild(probe);
        }
        names.slice(0, limits.MAX_VARS).forEach(function(name) {
          var raw = ('' + (pd.computed(pd.html()).getPropertyValue(name) || declared[name] || '')).trim();
          var entry = { raw: raw.slice(0, 200) };
          // A var() that is invalid for a property makes it inherit, so only
          // a value that is a colour (or a length) is resolved as one.
          // A reference to another property (var(--x)) is resolved through
          // that property; probing it here would read an inherited colour.
          if (!/var\(/.test(raw) && variables.supports('color', raw)) {
            probe.style.color = 'var(' + name + ')';
            var cc = pd.computed(probe).color;
            // An engine that does not resolve var() in computed values (jsdom)
            // answers the raw value instead.
            var col = cssValues.colorHex(/var\(/.test(cc) ? raw : cc);
            if (col) entry.color = col;
            probe.style.color = '';
          }
          if (!/var\(/.test(raw) && variables.supports('width', raw)) {
            probe.style.width = 'var(' + name + ')';
            var cw = pd.computed(probe).width;
            var w = cssValues.pxNum(/var\(/.test(cw) ? raw : cw);
            if (w !== null) entry.length = cssValues.pxToken(w);
            probe.style.width = '0';
          }
          if (varUses[name]) {
            var uList = Object.keys(varUses[name]).sort();
            if (uList.length) entry.uses = uList;
          }
          vars[name.slice(0, 64)] = entry;
        });
        if (probe) probe.remove();
      } catch (e) { truncated.push('vars'); }

      var path = '';
      // The content frame's URL carries agnt's frame marker; it is not the app's.
      try {
        var here = new URL(win.location.href);
        here.searchParams.delete('__devtool_frame');
        path = opts.walk ? here.pathname + (/^#!?\//.test(here.hash) ? here.hash.split('?')[0] : '') : here.pathname + here.search;
      } catch (e) { path = ''; }
      return {
        v: 1,
        url: path.slice(0, 2048),
        title: opts.walk ? '' : (doc.title || '').slice(0, 120), // it can name a person
        w: vw, h: vh,
        doc_h: Math.round((doc.documentElement && doc.documentElement.scrollHeight) || 0),
        nodes: styled,
        // Every element of the page (agnt's excluded), styled or not: the
        // denominator of a "read N of M elements" note.
        elements_total: pd.queryAll('*').length,
        components_total: variantsSeen,
        links_total: linksTotal,
        links_unsafe: linksUnsafe,
        vars_total: varsTotal,
        unparsed_colors: Object.keys(cssValues.unparsed).length,
        status: settling.docStatus(win),
        truncated: truncated.filter(function(x, i, a) { return a.indexOf(x) === i; }),
        tokens: outTokens,
        fonts: fontsOut,
        vars: vars,
        components: components,
        boxes: boxesOut,
        boxes_read: true, boxes_total: boxesTotal,
        links: links
      };
    }

    // readWalk reads the page in slices, with the shadow roots and same-origin
    // frames a crawl leaves out, and presses nothing. moving counts elements
    // skipped part-way through a transition: their values are in-between ones
    // nobody designed.
    function readWalk() {
      var stack = [pd.html()], moving = [], skipped = 0;
      try {
        doc.getAnimations().forEach(function(a) {
          var t = a.playState === 'running' && a.effect && a.effect.target && a.effect.getTiming ? a.effect.getTiming() : null;
          if (t && t.iterations !== Infinity) moving.push(a.effect.target);
        });
      } catch (e) { /* no Web Animations */ }
      var now = function() { return win.performance ? win.performance.now() : Date.now(); };
      return new Promise(function(resolve, reject) {
        (function slice() {
          var t0 = now();
          try {
            while (stack.length && now() - t0 < limits.SLICE_MS) {
              var el = stack.pop(), kids = pd.children(el), inner = null;
              for (var i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
              for (var s = el.shadowRoot && el.shadowRoot.lastElementChild; s; s = s.previousElementSibling) stack.push(s);
              if (el.localName === 'iframe') {
                try { inner = el.contentDocument && el.contentDocument.documentElement; } catch (e) { inner = null; }
                if (inner) stack.push(inner); else truncated.push('frames');
              }
              if (el.localName === 'canvas') truncated.push('canvas');
              if (moving.indexOf(el) !== -1) { skipped++; continue; }
              if (visit(el, false) === false) stack.length = 0;
            }
            if (stack.length) { setTimeout(slice, 0); return; }
            if (pd.cssRules().inaccessible) truncated.push('sheets');
            resolve({ obs: copies.fit(finalize(), opts.maxBytes || limits.MAX_READING), moving: skipped });
          } catch (e) { reject(e); }
        })();
      });
    }

    if (opts.walk) return readWalk();
    pd.walk(function(el) { return visit(el, false); });
    if (opts.openMenus !== true) {
      return finalize();
    }

    // Open up to MAX_DISCLOSURES closed disclosures (summary / buttons only,
    // never links), wait for the DOM to settle, record new components with
    // state:"open" and their tokens, then restore.
    var candidates = [];
    var seenTriggers = typeof Set === 'function' ? new Set() : null;
    var isLink = function(el) {
      return !el || el.localName === 'a' || !!(el.closest && el.closest('a[href]'));
    };
    var detailsList = pd.queryAll('details:not([open])');
    for (var di = 0; di < detailsList.length && candidates.length < limits.MAX_DISCLOSURES; di++) {
      var det = detailsList[di];
      var sum = null;
      for (var dc = det.firstElementChild; dc; dc = dc.nextElementSibling) {
        if (dc.localName === 'summary') { sum = dc; break; }
      }
      if (!sum || isLink(sum)) continue;
      try { if (!elementFacts.visible(sum, pd.computed(sum), opts)) continue; } catch (e) { continue; }
      if (seenTriggers) seenTriggers.add(sum);
      candidates.push({ kind: 'details', details: det, trigger: sum });
    }
    if (candidates.length < limits.MAX_DISCLOSURES) {
      var btns = pd.queryAll('[aria-haspopup], [aria-expanded="false"]');
      for (var bi2 = 0; bi2 < btns.length && candidates.length < limits.MAX_DISCLOSURES; bi2++) {
        var b = btns[bi2];
        if (seenTriggers && seenTriggers.has(b)) continue;
        if (isLink(b)) continue;
        var bRole = (b.getAttribute('role') || '').toLowerCase();
        if (b.localName !== 'button' && bRole !== 'button') continue;
        // A button that would submit a form is never pressed: that sends it.
        if (b.localName === 'button' && b.form && (b.getAttribute('type') || 'submit').toLowerCase() === 'submit') continue;
        if (b.getAttribute('aria-expanded') === 'true') continue;
        try { if (!elementFacts.visible(b, pd.computed(b), opts)) continue; } catch (e) { continue; }
        if (seenTriggers) seenTriggers.add(b);
        candidates.push({ kind: 'button', trigger: b });
      }
    }

    if (candidates.length === 0) {
      return Promise.resolve(finalize());
    }

    var opened = [];
    for (var oi = 0; oi < candidates.length; oi++) {
      var item = candidates[oi];
      try {
        item.trigger.click();
        if (item.kind === 'details' && !item.details.open) item.details.open = true;
        opened.push(item);
      } catch (e) { /* skip failing trigger */ }
    }

    function restoreOpened() {
      for (var ri = opened.length - 1; ri >= 0; ri--) {
        var it = opened[ri];
        try {
          if (it.kind === 'details') {
            if (it.details.open) {
              it.trigger.click();
              if (it.details.open) it.details.open = false;
            }
          } else {
            if (it.trigger.getAttribute('aria-expanded') !== 'false') {
              it.trigger.click();
            }
            try {
              it.trigger.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            } catch (e) { /* ignore */ }
          }
        } catch (e) { /* ignore */ }
      }
    }

    return settling.settle({ quietMs: 300, maxMs: 2000 }).then(function() {
      try {
        pd.walk(function(el) { return visit(el, true); });
        return finalize();
      } finally {
        restoreOpened();
      }
    });
  }

  return {
    extract: extract
  };
});
