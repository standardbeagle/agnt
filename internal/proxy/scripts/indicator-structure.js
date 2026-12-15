// Floating Indicator — the Page structure view (Tools → Page structure, or
// More → Structure). The content frame's page-structure.js analyses the page
// and draws on it; this module is the panel side: the outline of container
// boxes with their tags, the problem list, hover/select outlining on the
// page, the Show on page toggle with its legend, and Send to AI. Shares
// symbols with the other indicator-* modules via
// window.__devtool_indicator_internal; indicator.js calls
// I.renderStructureTab from switchTab.

(function() {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var TOKENS = I.TOKENS;
  var actions = I.actions;

  var view = {
    result: null,
    selected: null,
    showing: false,
    expanded: {},
    container: null
  };

  // pageApi: the page-structure module in the frame that holds the page.
  function pageApi() {
    try {
      var w = I.targetWindow ? I.targetWindow() : window;
      if (w && w.__devtool_page_structure) return w.__devtool_page_structure;
    } catch (e) { /* cross-origin content frame */ }
    return null;
  }

  // textApi: the same module's pure formatters, in this (shell) frame.
  function textApi() { return window.__devtool_page_structure || pageApi(); }

  function kinds() {
    var api = textApi();
    return (api && api.kinds) || [];
  }

  function kindColor(kind) {
    var ks = kinds();
    if (kind === 'clip') kind = 'scroll';
    for (var i = 0; i < ks.length; i++) if (ks[i].kind === kind) return ks[i].color;
    return TOKENS.colors.textMuted;
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function injectStyles(container) {
    var root = container.getRootNode ? container.getRootNode() : document;
    var inShadow = !!(root && root.nodeType === 11);
    if ((inShadow ? root : document).querySelector('#__devtool-structure-style')) return;
    var host = inShadow ? root : (document.head || document.body);
    var c = TOKENS.colors;
    var KF = (window.__devtoolTokens && window.__devtoolTokens.font) || { sans: 'system-ui, sans-serif', mono: 'ui-monospace, monospace' };
    var hover = 'color-mix(in srgb, ' + c.text + ' 7%, transparent)';
    var tint = 'color-mix(in srgb, ' + c.primary + ' 14%, transparent)';
    var style = document.createElement('style');
    style.id = '__devtool-structure-style';
    style.textContent = [
      '.__devtool-ps { display: flex; flex-direction: column; gap: 12px; font-family: ' + KF.sans + '; color: ' + c.text + '; }',
      // Title, actions and legend stay in view while the outline scrolls
      // under them. The tab content is the scroller and pads by 16px; sticky
      // offsets count from inside that padding, so -16px pins the bar to the
      // scroller's edge and nothing shows through above it.
      '.__devtool-ps-top { position: sticky; top: -16px; z-index: 1; display: flex; flex-direction: column; gap: 10px;',
      '  margin: -16px -16px 0; padding: 16px 16px 12px; background: ' + c.surface + '; border-bottom: 1px solid ' + c.border + '; }',
      '.__devtool-ps-head { display: flex; flex-direction: column; gap: 2px; }',
      '.__devtool-ps-title { font: 650 15px/20px ' + KF.sans + '; letter-spacing: -0.01em; margin: 0; }',
      '.__devtool-ps-summary { font-size: 13px; line-height: 18px; color: ' + c.textMuted + '; font-variant-numeric: tabular-nums; }',
      '.__devtool-ps-capped { color: ' + c.warning + '; font-weight: 600; }',
      '.__devtool-ps-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }',
      '.__devtool-ps-btn { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 11px; border-radius: 8px;',
      '  border: 1px solid ' + c.border + '; background: transparent; color: ' + c.text + '; font: 550 13px/1 ' + KF.sans + '; cursor: pointer; }',
      '.__devtool-ps-btn:hover { background: ' + hover + '; }',
      '.__devtool-ps-btn[aria-pressed="true"] { background: ' + tint + '; border-color: ' + c.primary + '; color: ' + c.primary + '; }',
      '.__devtool-ps-btn.__devtool-ps-primary { background: ' + c.primary + '; border-color: ' + c.primary + '; color: ' + c.textInverse + '; }',
      '.__devtool-ps-btn.__devtool-ps-primary:hover { filter: brightness(1.08); }',
      '.__devtool-ps-btn:focus-visible, .__devtool-ps-row:focus-visible, .__devtool-ps-problem:focus-visible { outline: 2px solid ' + c.primary + '; outline-offset: 1px; }',
      '.__devtool-ps-legend { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; color: ' + c.textMuted + '; }',
      '.__devtool-ps-legend[hidden] { display: none; }',
      '.__devtool-ps-legend span { display: inline-flex; align-items: center; gap: 5px; }',
      '.__devtool-ps-legend i { width: 12px; height: 12px; border-radius: 3px; border: 2px solid currentColor; box-sizing: border-box; }',
      '.__devtool-ps-section { font: 600 12px/16px ' + KF.sans + '; text-transform: uppercase; letter-spacing: 0.04em; color: ' + c.textMuted + '; margin: 2px 0 0; }',
      '.__devtool-ps-problems { display: flex; flex-direction: column; gap: 4px; }',
      '.__devtool-ps-problem { display: flex; gap: 8px; align-items: baseline; text-align: left; width: 100%; padding: 7px 9px; border-radius: 8px; cursor: pointer;',
      '  border: 1px solid color-mix(in srgb, ' + c.error + ' 30%, transparent); background: color-mix(in srgb, ' + c.error + ' 7%, transparent);',
      '  color: ' + c.text + '; font: 13px/18px ' + KF.sans + '; }',
      '.__devtool-ps-problem:hover { background: color-mix(in srgb, ' + c.error + ' 12%, transparent); }',
      '.__devtool-ps-problem b { color: ' + c.error + '; font-weight: 650; white-space: nowrap; }',
      '.__devtool-ps-problem code { font: 12px/18px ' + KF.mono + '; overflow-wrap: anywhere; }',
      '.__devtool-ps-tree { display: flex; flex-direction: column; border: 1px solid ' + c.border + '; border-radius: 10px; padding: 4px; }',
      '.__devtool-ps-row { position: relative; display: flex; flex-direction: column; gap: 3px; padding: 5px 8px 6px; border-radius: 7px; cursor: pointer; outline: none; }',
      '.__devtool-ps-row:hover { background: ' + hover + '; }',
      '.__devtool-ps-row[aria-selected="true"] { background: ' + tint + '; box-shadow: inset 2px 0 0 ' + c.primary + '; }',
      '.__devtool-ps-row[data-problem="true"] .__devtool-ps-label { color: ' + c.error + '; }',
      '.__devtool-ps-line { display: flex; align-items: center; gap: 6px; min-width: 0; }',
      '.__devtool-ps-twisty { flex: 0 0 18px; width: 18px; height: 18px; padding: 0; border: none; background: transparent; color: ' + c.textMuted + '; cursor: pointer;',
      '  display: inline-flex; align-items: center; justify-content: center; border-radius: 4px; font-size: 10px; }',
      '.__devtool-ps-twisty:hover { background: ' + hover + '; color: ' + c.text + '; }',
      '.__devtool-ps-twisty[data-leaf="true"] { visibility: hidden; }',
      '.__devtool-ps-swatch { flex: 0 0 8px; width: 8px; height: 8px; border-radius: 2px; }',
      '.__devtool-ps-label { font: 550 13px/18px ' + KF.mono + '; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }',
      '.__devtool-ps-size { font-size: 12px; color: ' + c.textMuted + '; white-space: nowrap; font-variant-numeric: tabular-nums; }',
      '.__devtool-ps-wrappers { font-size: 11px; color: ' + c.textMuted + '; white-space: nowrap; opacity: 0.8; }',
      '.__devtool-ps-tags { display: flex; flex-wrap: wrap; gap: 4px; padding-left: 24px; }',
      '.__devtool-ps-tag { display: inline-flex; align-items: center; max-width: 100%; padding: 1px 7px; border-radius: 999px; font: 550 12px/18px ' + KF.sans + ';',
      '  overflow-wrap: anywhere; }',
      '.__devtool-ps-detail { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: 10px; border: 1px solid ' + c.border + ';',
      '  background: color-mix(in srgb, ' + c.text + ' 3%, transparent); font-size: 13px; line-height: 18px; }',
      '.__devtool-ps-detail[hidden] { display: none; }',
      '.__devtool-ps-detail code { font: 12px/18px ' + KF.mono + '; overflow-wrap: anywhere; }',
      '.__devtool-ps-detail ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 3px; }',
      '.__devtool-ps-detail .__devtool-ps-fix { color: ' + c.textMuted + '; }',
      '.__devtool-ps-empty { color: ' + c.textMuted + '; font-size: 13px; }'
    ].join('\n');
    host.appendChild(style);
  }

  // ---------------------------------------------------------------------------
  // Tags
  // ---------------------------------------------------------------------------
  function tagText(t) {
    if (t.kind === 'positioned') return t.label;
    if (t.kind === 'layout') return t.brief || t.label;
    if (t.kind === 'containing-block') return t.label + ' · ' + t.cause;
    return t.label + ' · ' + t.cause;
  }

  function tagTitle(t) {
    if (t.kind === 'layout') return t.label + ' container (' + t.cause + ')';
    return t.label + ' (because ' + t.cause + ')';
  }

  function pill(text, color, title, kind) {
    var p = el('span', '__devtool-ps-tag', text);
    p.style.background = 'color-mix(in srgb, ' + color + ' 13%, transparent)';
    p.style.color = 'color-mix(in srgb, ' + color + ' 72%, ' + TOKENS.colors.text + ')';
    p.style.boxShadow = 'inset 0 0 0 1px color-mix(in srgb, ' + color + ' 35%, transparent)';
    if (title) p.title = title;
    if (kind) p.setAttribute('data-kind', kind);
    return p;
  }

  // ---------------------------------------------------------------------------
  // Tree
  // ---------------------------------------------------------------------------
  function interesting(n) {
    return n.problems.length > 0 || n.tags.some(function(t) { return t.kind !== 'layout'; });
  }

  // subtreeInteresting: does any descendant carry a context tag or problem?
  function markInteresting(n) {
    var any = false;
    n.children.forEach(function(ch) { if (markInteresting(ch)) any = true; });
    n._deep = any;
    return any || interesting(n);
  }

  function isExpanded(n, depth) {
    if (Object.prototype.hasOwnProperty.call(view.expanded, n.id)) return view.expanded[n.id];
    return depth < 1 || n._deep;
  }

  function findPath(root, id) {
    var path = [];
    (function walk(n) {
      path.push(n);
      if (n.id === id) return true;
      for (var i = 0; i < n.children.length; i++) if (walk(n.children[i])) return true;
      path.pop();
      return false;
    })(root);
    return path;
  }

  function findNode(root, id) {
    var p = root ? findPath(root, id) : [];
    return p.length && p[p.length - 1].id === id ? p[p.length - 1] : null;
  }

  function row(n, depth) {
    var r = el('div', '__devtool-ps-row');
    r.setAttribute('role', 'treeitem');
    r.setAttribute('tabindex', '0');
    r.setAttribute('aria-level', String(depth + 1));
    r.setAttribute('aria-selected', String(view.selected === n.id));
    r.setAttribute('data-id', n.id);
    r.setAttribute('data-selector', n.selector);
    r.style.marginLeft = (depth * 14) + 'px';
    var subjectProblems = n.problems.filter(function(p) { return p.role === 'subject'; });
    if (subjectProblems.length) r.setAttribute('data-problem', 'true');

    var line = el('div', '__devtool-ps-line');
    var tw = el('button', '__devtool-ps-twisty');
    tw.type = 'button';
    var open = isExpanded(n, depth);
    if (!n.children.length) tw.setAttribute('data-leaf', 'true');
    tw.textContent = open ? '▾' : '▸';
    tw.setAttribute('aria-label', (open ? 'Collapse ' : 'Expand ') + n.label);
    if (n.children.length) r.setAttribute('aria-expanded', String(open));
    tw.onclick = function(e) {
      e.stopPropagation();
      view.expanded[n.id] = !open;
      renderTree();
    };
    line.appendChild(tw);
    var sw = el('span', '__devtool-ps-swatch');
    sw.style.background = n.kind === 'box' ? TOKENS.colors.border : kindColor(n.kind);
    line.appendChild(sw);
    var label = el('span', '__devtool-ps-label', n.label);
    label.title = n.selector;
    line.appendChild(label);
    line.appendChild(el('span', '__devtool-ps-size', n.rect.width + '×' + n.rect.height));
    if (n.wrappers) line.appendChild(el('span', '__devtool-ps-wrappers', '+' + n.wrappers + ' wrapper' + (n.wrappers === 1 ? '' : 's')));
    if (!open && n.children.length) line.appendChild(el('span', '__devtool-ps-wrappers', n.children.length + ' inside'));
    r.appendChild(line);

    if (n.tags.length || n.problems.length) {
      var tags = el('div', '__devtool-ps-tags');
      subjectProblems.forEach(function(p) {
        tags.appendChild(pill('⚠ ' + p.label, kindColor('problem'), p.label + ' (see Problems)', 'problem'));
      });
      n.problems.filter(function(p) { return p.role === 'cause'; }).forEach(function(p) {
        tags.appendChild(pill('causes ' + p.label, kindColor('problem'), 'This box causes a ' + p.label, 'problem-cause'));
      });
      n.tags.forEach(function(t) { tags.appendChild(pill(tagText(t), kindColor(t.kind), tagTitle(t), t.kind)); });
      r.appendChild(tags);
    }

    var api = pageApi();
    r.onmouseenter = function() { if (api) api.highlight(n.id); };
    r.onmouseleave = function() { if (api) api.highlight(null); };
    r.onfocus = function() { if (api) api.highlight(n.id); };
    r.onblur = function() { if (api) api.highlight(null); };
    r.onclick = function() { selectNode(view.selected === n.id ? null : n.id); };
    r.onkeydown = function(e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectNode(view.selected === n.id ? null : n.id); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var rows = Array.prototype.slice.call(view.tree.querySelectorAll('.__devtool-ps-row'));
        var i = rows.indexOf(r) + (e.key === 'ArrowDown' ? 1 : -1);
        if (rows[i]) rows[i].focus();
      } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && n.children.length) {
        e.preventDefault();
        view.expanded[n.id] = e.key === 'ArrowRight';
        renderTree();
        var again = view.tree.querySelector('[data-id="' + n.id + '"]');
        if (again) again.focus();
      }
    };
    return r;
  }

  function renderTree() {
    if (!view.tree) return;
    view.tree.textContent = '';
    var r = view.result;
    if (!r || !r.root) { view.tree.appendChild(el('div', '__devtool-ps-empty', 'Nothing to show.')); return; }
    (function walk(n, depth) {
      view.tree.appendChild(row(n, depth));
      if (isExpanded(n, depth)) n.children.forEach(function(ch) { walk(ch, depth + 1); });
    })(r.root, 0);
  }

  function renderDetail() {
    if (!view.detail) return;
    view.detail.textContent = '';
    var r = view.result;
    var n = r && view.selected ? findNode(r.root, view.selected) : null;
    view.detail.hidden = !n;
    if (!n) return;
    var head = el('div');
    var strong = el('strong', null, n.label);
    head.appendChild(strong);
    head.appendChild(document.createTextNode(' · ' + n.rect.width + '×' + n.rect.height + ' at ' + n.rect.x + ', ' + n.rect.y));
    view.detail.appendChild(head);
    var sel = el('code', null, n.selector);
    view.detail.appendChild(sel);
    var ul = el('ul');
    n.tags.forEach(function(t) { ul.appendChild(el('li', null, tagTitle(t))); });
    ul.appendChild(el('li', null, 'stacking root: ' + n.stackingRootSelector));
    n.problems.forEach(function(p) {
      var f = r.problems[p.index];
      if (!f) return;
      var li = el('li', null, (p.role === 'cause' ? 'Causes ' : '') + f.label + ': ' + f.detail);
      if (p.role === 'subject' && f.fix) {
        li.appendChild(document.createElement('br'));
        li.appendChild(el('span', '__devtool-ps-fix', 'Fix: ' + f.fix));
      }
      ul.appendChild(li);
    });
    view.detail.appendChild(ul);
  }

  function selectNode(id) {
    view.selected = id;
    if (id && view.result) {
      // Open every ancestor so the selected entry is in the outline.
      findPath(view.result.root, id).slice(0, -1).forEach(function(n) { view.expanded[n.id] = true; });
    }
    var api = pageApi();
    if (api) api.select(id);
    renderTree();
    renderDetail();
    var again = id && view.tree && view.tree.querySelector('[data-id="' + id + '"]');
    if (again && again.scrollIntoView) {
      try { again.scrollIntoView({ block: 'nearest' }); } catch (e) { /* jsdom */ }
    }
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------
  function analyze() {
    var api = pageApi();
    if (!api) return { error: 'The page structure module is not loaded in this page.' };
    try { return api.analyze(); } catch (e) { return { error: String(e && e.message || e) }; }
  }

  function rescan() {
    view.result = analyze();
    if (view.result && view.result.root) markInteresting(view.result.root);
    if (view.selected && !(view.result.root && findNode(view.result.root, view.selected))) view.selected = null;
    paint();
  }

  function sendToAI() {
    var r = view.result;
    if (!r || r.error) return;
    var api = textApi();
    var text = api ? api.format(r, view.selected) : r.summary;
    var sel = view.selected ? findNode(r.root, view.selected) : null;
    actions.addAttachment('audit', {
      label: 'Page structure' + (sel ? ' · ' + sel.label : ''),
      summary: r.summary,
      auditType: 'pageStructure',
      result: {
        summary: r.summary,
        text: text,
        counts: r.counts,
        capped: r.capped,
        problems: r.problems.map(function(p) { return { check: p.check, severity: p.severity, selector: p.selector, cause: p.cause, cause_property: p.cause_property }; }),
        selected: sel ? { id: sel.id, selector: sel.selector, label: sel.label, tags: sel.tags, stackingRoot: sel.stackingRootSelector } : null
      }
    });
    if (I.switchTab) I.switchTab('compose');
  }

  function toggleShow(btn, legend) {
    view.showing = !view.showing;
    var api = pageApi();
    if (api) api.show(view.showing);
    btn.setAttribute('aria-pressed', String(view.showing));
    legend.hidden = !view.showing;
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  function paint() {
    var container = view.container;
    if (!container) return;
    container.textContent = '';
    var r = view.result;
    var wrap = el('div', '__devtool-ps');
    wrap.id = '__devtool-structure';

    var top = el('div', '__devtool-ps-top');
    var head = el('div', '__devtool-ps-head');
    head.appendChild(el('h3', '__devtool-ps-title', 'Page structure'));
    var summary = el('div', '__devtool-ps-summary');
    if (r && !r.error) {
      summary.textContent = r.summary + ' · ' + r.scanned + ' elements scanned';
      if (r.capped) {
        var cap = el('span', '__devtool-ps-capped', ' · capped: ' +
          (r.walkCapped ? 'scanned the first ' + r.limits.maxElements + ' elements' : 'showing the first ' + r.limits.maxNodes + ' boxes'));
        summary.appendChild(cap);
      }
    } else {
      summary.textContent = (r && r.error) || 'Analysing…';
    }
    head.appendChild(summary);
    top.appendChild(head);

    var bar = el('div', '__devtool-ps-actions');
    var rescanBtn = el('button', '__devtool-ps-btn', 'Rescan');
    rescanBtn.type = 'button';
    rescanBtn.title = 'Read the page again';
    rescanBtn.onclick = rescan;
    var showBtn = el('button', '__devtool-ps-btn __devtool-ps-show', 'Show on page');
    showBtn.type = 'button';
    showBtn.title = 'Draw every context box on the page, colour-coded';
    showBtn.setAttribute('aria-pressed', String(view.showing));
    var sendBtn = el('button', '__devtool-ps-btn __devtool-ps-primary __devtool-ps-send', 'Send to AI');
    sendBtn.type = 'button';
    sendBtn.title = 'Attach the structure (and the selected entry) to your message';
    sendBtn.onclick = sendToAI;
    bar.appendChild(rescanBtn);
    bar.appendChild(showBtn);
    bar.appendChild(sendBtn);
    top.appendChild(bar);

    var legend = el('div', '__devtool-ps-legend');
    legend.setAttribute('aria-label', 'Legend');
    kinds().forEach(function(k) {
      var item = el('span');
      item.style.color = k.color;
      item.appendChild(el('i'));
      var t = el('span', null, k.label);
      t.style.color = TOKENS.colors.textMuted;
      item.appendChild(t);
      legend.appendChild(item);
    });
    legend.hidden = !view.showing;
    showBtn.onclick = function() { toggleShow(showBtn, legend); };
    top.appendChild(legend);
    wrap.appendChild(top);

    if (r && !r.error) {
      if (r.problems.length) {
        wrap.appendChild(el('h4', '__devtool-ps-section', r.problems.length + (r.problems.length === 1 ? ' problem' : ' problems')));
        var list = el('div', '__devtool-ps-problems');
        r.problems.forEach(function(p) {
          var b = el('button', '__devtool-ps-problem');
          b.type = 'button';
          b.setAttribute('data-check', p.check);
          b.appendChild(el('b', null, p.label));
          var who = el('span');
          who.appendChild(el('code', null, p.check === 'overlap' ? p.cause + ' over ' + p.selector : p.selector));
          b.appendChild(who);
          b.title = p.detail;
          var target = p.node || p.causeNode;
          var api = pageApi();
          b.onmouseenter = function() { if (api && target) api.highlight(target); };
          b.onmouseleave = function() { if (api) api.highlight(null); };
          b.onclick = function() { if (target) selectNode(target); };
          list.appendChild(b);
        });
        wrap.appendChild(list);
      }
      view.detail = el('div', '__devtool-ps-detail');
      view.detail.hidden = true;
      wrap.appendChild(view.detail);
      wrap.appendChild(el('h4', '__devtool-ps-section', 'Outline'));
      view.tree = el('div', '__devtool-ps-tree');
      view.tree.setAttribute('role', 'tree');
      view.tree.setAttribute('aria-label', 'Page structure outline');
      wrap.appendChild(view.tree);
      renderTree();
      renderDetail();
    } else {
      view.tree = null;
      view.detail = null;
    }
    container.appendChild(wrap);
  }

  // renderStructureTab: switchTab('structure') renders here. The first open
  // (and a page that navigated since) analyses; otherwise the last outline
  // stays, with its expansion and selection, until Rescan.
  function renderStructureTab(container) {
    injectStyles(container);
    view.container = container;
    var url = '';
    try { url = String(I.targetWindow().location.href); } catch (e) { url = ''; }
    if (!view.result || view.result.error || view.url !== url) {
      view.url = url;
      view.expanded = {};
      view.selected = null;
      view.result = analyze();
      if (view.result && view.result.root) markInteresting(view.result.root);
    }
    paint();
  }

  // leaveStructureTab: the hover outline goes with the tab; Show on page and
  // the pinned selection stay until the user turns them off.
  function leaveStructureTab() {
    var api = pageApi();
    if (api) api.highlight(null);
  }

  I.renderStructureTab = renderStructureTab;
  I.leaveStructureTab = leaveStructureTab;
  I.structureView = view;
})();
