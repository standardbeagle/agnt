// page-dom.js: window.__devtool_page, the ONE way auditors and analyzers read
// the host page. (This leading comment keeps wrapModule from merging the IIFE
// into the shared bundle scope.)
//
// ROOT CONTRACT, true of every function below unless its comment says
// otherwise:
//
//   Document  The host app's document: the page agnt is proxying. Resolved
//             through window.__devtool_context (frames.js): in a content frame
//             (or an unwrapped top-level page) it is this window's document;
//             in the chrome shell it is the ACTIVE CONTENT FRAME's document,
//             never the shell's own. A shell with no reachable content frame
//             answers an empty document, so nothing grades agnt's chrome.
//   Tree      Light DOM only. Nothing here pierces the page's open shadow
//             roots (callers that need a shadow tree walk el.shadowRoot
//             themselves, explicitly).
//   Excluded  Always: agnt's own injection. That is the #__devtool-root shadow
//             host and its whole shadow tree, every #__devtool-* / .__devtool*
//             node, every node carrying an agnt marker attribute (data-agnt-*,
//             data-devtool-ui, data-devtool-probe, data-devtool-impeccable),
//             agnt's injected stylesheets (any sheet owned by such a node or
//             served from /__devtool*), and the --agnt-* / --devtool-* custom
//             properties. data-agnt-ignore is NOT an agnt node: it is the
//             developer's marker for deliberate overlap or clipping, honoured
//             by diagnoseLayoutIssues, and the element stays in every audit.
//
// forWindow(w) returns the same API rooted at another same-origin window's
// document, for the few analyzers handed an explicit frame (responsive mode
// measuring the content frame from the shell). The exclusions still apply.
//
// agntRoot() is the deliberate counterpart: agnt's OWN UI root (the shadow
// root agnt mounts into), for agnt UI modules. Auditors never use it.

