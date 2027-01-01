// A board's document: its limits, its nodes, and making a document safe to open.
window.__devtool_part('board/model', [
  'board/sanitize', 'board/theme', 'board/stencils'
], function(
  sanitize, theme, stencils
) {
  'use strict';

  var Place = window.__devtool_board_place;

  
  var VERSION = 1;
  var MAX_NODES = 2000;
  var MAX_DEPTH = 32;
  var MAX_TEXT = 2000;

  var DEFAULT_BREAKPOINTS = [
    { id: 'base', label: 'Mobile', width: 375 },
    { id: 'tablet', label: 'Tablet', width: 768, minWidth: 768 },
    { id: 'desktop', label: 'Desktop', width: 1280, minWidth: 1024 }
  ];

  var KINDS = { frame: 1, stencil: 1, text: 1, image: 1, html: 1, instance: 1 };
  // Pages and components. The first page is the board's root (id "home");
  // more pages live in doc.pages, and components (masters) in
  // doc.components, keyed by a slug. An "instance" node renders its master's
  // tree, with text overrides keyed by the master's node ids.
  var HOME = 'home';
  var PAGE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
  var COMPONENT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
  var MAX_PAGES = 20;
  var MAX_COMPONENTS = 60;

  var idCounter = 0;
  function newId() {
    idCounter++;
    return 'n' + Date.now().toString(36).slice(-4) + idCounter.toString(36);
  }

  function node(kind, props) {
    var n = { id: newId(), kind: kind };
    if (props) Object.keys(props).forEach(function(k) { n[k] = props[k]; });
    if (kind === 'frame' && !n.children) n.children = [];
    if (!n.style) n.style = {};
    return n;
  }

  function create(opts) {
    opts = opts || {};
    return {
      version: VERSION,
      name: opts.name || 'Untitled board',
      fidelity: opts.fidelity === 'hifi' ? 'hifi' : 'wireframe',
      breakpoints: (opts.breakpoints || DEFAULT_BREAKPOINTS).map(function(b) { return Object.assign({}, b); }),
      tokens: Object.assign({}, theme.DEFAULT_TOKENS, opts.tokens || {}),
      root: opts.root || node('frame', {
        name: 'Page',
        style: { display: 'flex', flexDirection: 'column', gap: '16px', padding: '24px', minHeight: '600px' }
      })
    };
  }

  // walk visits every node depth-first; fn(node, parent, depth) returning
  // false skips the subtree.
  function walk(n, fn, parent, depth) {
    depth = depth || 0;
    if (fn(n, parent || null, depth) === false) return;
    (n.children || []).forEach(function(c) { walk(c, fn, n, depth + 1); });
  }

  // validate reports problems without changing the document. normalize then
  // repairs what can be repaired (missing ids, duplicate ids, unsafe styles),
  // so a board the AI wrote by hand still opens, with the repairs listed.
  function validate(doc) {
    var errors = [];
    if (!doc || typeof doc !== 'object') return ['board is not an object'];
    if (doc.version !== VERSION) errors.push('version must be ' + VERSION);
    if (!doc.root || typeof doc.root !== 'object') { errors.push('board has no root node'); return errors; }
    Place.targetProblems(doc.target).forEach(function(x) { errors.push(x); });
    var count = 0;
    var seen = {};
    var pageIds = {}; pageList(doc).forEach(function(pg) { pageIds[pg.id] = 1; });
    allRoots(doc).forEach(function(root) { walk(root, function(n, parent, depth) {
      count++;
      if (n.kind === 'instance' && !(doc.components && doc.components[n.ref])) errors.push('node ' + n.id + ': unknown component ' + JSON.stringify(n.ref));
      if (n.link != null && !pageIds[n.link]) errors.push('node ' + n.id + ': links to unknown page ' + JSON.stringify(n.link));
      if (depth > MAX_DEPTH) { errors.push('nesting deeper than ' + MAX_DEPTH); return false; }
      if (!KINDS[n.kind]) errors.push('node ' + (n.id || '?') + ': unknown kind ' + JSON.stringify(n.kind));
      if (n.kind === 'stencil' && !stencils.STENCILS[n.stencil]) errors.push('node ' + n.id + ': unknown stencil ' + JSON.stringify(n.stencil));
      if (n.children && n.kind !== 'frame') errors.push('node ' + n.id + ': only frames have children');
      if (n.kind === 'html' && typeof n.html === 'string') {
        if (n.html.length > sanitize.MAX_HTML) errors.push('node ' + n.id + ': HTML over ' + sanitize.MAX_HTML + ' characters');
        else if (sanitize.sanitizeHTML(n.html).html !== n.html) errors.push('node ' + n.id + ': HTML has markup that is removed when the board opens');
      }
      if (n.id && seen[n.id]) errors.push('duplicate id ' + n.id);
      if (n.id) seen[n.id] = 1;
      var frameProblem = n.keyframes && sanitize.frameError(n.keyframes);
      if (frameProblem) errors.push('node ' + n.id + ': ' + frameProblem);
      var s = sanitize.sanitizeStyle(n.style);
      if (s.dropped.length) errors.push('node ' + n.id + ': unsupported style ' + s.dropped.join(', '));
      Object.keys(n.at || {}).forEach(function(bp) {
        var o = sanitize.sanitizeStyle(n.at[bp]);
        if (o.dropped.length) errors.push('node ' + n.id + ' at ' + bp + ': unsupported style ' + o.dropped.join(', '));
      });
    }); });
    if (count > MAX_NODES) errors.push('more than ' + MAX_NODES + ' nodes');
    return errors;
  }

  // Snapshot frames keep board selection, layout and structural editing.
  // Only inert semantics survive. Never spread attributes from saved JSON.
  var INHERITED = ('color fontFamily fontSize fontStyle fontWeight lineHeight letterSpacing textAlign ' +
    'textTransform textShadow whiteSpace').split(' ');
  var SEMANTIC = /^(article|aside|section|header|footer|main|nav|div|span|p|h[1-6]|strong|b|em|i|u|s|small|mark|sub|sup|code|pre|blockquote|cite|time|figure|figcaption|ul|ol|li|dl|dt|dd|table|thead|tbody|tfoot|tr|td|th|caption|a|button|address|abbr|label|br|hr)$/;
  function semanticAttrs(attrs) {
    var clean = {};
    ['title', 'lang', 'dir', 'colspan', 'rowspan', 'scope', 'aria-label'].forEach(function(k) {
      if (attrs && typeof attrs[k] === 'string' && attrs[k].length <= 400) clean[k] = attrs[k];
    });
    return clean;
  }
  function snapshotImage(src) {
    if (typeof src !== 'string' || !src) return '';
    if (/^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/]+=*$/i.test(src)) return src;
    try {
      var url = new URL(src);
      if (/^https?:$/.test(url.protocol) && url.origin === location.origin && !url.search && !url.hash &&
          !url.username && !url.password) return url.href;
    } catch (e) { /* unresolved image */ }
    return '';
  }
  function freezeCapture(obj) {
    if (obj && typeof obj === 'object') {
      Object.keys(obj).forEach(function(k) { freezeCapture(obj[k]); });
      Object.freeze(obj);
    }
    return obj;
  }

  function normalize(doc) {
    var d = JSON.parse(JSON.stringify(doc || {}));
    d.version = VERSION;
    d.name = typeof d.name === 'string' && d.name ? d.name.slice(0, 120) : 'Untitled board';
    d.fidelity = d.fidelity === 'hifi' ? 'hifi' : 'wireframe';
    if (!Array.isArray(d.breakpoints) || !d.breakpoints.length) d.breakpoints = DEFAULT_BREAKPOINTS.slice();
    d.breakpoints = d.breakpoints.filter(function(b) { return b && /^[a-z][a-z0-9-]{0,23}$/.test(b.id) && b.width > 0; })
      .map(function(b, i) {
        return { id: b.id, label: String(b.label || b.id).slice(0, 24), width: Math.min(4096, Math.round(b.width)),
          minWidth: i === 0 ? undefined : Math.round(b.minWidth || b.width) };
      });
    d.tokens = Object.assign({}, theme.DEFAULT_TOKENS, d.tokens || {});
    Object.keys(d.tokens).forEach(function(k) {
      if (!/^[a-z][a-z0-9.-]{0,40}$/.test(k) || typeof d.tokens[k] !== 'string' || sanitize.badValue(d.tokens[k])) delete d.tokens[k];
    });
    if (!d.root || typeof d.root !== 'object') d.root = create().root;
    // Where the board belongs on the app's page. Absent on a standalone board.
    var target = Place.normalizeTarget(d.target);
    if (target) d.target = target; else delete d.target;
    var pageIds = {}; pageIds[HOME] = 1;
    d.pages = (Array.isArray(d.pages) ? d.pages : []).filter(function(pg) {
      if (!pg || typeof pg !== 'object' || !PAGE_ID_RE.test(pg.id) || pageIds[pg.id] || !pg.root || typeof pg.root !== 'object') return false;
      pageIds[pg.id] = 1;
      return true;
    }).slice(0, MAX_PAGES - 1).map(function(pg) {
      return { id: pg.id, name: String(pg.name || pg.id).slice(0, 60), root: pg.root };
    });
    if (!d.pages.length) delete d.pages;
    var comps = {};
    var compKeys = d.components && typeof d.components === 'object' && !Array.isArray(d.components) ? Object.keys(d.components) : [];
    compKeys.filter(function(k) {
      var c = d.components[k];
      return COMPONENT_ID_RE.test(k) && c && typeof c === 'object' && c.root && typeof c.root === 'object';
    }).slice(0, MAX_COMPONENTS).forEach(function(k) {
      comps[k] = { name: String(d.components[k].name || k).slice(0, 60), root: d.components[k].root };
    });
    if (Object.keys(comps).length) d.components = comps; else delete d.components;
    var seen = {};
    var count = 0;
    var classes = sanitize.pageClasses(d);
    var fix = function(n, depth) {
      count++;
      if (typeof n.id !== 'string' || seen[n.id] || !/^[A-Za-z0-9_-]{1,40}$/.test(n.id)) {
        if (d.redesign) throw new Error('Cannot compare redesign nodes. Missing, invalid or duplicate node id ' + JSON.stringify(n.id) + '.');
        n.id = newId();
      }
      seen[n.id] = 1;
      if (!KINDS[n.kind]) n.kind = n.children ? 'frame' : 'text';
      if (n.kind === 'stencil' && !stencils.STENCILS[n.stencil]) { n.kind = 'text'; n.text = n.text || String(n.stencil || 'Unknown'); }
      var frameProblem = n.keyframes && sanitize.frameError(n.keyframes);
      if (frameProblem) throw new Error(frameProblem);
      n.style = sanitize.sanitizeStyle(n.style).style;
      if (n.at) {
        Object.keys(n.at).forEach(function(bp) { n.at[bp] = sanitize.sanitizeStyle(n.at[bp]).style; });
      }
      var chosen = n.scoped;
      delete n.scoped;
      if (d.redesign && chosen && typeof chosen === 'object') Object.keys(n.style).forEach(function(k) {
        if (chosen[k] === true) (n.scoped = n.scoped || {})[k] = true;
      });
      if (typeof n.text === 'string') n.text = n.text.slice(0, MAX_TEXT);
      if (n.kind === 'html') n.html = sanitize.sanitizeHTML(n.html).html;
      else delete n.html;
      if (n.kind === 'frame' && typeof n.tag === 'string' && SEMANTIC.test(n.tag)) {
        if (n.attrs) n.attrs = semanticAttrs(n.attrs);
      } else {
        delete n.attrs;
        if (n.tag !== 'form') delete n.tag;
      }
      var href = n.tag === 'a' && sanitize.safeHref(n.href);
      var names = n.tag === 'span' && sanitize.richClasses(n.richClass, classes);
      if (href) n.href = href; else delete n.href;
      if (names) n.richClass = names; else delete n.richClass;
      if (n.kind !== 'image' || !snapshotImage(n.snapshotSrc)) delete n.snapshotSrc;
      if (n.kind !== 'image' || typeof n.src !== 'string' || !sanitize.ASSET_RE.test(n.src)) delete n.src;
      if (n.kind === 'instance' && !comps[n.ref]) { n.kind = 'text'; n.text = 'Missing component ' + String(n.ref || '').slice(0, 60); }
      if (n.kind === 'instance') {
        var ov = {};
        if (n.overrides && typeof n.overrides === 'object') {
          Object.keys(n.overrides).forEach(function(k) {
            if (/^[A-Za-z0-9_-]{1,40}$/.test(k) && typeof n.overrides[k] === 'string') ov[k] = n.overrides[k].slice(0, MAX_TEXT);
          });
        }
        if (Object.keys(ov).length) n.overrides = ov; else delete n.overrides;
      } else {
        delete n.ref;
        delete n.overrides;
      }
      if (typeof n.link !== 'string' || !pageIds[n.link]) delete n.link;
      if (n.kind === 'frame') {
        n.children = Array.isArray(n.children) ? n.children.filter(function(c) { return c && typeof c === 'object'; }) : [];
        if (depth >= MAX_DEPTH) n.children = [];
        n.children = n.children.filter(function() { return count < MAX_NODES; });
        n.children.forEach(function(c) { fix(c, depth + 1); });
      } else {
        delete n.children;
      }
    };
    allRoots(d).forEach(function(r) { fix(r, 0); });
    if (d.redesign && d.redesign.baseline && typeof d.redesign.baseline === 'object') {
      seen = {};
      count = 0;
      fix(d.redesign.baseline, 0);
      delete d.redesign.diff;
      sanitize.validateTokens(d.redesign);
      freezeCapture(d.redesign);
    } else if (d.redesign) {
      throw new Error('Cannot compare redesign nodes. The original baseline is missing.');
    }
    return d;
  }

  // allRoots lists every tree in a board: its pages, then its components.
  function allRoots(doc) {
    var out = [doc.root];
    (doc.pages || []).forEach(function(pg) { out.push(pg.root); });
    Object.keys(doc.components || {}).forEach(function(k) { out.push(doc.components[k].root); });
    return out;
  }
  // pageList lists the pages with the first (the board's root) as "home".
  function pageList(doc) {
    return [{ id: HOME, name: doc.root.name && doc.root.name !== 'Page' ? doc.root.name : 'Home', root: doc.root }].concat(doc.pages || []);
  }
  function pageName(doc, id) {
    var pg = pageList(doc).filter(function(x) { return x.id === id; })[0];
    return pg ? pg.name : id;
  }

  function findNode(doc, id) {
    var hit = null;
    var hitParent = null;
    walk(doc.root, function(n, parent) {
      if (hit) return false;
      if (n.id === id) { hit = n; hitParent = parent; return false; }
    });
    return hit ? { node: hit, parent: hitParent, index: hitParent ? hitParent.children.indexOf(hit) : -1 } : null;
  }

  function cloneWithNewIds(n) {
    var c = JSON.parse(JSON.stringify(n));
    walk(c, function(x) { x.id = newId(); });
    return c;
  }

  return {
    VERSION: VERSION,
    MAX_NODES: MAX_NODES,
    MAX_DEPTH: MAX_DEPTH,
    MAX_TEXT: MAX_TEXT,
    HOME: HOME,
    MAX_PAGES: MAX_PAGES,
    MAX_COMPONENTS: MAX_COMPONENTS,
    node: node,
    create: create,
    walk: walk,
    validate: validate,
    INHERITED: INHERITED,
    SEMANTIC: SEMANTIC,
    semanticAttrs: semanticAttrs,
    snapshotImage: snapshotImage,
    normalize: normalize,
    allRoots: allRoots,
    pageList: pageList,
    pageName: pageName,
    findNode: findNode,
    cloneWithNewIds: cloneWithNewIds
  };
});
