// The fonts a page really shows.
window.__devtool_part('design-lib/page-fonts', [
  'design-lib/element-facts', 'design-lib/component-kind'
], function(
  elementFacts, componentKind
) {
  'use strict';

  function pageDom() { return window.__devtool_page; }

    //
  // The computed font-family is what the CSS asks for. Which of its families
  // this browser draws is measured: naming a family the browser has changes the
  // width of a probe text set over a generic one.

  var FONT_PROBE = 'mmmMMMwwwlliI10 Rag';
  var GENERIC_FONT = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|math|emoji|fangsong|inherit|initial|unset)$/i;

  function fontList(list) {
    var out = [];
    String(list || '').replace(/"([^"]*)"|'([^']*)'|([^,"']+)/g, function(m, d, s, bare) {
      var n = (d !== undefined ? d : s !== undefined ? s : bare).trim();
      if (n) out.push(n.slice(0, 60));
      return m;
    });
    return out;
  }

  // fontReader answers, for a computed style, {asked, drawn, how, missing}:
  // the first family declared, the one drawn, and the families asked for before
  // it that are not there. how is "measured", "generic" (the list ran down to
  // a generic family), "default" (it ran out) or "unknown": no canvas, or a face
  // is not loaded, which is not a fallback.
  function fontReader(doc) {
    var cache = Object.create(null), ctx;

    function width(font) {
      if (ctx === undefined) {
        try { ctx = doc.createElement('canvas').getContext('2d') || null; } catch (e) { ctx = null; }
      }
      if (!ctx || !ctx.measureText) return null;
      ctx.font = font;
      return ctx.measureText(FONT_PROBE).width;
    }

    // pending: a face of this name is not loaded. Measuring with it would make
    // the browser fetch it. A family with a failed face is a fallback, not pending.
    function pending(name, font) {
      var waits = false, failed = false, loaded = false;
      if (!doc.fonts || !doc.fonts.forEach) return false;
      doc.fonts.forEach(function(f) {
        if (String(f.family).replace(/["']/g, '').toLowerCase() !== name.toLowerCase()) return;
        if (f.status === 'error') failed = true;
        else if (f.status === 'loaded') loaded = true;
        else waits = true;
      });
      if (!waits || failed) return false;
      if (!loaded || !doc.fonts.check) return true;
      try { return !doc.fonts.check(font, FONT_PROBE); } catch (e) { return true; }
    }

    // null: cannot tell.
    function has(name, pre) {
      var key = 'H|' + pre + name;
      if (key in cache) return cache[key];
      var q = '"' + name.replace(/["\\]/g, '') + '"';
      if (pending(name, pre + q)) return (cache[key] = null);
      var mono = width(pre + 'monospace'), v = null;
      if (mono !== null) {
        v = width(pre + q + ', monospace') !== mono || width(pre + q + ', serif') !== width(pre + 'serif');
      }
      return (cache[key] = v);
    }

    return function(cs) {
      var pre = (cs.fontStyle === 'italic' ? 'italic' : 'normal') + ' ' + (cs.fontWeight || '400') + ' 72px ';
      var key = 'R|' + pre + cs.fontFamily;
      if (cache[key]) return cache[key];
      var list = fontList(cs.fontFamily), missing = [], drawn = '', how = '';
      for (var i = 0; i < list.length && !how; i++) {
        if (GENERIC_FONT.test(list[i])) { drawn = list[i].toLowerCase(); how = 'generic'; break; }
        var v = has(list[i], pre);
        if (v === null) { how = 'unknown'; missing = []; }
        else if (v) { drawn = list[i]; how = 'measured'; }
        else missing.push(list[i]);
      }
      if (!how) how = list.length ? 'default' : 'unknown';
      return (cache[key] = { asked: list[0] || '', drawn: drawn, how: how, missing: missing.slice(0, 8) });
    };
  }

  // familyAt answers the family fingerprint of the recorded component that
  // holds the element sel names: the element itself or its closest ancestor
  // that reads as a component of one of the known families (extract()'s for
  // this page), fingerprinted as extract() does. null when none does.
  function familyAt(sel, known) {
    var pd = pageDom();
    var el = sel ? pd.query(sel) : null;
    if (!el) return null;
    var win = pd.win();
    var vw = win.innerWidth || 1280, vh = win.innerHeight || 800;
    var want = {};
    (known || []).forEach(function(f) { want[f] = true; });
    for (; el && el.nodeType === 1; el = el.parentElement) {
      var cs;
      try { cs = pd.computed(el); } catch (e) { continue; }
      var kind = componentKind.kindOf(el, cs, el.getBoundingClientRect(), vw, vh, {});
      if (!kind) continue;
      var fam = elementFacts.fnv(kind + '|' + componentKind.structure(el, kind, cs));
      if (want[fam]) return fam;
    }
    return null;
  }

  return {
    fontReader: fontReader,
    familyAt: familyAt
  };
});