(function() {
  'use strict';

  var AGNT_ID_PREFIX = '__devtool';
  var AGNT_PROP_RE = /^--(?:agnt|devtool)-/;
  var AGNT_ATTRS = { 'data-devtool-ui': 1, 'data-devtool-move-copy': 1, 'data-devtool-probe': 1, 'data-devtool-impeccable': 1 };
  var DEVELOPER_ATTR = 'data-agnt-ignore';
  var MAX_CLIMB = 1024;

  // isAgntProperty: an --agnt-* or --devtool-* custom property name.
  function isAgntProperty(name) { return AGNT_PROP_RE.test(String(name || '')); }

  function ownMarker(el) {
    var id = el.id;
    if (typeof id === 'string' && id.indexOf(AGNT_ID_PREFIX) === 0) return true;
    var cl = el.classList;
    if (cl) {
      for (var i = 0; i < cl.length; i++) if (cl[i].indexOf(AGNT_ID_PREFIX) === 0) return true;
    }
    var attrs = el.attributes;
    if (attrs) {
      for (var a = 0; a < attrs.length; a++) {
        var n = attrs[a].name;
        if (AGNT_ATTRS[n]) return true;
        // Inspect sets the forcing attribute on the page element itself.
        if (n.indexOf('data-agnt-') === 0 && n !== DEVELOPER_ATTR && n !== 'data-agnt-force-state') return true;
      }
    }
    if (el.localName === 'script' || el.localName === 'link' || el.localName === 'style') {
      var src = el.getAttribute('src') || el.getAttribute('href') || '';
      if (src.indexOf('/__devtool') === 0) return true;
    }
    return false;
  }

  // isAgntNode: node is agnt's own injection: an agnt-marked element, inside
  // one, or inside agnt's shadow tree (the climb crosses a shadow root to its
  // host). Text nodes answer for their parent. Root: none (works on any node).
  function isAgntNode(node) {
    var cur = node;
    var steps = 0;
    while (cur && steps++ < MAX_CLIMB) {
      if (cur.nodeType === 1) {
        if (ownMarker(cur)) return true;
        cur = cur.parentNode;
      } else if (cur.nodeType === 11) {
        cur = cur.host || null; // shadow root → its host; plain fragment → stop
      } else if (cur.nodeType === 3 || cur.nodeType === 8) {
        cur = cur.parentNode;
      } else {
        return false;
      }
    }
    return false;
  }

  function isAgntSheet(sheet) {
    if (!sheet) return false;
    if (sheet.ownerNode && isAgntNode(sheet.ownerNode)) return true;
    var href = sheet.href || '';
    try { if (href && new URL(href).pathname.indexOf('/__devtool') === 0) return true; } catch (e) { /* relative or opaque */ }
    return false;
  }

  // hostWindow resolves the host app's window through the frame context.
  function hostWindow() {
    var ctx = window.__devtool_context;
    if (ctx && typeof ctx.isChrome === 'function' && ctx.isChrome()) {
      try {
        var active = ctx.activeContent();
        if (active && active.win && active.win.document) return active.win;
      } catch (e) { /* cross-origin or gone */ }
      try {
        var frame = ctx.contentFrame();
        if (frame && frame.contentWindow && frame.contentWindow.document) return frame.contentWindow;
      } catch (e) { /* cross-origin */ }
      return null;
    }
    return window;
  }

  var emptyDoc = null;
  function emptyDocument() {
    if (!emptyDoc) emptyDoc = document.implementation.createHTMLDocument('');
    return emptyDoc;
  }

  // filterNodes drops agnt's nodes from a node list. One pass memoises each
  // ancestor's answer, so a whole-document list costs one check per element.
  function filterNodes(list) {
    var memo = typeof Map === 'function' ? new Map() : null;
    var agnt = function(n) {
      if (!memo) return isAgntNode(n);
      if (!n || n.nodeType !== 1) return isAgntNode(n);
      if (memo.has(n)) return memo.get(n);
      var parent = n.parentNode;
      var v = ownMarker(n) || (parent ? (parent.nodeType === 1 ? agnt(parent) : isAgntNode(parent)) : false);
      memo.set(n, v);
      return v;
    };
    var out = [];
    for (var i = 0; i < list.length; i++) if (!agnt(list[i])) out.push(list[i]);
    return out;
  }

  // build returns the page API rooted at the document getDoc() answers.
  function build(getWin) {
    function win() { return getWin() || window; }
    function doc() { var w = getWin(); return w ? w.document : emptyDocument(); }

    // Rank Inspect surfaces by covered page area. Keep candidate order on
    // ties. A node hit at several sample points contributes only once.
    function bestPlacement(targets, candidates, w, h, vw, vh, obstacles) {
      function area(c, r) {
        return Math.max(0, Math.min(c.x + w, r.right) - Math.max(c.x, r.left)) *
          Math.max(0, Math.min(c.y + h, r.bottom) - Math.max(c.y, r.top));
      }
      var valid = candidates.filter(function(c) {
        return c.x >= 0 && c.y >= 0 && c.x + w <= vw && c.y + h <= vh &&
          !obstacles.some(function(r) { return area(c, r) > 0; });
      });
      // A single legal position needs no page measurements.
      if (valid.length < 2) return valid[0] || null;
      var boxes = new Map();
      var parents = new Set();
      function nearby(node) {
        if (!node || boxes.has(node) || isAgntNode(node)) return;
        var r = node.getBoundingClientRect();
        if (!valid.some(function(c) { return area(c, r) > 0; })) return;
        var css = win().getComputedStyle(node);
        if (css.visibility === 'visible' && css.opacity !== '0') boxes.set(node, r);
      }
      targets.forEach(function(target) {
        for (var depth = 0; depth < 2 && target && target.parentElement; depth++) {
          var parent = target.parentElement;
          if (!parents.has(parent)) {
            parents.add(parent);
            Array.prototype.forEach.call(parent.children, function(node) {
              if (node !== target) nearby(node);
            });
          }
          target = parent;
        }
      });
      valid.forEach(function(c) {
        function sample(x, y) {
          api.elementsFromPoint(x, y).forEach(function(node) {
            if (!boxes.has(node) && Array.prototype.some.call(node.childNodes, function(child) {
              return child.nodeType === 3 && /\S/.test(child.nodeValue);
            })) nearby(node);
          });
        }
        sample(c.x, c.y);
        sample(c.x + w - 1, c.y);
        sample(c.x, c.y + h - 1);
        sample(c.x + w - 1, c.y + h - 1);
        sample(c.x + w / 2, c.y + h / 2);
      });
      var best = null, lowest = Infinity;
      valid.forEach(function(c) {
        var cost = 0;
        boxes.forEach(function(r) { cost += area(c, r); });
        if (cost < lowest) { best = c; lowest = cost; }
      });
      return best;
    }

    var api = {
      bestPlacement: bestPlacement,
      // win: the host app's window (see ROOT CONTRACT). In a shell with no
      // content frame this is the shell window, but doc() is then empty.
      win: win,
      // doc / root: the host app's Document node, the root of every query.
      doc: doc,
      root: doc,
      // html: the host document's <html> element. body: its <body> (null
      // before parse). Both are page nodes, never agnt's.
      html: function() { return doc().documentElement; },
      body: function() { return doc().body; },

      isAgntNode: isAgntNode,
      isAgntProperty: isAgntProperty,
      isAgntSheet: isAgntSheet,

      // query: first light-DOM match of sel under `from` (default: the host
      // document) that is not agnt's. Invalid selectors answer null.
      query: function(sel, from) {
        var list;
        try { list = (from || doc()).querySelectorAll(sel); } catch (e) { return null; }
        for (var i = 0; i < list.length; i++) if (!isAgntNode(list[i])) return list[i];
        return null;
      },
      // queryAll: every light-DOM match under `from` (default: the host
      // document) minus agnt's nodes, as an Array. Invalid selectors throw,
      // like querySelectorAll.
      queryAll: function(sel, from) {
        return filterNodes((from || doc()).querySelectorAll(sel));
      },
      // children: el's element children minus agnt's nodes (agnt's host is a
      // child of <body>/<html>; it is not one of the page's children).
      children: function(el) { return filterNodes(el.children || []); },
      // getById: the page element with this id, null if absent or agnt's.
      getById: function(id) {
        var el = doc().getElementById(id);
        return el && !isAgntNode(el) ? el : null;
      },
      // walk: calls fn(el) for every light-DOM element under opts.from
      // (default: <html>) in document order, never entering an agnt subtree.
      // fn returning false stops the walk. Returns the number visited.
      walk: function(fn, opts) {
        var start = (opts && opts.from) || doc().documentElement;
        if (!start) return 0;
        var n = 0;
        var stack = [start];
        while (stack.length) {
          var el = stack.pop();
          if (isAgntNode(el)) continue;
          n++;
          if (fn(el) === false) break;
          for (var c = el.lastElementChild; c; c = c.previousElementSibling) stack.push(c);
        }
        return n;
      },

      // styleSheets: the host document's stylesheets minus agnt's, as an Array.
      // Light DOM sheets only (document.styleSheets); adopted sheets and shadow
      // trees are not included.
      styleSheets: function() {
        var out = [];
        var list;
        try { list = doc().styleSheets; } catch (e) { return out; }
        for (var i = 0; i < (list ? list.length : 0); i++) if (!isAgntSheet(list[i])) out.push(list[i]);
        return out;
      },
      // cssRules: the top-level rules of every readable page stylesheet, in
      // sheet order. Cross-origin sheets (cssRules throws) are skipped and
      // counted in .inaccessible on the returned array.
      cssRules: function() {
        var out = [];
        var inaccessible = 0;
        api.styleSheets().forEach(function(sheet) {
          var rules;
          try { rules = sheet.cssRules; } catch (e) { inaccessible++; return; }
          for (var r = 0; r < (rules ? rules.length : 0); r++) out.push(rules[r]);
        });
        out.inaccessible = inaccessible;
        return out;
      },
      // customProperties: {name: value} for every --* declared on :root / html
      // in the page stylesheets (nested @media/@supports included), minus
      // --agnt-* / --devtool-*.
      customProperties: function() {
        var vars = {};
        var visit = function(rules) {
          for (var r = 0; r < rules.length; r++) {
            var rule = rules[r];
            if (rule.cssRules && !rule.selectorText) { try { visit(rule.cssRules); } catch (e) { /* skip */ } continue; }
            if (!rule.selectorText || !/(^|,\s*)(:root|html)\b/i.test(rule.selectorText)) continue;
            var st = rule.style;
            for (var p = 0; st && p < st.length; p++) {
              var prop = st[p];
              if (prop.indexOf('--') === 0 && !isAgntProperty(prop)) vars[prop] = st.getPropertyValue(prop).trim();
            }
          }
        };
        visit(api.cssRules());
        return vars;
      },

      // computed: getComputedStyle from the element's own window (correct
      // across frames). Works on any element; agnt filtering is the caller's
      // walk's job.
      computed: function(el, pseudo) {
        var view = (el && el.ownerDocument && el.ownerDocument.defaultView) || win();
        return view.getComputedStyle(el, pseudo || null);
      },
      // rect: the element's border box in viewport coordinates.
      rect: function(el) { return el.getBoundingClientRect(); },
      // elementsFromPoint: the host document's hit-test stack at (x, y), top
      // first, with agnt's nodes removed, so a page element under agnt's
      // overlay is what answers.
      elementsFromPoint: function(x, y) {
        var d = doc();
        var stack;
        if (typeof d.elementsFromPoint === 'function') stack = d.elementsFromPoint(x, y) || [];
        else if (typeof d.elementFromPoint === 'function') { var one = d.elementFromPoint(x, y); stack = one ? [one] : []; }
        else stack = [];
        return filterNodes(stack);
      },
      // elementFromPoint: the topmost page element at (x, y) (agnt's skipped).
      elementFromPoint: function(x, y) {
        var d = doc();
        if (typeof d.elementFromPoint === 'function') {
          var top = d.elementFromPoint(x, y);
          if (!top || !isAgntNode(top)) return top || null;
        }
        return api.elementsFromPoint(x, y)[0] || null;
      },

      // selectorFor: a CSS selector for el, never ''. Uses the shared
      // generateSelector (unique path, SVG included); when that cannot name
      // the element uniquely it answers a descriptive tag.class path.
      // ambiguousSelector(el) reports whether that fallback was used.
      selectorFor: function(el) { return selectorInfo(el).selector; },
      ambiguousSelector: function(el) { return selectorInfo(el).ambiguous; },

      // view: a read-only Document stand-in for vendored code that expects a
      // global `document` (impeccable-detect.js rebinds `document` to it).
      // querySelector(All), getElementById, styleSheets, elementFromPoint and
      // elementsFromPoint answer through this module (agnt excluded); every
      // other member is the real host document's.
      view: function() { return documentView(doc(), api); },

      // cleanClone: a detached deep clone of the host document's <html> with
      // agnt's nodes removed and --agnt-* / --devtool-* inline declarations
      // stripped: the page's own markup and text, for size/ratio/regex reads.
      cleanClone: function() {
        var root = doc().documentElement;
        if (!root) return null;
        var clone = root.cloneNode(true);
        var all = clone.querySelectorAll('*');
        for (var i = 0; i < all.length; i++) {
          var el = all[i];
          if (el.parentNode && ownMarker(el)) { el.parentNode.removeChild(el); continue; }
          var st = el.getAttribute && el.getAttribute('style');
          if (st && /--(agnt|devtool)-/.test(st)) {
            el.setAttribute('style', st.split(';').filter(function(d) { return !isAgntProperty(d.trim().split(':')[0]); }).join(';'));
          }
        }
        return clone;
      },

      // forWindow: this API rooted at another same-origin window's document.
      forWindow: function(w) { return build(function() { return w; }); },

      // agntRoot: agnt's OWN UI mount (its shadow root), for agnt UI modules.
      // The one function here that does NOT answer for the host page.
      agntRoot: function() {
        return typeof window.__devtoolGetMountRoot === 'function' ? window.__devtoolGetMountRoot() : document.body;
      }
    };
    return api;
  }

  function selectorInfo(el) {
    var utils = window.__devtool_utils;
    var sel = utils && utils.generateSelector ? utils.generateSelector(el) : '';
    if (sel) return { selector: sel, ambiguous: false };
    var parts = [];
    for (var cur = el; cur && cur.nodeType === 1 && parts.length < 4; cur = cur.parentElement) {
      var part = cur.localName || String(cur.nodeName || 'element').toLowerCase();
      var cls = cur.getAttribute && cur.getAttribute('class');
      if (cls && cls.trim()) part += '.' + cls.trim().split(/\s+/).slice(0, 2).join('.');
      parts.unshift(part);
    }
    return { selector: parts.join(' > ') || 'element', ambiguous: true };
  }

  var views = typeof WeakMap === 'function' ? new WeakMap() : null;
  function documentView(real, api) {
    if (typeof Proxy !== 'function') return real;
    if (views && views.has(real)) return views.get(real);
    var overrides = {
      querySelectorAll: function(sel) { return filterNodes(real.querySelectorAll(sel)); },
      querySelector: function(sel) {
        var list = real.querySelectorAll(sel);
        for (var i = 0; i < list.length; i++) if (!isAgntNode(list[i])) return list[i];
        return null;
      },
      getElementById: function(id) { var el = real.getElementById(id); return el && !isAgntNode(el) ? el : null; },
      elementsFromPoint: function(x, y) { return api.elementsFromPoint(x, y); },
      elementFromPoint: function(x, y) { return api.elementFromPoint(x, y); }
    };
    var view = new Proxy(real, {
      get: function(target, prop) {
        if (prop === 'styleSheets') return api.styleSheets();
        if (Object.prototype.hasOwnProperty.call(overrides, prop)) {
          if ((prop === 'elementsFromPoint' || prop === 'elementFromPoint') && typeof target[prop] !== 'function') return undefined;
          return overrides[prop];
        }
        var v = target[prop];
        return typeof v === 'function' ? v.bind(target) : v;
      }
    });
    if (views) views.set(real, view);
    return view;
  }

  window.__devtool_page = build(hostWindow);
})();
