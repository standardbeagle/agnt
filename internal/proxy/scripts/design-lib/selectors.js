// Selectors that find an element again, and the source it came from.
window.__devtool_part('design-lib/selectors', [
  'design-lib/shared', 'design-lib/spacing'
], function(
  shared, spacing
) {
  'use strict';

  function pageDom() { return window.__devtool_page; }

  
  function selectorOf(el, truncated) {
    try {
      var s = window.__devtool_utils.generateSelector(el) || '';
      if (s.length > 300) {
        if (truncated) truncated.push('selectors');
        return s.slice(0, 300);
      }
      return s;
    } catch (e) { return ''; }
  }

  // idsInCSS collects the ids the page's own rules name.
  function idsInCSS(rules, out) {
    for (var i = 0; i < (rules ? rules.length : 0); i++) {
      if (rules[i].selectorText) rules[i].selectorText.replace(/#((?:[\w-]|\\.)+)/g, function(all, id) { out[id] = true; return all; });
      if (rules[i].cssRules) idsInCSS(rules[i].cssRules, out);
    }
    return out;
  }

  // structuralSelector builds a selector from positions, starting at an id the
  // page's CSS names. Other ids, test ids and accessible names can be a
  // person's ("#row-jane-doe") on a page behind a sign-in. " >>> " enters a shadow root or a
  // same-origin frame; resolve follows it.
  function structuralSelector(el, truncated) {
    var pd = pageDom(), utils = window.__devtool_utils;
    var root = el.getRootNode ? el.getRootNode() : el.ownerDocument;
    var parts = [];
    for (var cur = el, i = 0; cur && cur.nodeType === 1 && i < 64; cur = cur.parentElement, i++) {
      var anchor = '';
      if (typeof cur.id === 'string' && cur.id && shared.styledIds[spacing.cssIdent(cur.id)] && !utils.isGeneratedId(cur.id)) anchor = '#' + spacing.cssIdent(cur.id);
      if (anchor) {
        var hits = [];
        try { hits = root.querySelectorAll(anchor); } catch (e) { hits = []; }
        if (hits.length === 1) { parts.unshift(anchor); break; }
      }
      var n = 1, same = false;
      for (var s = cur.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === cur.localName) n++;
      for (var f = cur.nextElementSibling; f && !same; f = f.nextElementSibling) same = f.localName === cur.localName;
      parts.unshift(spacing.cssIdent(cur.localName) + (n > 1 || same ? ':nth-of-type(' + n + ')' : ''));
    }
    var sel = parts.join(' > '), host = null;
    if (root && root.nodeType === 11) host = root.host;
    else {
      try { var v = el.ownerDocument.defaultView; host = v && v !== pd.win() ? v.frameElement : null; } catch (e) { host = null; }
    }
    if (host) sel = structuralSelector(host) + ' >>> ' + sel;
    if (sel.length > 300 && truncated) { truncated.push('selectors'); return sel.slice(0, 300); }
    return sel;
  }

  // resolve finds the page element a library selector names, or null.
  function resolve(sel) {
    var pd = pageDom(), root = pd.doc(), el = null;
    var parts = String(sel).split(' >>> ');
    for (var i = 0; i < parts.length; i++) {
      el = pd.query(parts[i], root);
      if (!el) return null;
      try { root = el.shadowRoot || el.contentDocument; } catch (e) { root = null; }
      if (!root && i < parts.length - 1) return null;
    }
    return el;
  }

  // ownSource is the end of a source path: its start names the computer's user.
  function ownSource(src) {
    return src.replace(/\\/g, '/').replace(/^.*?\/(?:home|Users)\/[^\/]+\//, '').split('/').slice(-4).join('/').slice(-200);
  }

  // ownerOf names the framework component that drew el, and its source file
  // where the framework says: React's fiber, Vue 2's __vue__, or a custom
  // element's tag. null when unknown; never a guess from class names.
  function ownerOf(el) {
    // A name a person wrote: a minifier's one or two letters is not one.
    var readable = function(n) { return typeof n === 'string' && n.length > 2 && n.length <= 80; };
    var r = null;
    try { r = window.__devtool_react_component.detect(el); } catch (e) { r = null; }
    if (r) {
      if (!readable(r.componentName)) return null;
      var src = r.source && r.source.fileName ? String(r.source.fileName) + (r.source.lineNumber ? ':' + r.source.lineNumber : '') : '';
      return { name: r.componentName, src: ownSource(src) };
    }
    for (var cur = el, i = 0; cur && i < 256; i++) {
      if (cur.nodeType === 11) { cur = cur.host; continue; }
      if (cur.__vue__) {
        var o = cur.__vue__.$options;
        return o && readable(o.name) ? { name: o.name, src: '' } : null;
      }
      if (cur.localName && cur.localName.indexOf('-') !== -1) return { name: cur.localName.slice(0, 80), src: '' };
      cur = cur.parentNode;
    }
    return null;
  }

  return {
    selectorOf: selectorOf,
    idsInCSS: idsInCSS,
    structuralSelector: structuralSelector,
    resolve: resolve,
    ownerOf: ownerOf
  };
});
