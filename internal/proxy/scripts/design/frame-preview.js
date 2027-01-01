// The page's frame around an alternative, drawn to scale in the panel.
window.__devtool_part('design/frame-preview', [
  'design/design-state', 'design/element-context', 'design/swap'
], function(
  designState, elementContext, swap
) {
  'use strict';

  var pageDom = window.__devtool_page;
  function getUtils() { return window.__devtool_utils; }

  // ── Faithful previews ──────────────────────────────────────────────────────
  // buildPreviewDoc renders an alternative inside a copy of the target's own
  // wrapper chain: each ancestor keeps its tag, classes and attributes (so
  // `.cards .card .num` still matches) with its box neutralised, and the
  // target keeps its tag, classes, attributes and inline style at its measured
  // width. <html>/<body> attributes carry over (class="dark", data-theme).
  var PREVIEW_STRIP = 'display:block;margin:0;padding:0;border:0;width:auto;height:auto;min-width:0;' +
    'min-height:0;max-width:none;max-height:none;position:static;transform:none;overflow:visible;box-shadow:none';

  function escAttr(v) {
    return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  }

  function attrString(el, skipStyle) {
    var os = window.__devtool_override_store;
    var oidAttr = os && os.OID_ATTR;
    var out = '';
    for (var i = 0; i < el.attributes.length; i++) {
      var a = el.attributes[i];
      var nm = a.name.toLowerCase();
      if (nm === 'style' && skipStyle) continue;
      if (nm === oidAttr || nm === swap.SWAP_ATTR || nm.indexOf('on') === 0) continue;
      out += ' ' + a.name + '="' + escAttr(getUtils().exportAttrValue(el, a)) + '"';
    }
    return out;
  }

  function openTag(el, style, keepOwnStyle) {
    var own = keepOwnStyle ? (el.getAttribute('style') || '') : '';
    own = own.replace(/(^|;)\s*display\s*:\s*none\s*!important\s*;?/gi, '$1');
    var st = [own, style].filter(Boolean).join(';');
    return '<' + el.tagName.toLowerCase() + attrString(el, true) + (st ? ' style="' + escAttr(st) + '"' : '') + '>';
  }

  // widthOverride: the slot width to render at when the target itself is
  // hidden (the compare scrubber shows the original over the swapped option).
  function buildPreviewDoc(index, pad, widthOverride) {
    var altHTML = designState.state.alternatives[index] != null ? designState.state.alternatives[index] : '';
    var meta = designState.state.altMeta && designState.state.altMeta[index];
    var altStyle = (meta && meta.style) || '';
    var t = elementContext.resolveTarget();
    var bg = '#fff', fg = '';
    try {
      var bodyCS = pageDom.computed(pageDom.body());
      var htmlCS = pageDom.computed(pageDom.html());
      var opaque = function (c) { return c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent'; };
      if (opaque(bodyCS.backgroundColor)) bg = bodyCS.backgroundColor;
      else if (opaque(htmlCS.backgroundColor)) bg = htmlCS.backgroundColor;
      fg = bodyCS.color || '';
    } catch (e) { /* defaults */ }
    var inner = altHTML, w = 0, h = 0;
    if (t) {
      var r = t.getBoundingClientRect();
      w = Math.round(widthOverride || r.width) || t.offsetWidth || 0;
      h = Math.round(r.height) || t.offsetHeight || 0;
      if (!h && index === 0 && designState.state.origGeom) h = designState.state.origGeom.height || 0;
      var chain = [];
      var a = t.parentElement;
      while (a && a !== pageDom.body() && a !== pageDom.html() && chain.length < 8) {
        chain.unshift(a);
        a = a.parentElement;
      }
      var open = '', close = '';
      for (var i = 0; i < chain.length; i++) {
        open += openTag(chain[i], PREVIEW_STRIP, false);
        close = '</' + chain[i].tagName.toLowerCase() + '>' + close;
      }
      var own = altStyle + ';box-sizing:border-box;margin:0' + (w ? ';width:' + w + 'px;max-width:none' : '');
      inner = open + openTag(t, own, true) + altHTML + '</' + t.tagName.toLowerCase() + '>' + close;
    } else if (altStyle) {
      inner = '<div style="' + escAttr(altStyle) + '">' + altHTML + '</div>';
    }
    var html = '<!doctype html><html' + attrString(pageDom.html(), false) + '><head><meta charset="utf-8">' +
      elementContext.collectPageCSS() +
      '<style>html,body{margin:0;background:' + bg + (fg ? ';color:' + fg : '') + '}body{padding:' + (pad || 0) + 'px;overflow:hidden;min-height:0}</style>' +
      '</head><body' + (pageDom.body() ? attrString(pageDom.body(), true) : '') + '>' + inner + '</body></html>';
    var pw = w ? w + 2 * (pad || 0) : 0;
    var ph = h ? h + 2 * (pad || 0) : 0;
    return { html: html, width: pw, height: ph };
  }

  // renderFrame puts a preview document in an <iframe srcdoc>: true isolation
  // from React/HMR, with the site's own stylesheets.
  function renderFrame(doc, scale) {
    var f = document.createElement('iframe');
    f.className = 'frender';
    f.setAttribute('sandbox', 'allow-same-origin');
    f.setAttribute('title', 'Design preview');
    f.style.width = doc.width ? doc.width + 'px' : '100%';
    f.style.height = doc.height ? doc.height + 'px' : '160px';
    if (scale && scale !== 1) f.style.transform = 'scale(' + scale + ')';
    // Size the frame to what it really renders: an option taller than the
    // original must not be cropped to the original's height.
    f.addEventListener('load', function () {
      try {
        var h = f.contentDocument && f.contentDocument.documentElement.scrollHeight;
        if (!(h > 0)) return;
        f.style.height = h + 'px';
        var stage = f.parentNode;
        if (stage && stage.classList && stage.classList.contains('stage')) stage.style.height = Math.round(h * (scale || 1)) + 'px';
      } catch (e) { /* frame not readable: keep the measured height */ }
    });
    f.srcdoc = doc.html;
    return f;
  }

  return {
    openTag: openTag,
    buildPreviewDoc: buildPreviewDoc,
    renderFrame: renderFrame
  };
});
