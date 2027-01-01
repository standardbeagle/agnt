// A board as DOM, CSS and HTML, and as the text the AI reads.
window.__devtool_part('board/render', [
  'board/model', 'board/sanitize', 'board/theme', 'board/stencils', 'board/requests'
], function(
  model, sanitize, theme, stencils, requests
) {
  'use strict';

  
  function declarations(style) {
    return Object.keys(style).map(function(p) { return sanitize.kebab(p) + ':' + style[p] + ';'; }).join('');
  }

  // compileCSS turns every node's style into rules keyed on data-b. Breakpoint
  // overrides become min-width container queries on the "board" container:
  // the editor's frame, and the exported page's .agb-stage. A 375px frame on
  // a wide screen still shows the mobile layout, and the export's layout
  // follows the width it is given, not the window. query 'media' emits
  // @media instead, for a caller that wants viewport queries.
  function compileCSS(doc, query, preview) {
    var base = [];
    var tiers = {};
    var inComponent = {};
    var used = new Set(), definitions = [];
    var provenance = doc.redesign && doc.redesign.provenance;
    Object.keys(doc.components || {}).forEach(function(k) { model.walk(doc.components[k].root, function(n) { inComponent[n.id] = 1; }); });
    model.allRoots(doc).forEach(function(root) { model.walk(root, function(n) {
      // The root node is the .agb element itself, so it needs the compound
      // selector; every other node is a descendant. A component's nodes are
      // data-m inside an instance (and data-b while the master is edited).
      // The repeated class outranks every theme rule ('.agb.hifi .s-button.primary',
      // '.agb.hifi [data-k="frame"].boxed'): a style set on a node always shows.
      var own = '.agb.agb.agb.agb';
      var sel = own + '[data-b="' + n.id + '"], ' + own + ' [data-b="' + n.id + '"]' + (inComponent[n.id] ? ', ' + own + ' [data-m="' + n.id + '"]' : '');
      var local = provenance && provenance[n.id];
      if (local && local.tokens || (provenance && n === doc.root)) {
        definitions.push({ selector: sel, tokens: local && local.tokens || {}, root: n === doc.root });
      }
      var frames = n.keyframes, scoped;
      if (frames && !sanitize.frameError(frames) && /^[A-Za-z0-9_-]{1,40}$/.test(n.id)) {
        scoped = 'agb-' + n.id + '-' + frames.name;
        base.push('@keyframes ' + scoped + '{' + frames.stops.map(function(stop) {
          var offset = String(stop.offset);
          return offset + (/\d$/.test(offset) ? '%' : '') + '{' + declarations(compiled(stop.style)) + '}';
        }).join('') + '}');
      }
      function compiled(style) {
        var clean = sanitize.sanitizeStyle(style).style;
        if (scoped && clean.animation && !clean.animationName) {
          var probe = document.createElement('div').style;
          probe.animation = clean.animation;
          if (probe.animationName) clean.animationName = probe.animationName;
        }
        if (scoped && clean.animationName) {
          clean.animationName = clean.animationName.split(',').map(function(name) {
            return name.trim() === frames.name ? scoped : name;
          }).join(',');
        }
        if (preview) ['backgroundImage', 'maskImage'].forEach(function(key) {
          if (!clean[key]) return;
          clean[key] = sanitize.imageLayers(clean[key]).map(function(layer) {
            var path = sanitize.assetLayer(layer);
            if (!path) return layer;
            var data = requests.assetURL(path);
            return /^data:image\/(?:png|jpeg|gif|webp);base64,[a-zA-Z0-9+/=]+$/.test(data) ? 'url("' + data + '")' : 'none';
          }).join(', ');
        });
        if (provenance) Object.keys(clean).forEach(function(k) {
          var value = clean[k].replace(/"[^"]*"|'[^']*'/g, '');
          var pattern = /\bvar\(\s*(--[\w-]+)\s*[,)]/gi, match;
          while ((match = pattern.exec(value))) used.add(match[1]);
        });
        return clean;
      }
      var s = compiled(n.style);
      if (Object.keys(s).length) base.push(sel + '{' + declarations(s) + '}');
      Object.keys(n.at || {}).forEach(function(bp) {
        var o = compiled(n.at[bp]);
        if (Object.keys(o).length) (tiers[bp] = tiers[bp] || []).push(sel + '{' + declarations(o) + '}');
      });
    }); });
    definitions.forEach(function(entry) {
      var css = '';
      Object.keys(entry.tokens).forEach(function(name) {
        var value = entry.tokens[name] === null ? 'initial' : entry.tokens[name];
        if (used.has(name) && sanitize.tokenName(name) && sanitize.tokenValue(value)) css += name + ':' + value + ';';
      });
      // Shadow roots inherit custom properties from the surrounding page.
      // Block accidental matches when reopening a board on a different page.
      if (entry.root) used.forEach(function(name) {
        if (sanitize.tokenName(name) && !Object.prototype.hasOwnProperty.call(entry.tokens, name)) css += name + ':initial;';
      });
      if (css) base.push(entry.selector + '{' + css + '}');
    });
    var out = [theme.BASE_CSS, doc.fidelity === 'hifi' ? theme.HIFI_CSS : theme.WIREFRAME_CSS,
      '.agb{' + theme.tokenVars(doc.tokens || theme.DEFAULT_TOKENS) + '}', base.join('\n')];
    doc.breakpoints.forEach(function(bp, i) {
      if (i === 0 || !tiers[bp.id]) return;
      var cond = '(min-width: ' + (bp.minWidth || bp.width) + 'px)';
      out.push((query === 'media' ? '@media ' : '@container board ') + cond + '{' + tiers[bp.id].join('\n') + '}');
    });
    return out.join('\n');
  }

  // renderDoc is the board being rendered, for instances to find their
  // masters. ctx is set inside an instance: nodes there carry data-m (the
  // master's id) instead of data-b, so a click selects the instance.
  var renderDoc = null;
  var exportClasses = null;
  function isPlaceholderEntry(item) {
    return / kept in the original$/.test(item.reason);
  }

  function lockedPlaceholder(doc, id) {
    return doc && doc.redesign && (doc.redesign.unresolved || []).some(function(item) {
      return item.id === id && isPlaceholderEntry(item);
    });
  }

  function canvasEntries(meta) {
    return (meta && meta.unresolved || []).filter(function(item) { return isPlaceholderEntry(item) && /^canvas\b/.test(item.reason); });
  }
  function isCanvasNode(doc, id) {
    return canvasEntries(doc && doc.redesign).some(function(item) { return item.id === id; });
  }

  function renderNode(n, ids, ctx) {
    var el;
    if (ctx && ctx.overrides && typeof ctx.overrides[n.id] === 'string') n = Object.assign({}, n, { text: ctx.overrides[n.id] });
    if (n.kind === 'frame') {
      var tag = typeof n.tag === 'string' && (model.SEMANTIC.test(n.tag) || n.tag === 'form') ? n.tag : 'div';
      el = stencils.h(tag, n.boxed ? 'boxed' : '');
      var href = tag === 'a' && sanitize.safeHref(n.href);
      if (href) el.setAttribute('href', href);
      // Never let page classes collide with the board's own controls.
      if (renderForExport && tag === 'span' && n.richClass) {
        if (!exportClasses) exportClasses = sanitize.pageClasses(renderDoc);
        el.className = sanitize.richClasses(n.richClass, exportClasses);
      }
      if (tag === 'button') el.type = 'button';
      var attrs = model.semanticAttrs(n.attrs);
      Object.keys(attrs).forEach(function(k) { el.setAttribute(k, attrs[k]); });
      n.children.forEach(function(c) { el.appendChild(renderNode(c, ids, ctx)); });
    } else if (n.kind === 'instance') {
      el = stencils.h('div', 's-instance');
      var comp = renderDoc && renderDoc.components && renderDoc.components[n.ref];
      var stack = ctx && ctx.stack || [];
      if (!comp || stack.indexOf(n.ref) >= 0 || stack.length > 8) {
        el.appendChild(stencils.placeholderBox(stencils.h('div', 's-missing'), comp ? 'Component inside itself' : 'Missing component'));
      } else {
        el.appendChild(renderNode(comp.root, null, { stack: stack.concat(n.ref), overrides: n.overrides || {} }));
      }
    } else if (n.kind === 'stencil') {
      el = stencils.STENCILS[n.stencil].render(n);
    } else if (n.kind === 'image' && n.src && sanitize.ASSET_RE.test(n.src)) {
      // The export refers to the file beside it; the editor shows the bytes
      // fetched over the control socket (no HTTP route serves project files).
      var url = renderForExport ? n.src : requests.assetURL(n.src);
      if (url) {
        el = document.createElement('img');
        el.className = 's-img';
        el.setAttribute('src', url);
        el.setAttribute('alt', n.text || '');
      } else {
        el = stencils.placeholderBox(stencils.h('div', ''), 'Loading image…');
      }
    } else if (n.kind === 'image' && model.snapshotImage(n.snapshotSrc)) {
      el = document.createElement('img');
      el.alt = n.text || '';
      el.src = model.snapshotImage(n.snapshotSrc);
    } else if (n.kind === 'image') {
      if (lockedPlaceholder(renderDoc, n.id)) {
        el = stencils.h('div', 'snapshot-placeholder');
        if (isCanvasNode(renderDoc, n.id)) {
          el.className += ' snapshot-canvas';
          el.appendChild(stencils.h('span', '', 'Canvas'));
        }
        el.title = n.text;
        el.setAttribute('aria-label', n.text);
      } else el = stencils.placeholderBox(stencils.h('div', ''), n.text || 'Image');
    } else if (n.kind === 'html') {
      el = stencils.h('div', 's-html');
      el.appendChild(sanitize.sanitizeHTML(n.html).fragment);
    } else {
      el = stencils.h(n.inline ? 'span' : 'div', '', n.text || '');
    }
    if (n.staticNode) el.setAttribute('data-static', '');
    el.setAttribute(ctx ? 'data-m' : 'data-b', n.id);
    el.setAttribute('data-k', n.kind);
    if (ids && !ctx) ids[n.id] = el;
    if (n.link) {
      // A prototype link: in the export an anchor to the page's section
      // (CSS :target shows it, no script); in the editor, Play follows it.
      if (renderForExport) {
        var a = document.createElement('a');
        a.className = 'agb-link';
        a.setAttribute('href', '#page-' + n.link);
        a.appendChild(el);
        return a;
      }
      el.setAttribute('data-link', n.link);
    }
    return el;
  }

  // render builds the board DOM: a <style> and the .agb root. Returns the
  // root element and a map from node id to element.
  var renderForExport = false;
  function render(doc, query, tree) {
    var ids = {};
    renderForExport = query === 'media' || query === 'export';
    renderDoc = doc;
    var root;
    try { root = renderNode(tree || doc.root, ids); } finally { renderForExport = false; renderDoc = null; exportClasses = null; }
    root.classList.add('agb', doc.fidelity === 'hifi' ? 'hifi' : 'wf');
    var style = document.createElement('style');
    style.textContent = compileCSS(doc, query, query === 'container');
    return { root: root, style: style, ids: ids };
  }

  function escapeHTML(s) {
    return String(s).replace(/[&<>"']/g, function(c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // toHTML is the static page saved next to the board: real CSS with
  // container-query breakpoints on .agb-stage. It is what the AI builds from.
  function toHTML(doc) {
    var r = render(doc, 'export');
    var pages = model.pageList(doc);
    var body = r.root.outerHTML;
    var css = r.style.textContent;
    if (pages.length > 1) {
      // Each page is a section; a prototype link (#page-<id>) shows its
      // page with :target, and the first page shows when none is targeted.
      body = '<div class="agb-pages">\n' + pages.map(function(pg) {
        return '<section class="agb-page" id="page-' + pg.id + '">' + render(doc, 'export', pg.root).root.outerHTML + '</section>';
      }).join('\n') + '\n</div>';
      css += '\n' + PAGES_CSS;
    }
    body = '<div class="agb-stage">' + body + '</div>';
    css += '\n' + STAGE_CSS;
    return '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      '<title>' + escapeHTML(doc.name) + '</title>\n' +
      '<!-- agnt board (' + doc.fidelity + '). Source: the .json file of the same name. -->\n' +
      '<style>\nbody{margin:0}\n' + css + '\n</style>\n</head>\n<body>\n' +
      body + '\n</body>\n</html>\n';
  }
  var STAGE_CSS = '.agb-stage{container-type:inline-size;container-name:board}';
  var PAGES_CSS = '.agb-page{display:none}.agb-page:first-child,.agb-page:target{display:block}' +
    '.agb-pages:has(.agb-page:target) .agb-page:first-child:not(:target){display:none}' +
    'a.agb-link{display:contents;color:inherit;text-decoration:none}';

  // describe is the plain-words digest sent to the AI with the board.
  function describe(doc) {
    var pages = model.pageList(doc);
    var comps = Object.keys(doc.components || {});
    if (pages.length === 1 && !comps.length) return describeTree(doc, doc.root, '');
    var out = [];
    pages.forEach(function(pg) { out.push('Page "' + pg.name + '" (#page-' + pg.id + '):'); out.push(describeTree(doc, pg.root, '  ')); });
    comps.forEach(function(k) { out.push('Component "' + doc.components[k].name + '" (reused by every ◆ instance):'); out.push(describeTree(doc, doc.components[k].root, '  ')); });
    return out.join('\n');
  }
  function describeTree(doc, root, indent) {
    var out = [];
    model.walk(root, function(n, parent, depth) {
      var pad = indent + new Array(depth + 1).join('  ');
      var label;
      if (n.kind === 'frame') {
        var s = n.style || {};
        var layout = s.display === 'grid' ? 'grid ' + (s.gridTemplateColumns || '') :
          s.display === 'flex' ? (s.flexDirection === 'row' ? 'row' : 'stack') : 'block';
        label = (n.name || n.tag || 'Frame') + ' [' + layout.trim() + ']';
        Object.keys(n.at || {}).forEach(function(bp) {
          if (n.at[bp].gridTemplateColumns) label += ' (' + bp + ': ' + n.at[bp].gridTemplateColumns + ')';
        });
      } else if (n.kind === 'stencil') {
        label = stencils.STENCILS[n.stencil].label + (n.text ? ' "' + n.text + '"' : '');
      } else if (n.kind === 'html') {
        label = 'HTML block (' + (n.html || '').length + ' characters)';
      } else if (n.kind === 'instance') {
        var c = doc.components && doc.components[n.ref];
        label = '◆ ' + (c ? c.name : n.ref) + (n.overrides ? ' with text ' + Object.keys(n.overrides).map(function(k) { return '"' + n.overrides[k] + '"'; }).join(', ') : '');
      } else {
        label = n.kind + (n.text ? ' "' + n.text + '"' : '');
      }
      if (n.style && n.style.gridColumn) label += ' span ' + n.style.gridColumn;
      if (n.link) label += ' → links to page "' + model.pageName(doc, n.link) + '"';
      out.push(pad + '- ' + label);
    });
    return out.join('\n');
  }

  function slugify(name) {
    var s = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    return s || 'board';
  }

  return {
    declarations: declarations,
    compileCSS: compileCSS,
    isPlaceholderEntry: isPlaceholderEntry,
    lockedPlaceholder: lockedPlaceholder,
    canvasEntries: canvasEntries,
    isCanvasNode: isCanvasNode,
    render: render,
    escapeHTML: escapeHTML,
    toHTML: toHTML,
    describe: describe,
    slugify: slugify
  };
});
