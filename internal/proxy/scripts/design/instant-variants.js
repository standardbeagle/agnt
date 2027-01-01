// Alternatives made in the browser, without the agent.
window.__devtool_part('design/instant-variants', [
  'design/design-state', 'design/page-scheme'
], function(
  designState, pageScheme
) {
  'use strict';

  var pageDom = window.__devtool_page;
  function getUtils() { return window.__devtool_utils; }

  // ── Instant variants ────────────────────────────────────────────────────────
  // buildInstantVariants offers options before the agent replies, built only
  // from the element's own content and the page's own tokens, so they cannot
  // clash. Content is kept verbatim (the same child nodes, re-arranged); only
  // layout and emphasis change.
  //   Metric/stat content (a label, a number, maybe a delta) gets up to three
  //   different decisions: Value first, Change first, Compact row.
  //   Anything else gets restyles: Compact, Spacious, Emphasis, Elevated.
  // Each variant is skipped when the page lacks the token it needs.
  // Returns [{html, style, note, name}].
  var VALUE_RE = /^[\s$€£¥₹+\-−]*\d[\d,.\s]*(?:[%kKmMbB]|ms|s)?$/;
  var DELTA_RE = /[%▲▼↑↓]|^[+\-−]\s*\d/;

  // metricParts recognises a stat card: direct children whose text is a
  // short label, a number, and optionally a delta / trend line.
  function metricParts(element) {
    var kids = Array.prototype.slice.call(element.children || []);
    if (kids.length < 2 || kids.length > 5) return null;
    var value = null, label = null, delta = null, rest = [];
    for (var i = 0; i < kids.length; i++) {
      var txt = (kids[i].textContent || '').trim();
      if (!txt || kids[i].children.length > 3) return null;
      if (!value && VALUE_RE.test(txt)) value = kids[i];
      else if (!delta && value && DELTA_RE.test(txt) && txt.length <= 48) delta = kids[i];
      else if (!label && !VALUE_RE.test(txt) && txt.length <= 40 && !DELTA_RE.test(txt)) label = kids[i];
      else rest.push(kids[i]);
    }
    if (!value || !label || rest.length > 1) return null;
    return { value: value, label: label, delta: delta, rest: rest };
  }

  // part re-serialises one child with extra inline style (classes kept, so
  // the page's own rules still style it).
  function part(el, extra) {
    if (!el) return '';
    var c = el.cloneNode(true);
    getUtils().redactPasswordValueAttrs(c, el);
    var os = window.__devtool_override_store;
    if (os && os.OID_ATTR) c.removeAttribute(os.OID_ATTR);
    if (extra) c.setAttribute('style', [(c.getAttribute('style') || ''), extra].filter(Boolean).join(';'));
    return c.outerHTML;
  }

  function pxSteps(list) {
    var seen = {}, vals = [];
    (list || []).forEach(function (v) {
      var n = parseFloat(v);
      if (/px$/.test(v) && n > 0 && !seen[n]) { seen[n] = true; vals.push(n); }
    });
    return vals.sort(function (a, b) { return a - b; });
  }

  function nearest(steps, want) {
    var best = null;
    for (var i = 0; i < steps.length; i++) {
      if (best === null || Math.abs(steps[i] - want) < Math.abs(best - want)) best = steps[i];
    }
    return best === null ? want : best;
  }

  function accentRef() {
    var acc = designState.state.roles && designState.state.roles.accent;
    if (!acc) return null;
    return { css: acc.cssVar ? 'var(' + acc.cssVar + ')' : acc.value, label: acc.cssVar || acc.value, color: pageScheme.parseColor(acc.value) };
  }

  // buildMetricVariants: the first options are different DECISIONS, each
  // answering one question, with the card's own label, value and change
  // (period included) kept verbatim:
  //   Value first  — magnitude: the number leads at its own size.
  //   Change first — the delta and its baseline lead, as a pill.
  //   Compact row  — scanning: one row, the change on a second line only if
  //                  it does not fit.
  // An option whose order of label / value / change matches the original's
  // is dropped (it would be the same card), and so is a duplicate shape.
  function buildMetricVariants(element, scheme, mp) {
    var out = [];
    var steps = pxSteps(scheme.spacing);
    var sizes = pxSteps(scheme.fontSizes);
    var radii = pxSteps(scheme.radius);
    var gapS = nearest(steps, 6), gapM = nearest(steps, 12);
    var valFS = parseFloat(pageDom.computed(mp.value).fontSize) || 0;
    var smallerFS = sizes.filter(function (v) { return valFS && v < valFS && v >= valFS * 0.6; }).pop();
    var pill = radii.length ? radii[radii.length - 1] : 0;
    var rest = mp.rest.map(function (r) { return part(r); }).join('');
    var kids = Array.prototype.slice.call(element.children);
    var origOrder = kids.map(function (k) { return k === mp.value ? 'v' : k === mp.label ? 'l' : k === mp.delta ? 'd' : 'r'; }).join('');

    var add = function (o, order) {
      if (order === origOrder && !o.style) return;
      for (var i = 0; i < out.length; i++) if (out[i].order === order && out[i].style === o.style) return;
      o.order = order;
      out.push(o);
    };

    add({
      name: 'Value first',
      html: part(mp.value, 'margin-top:0') + part(mp.label, 'margin-top:' + gapS + 'px') + part(mp.delta) + rest,
      style: '',
      note: 'Value first — answers “how much”: the number leads, its label and change underneath'
    }, 'vl' + (mp.delta ? 'd' : ''));

    if (mp.delta) {
      add({
        name: 'Change first',
        html: part(mp.delta, 'margin:0 0 ' + gapS + 'px;display:inline-block;white-space:nowrap;padding:1px ' + gapS + 'px;border:1px solid currentColor' + (pill ? ';border-radius:' + pill + 'px' : '')) +
          part(mp.value, 'margin-top:0') + part(mp.label, 'margin-top:' + gapS + 'px') + rest,
        style: '',
        note: 'Change first — answers “which way”: the change and its baseline lead as a pill, then the value'
      }, 'dvl');
    }

    add({
      name: 'Compact row',
      html: part(mp.label, 'margin:0;flex:1 1 auto') +
        part(mp.value, 'margin:0' + (smallerFS ? ';font-size:' + smallerFS + 'px' : '')) +
        (mp.delta ? part(mp.delta, 'margin:0;flex:1 0 100%;text-align:right') : '') + rest,
      style: 'display:flex;align-items:baseline;flex-wrap:wrap;column-gap:' + gapM + 'px;row-gap:' + gapS + 'px',
      note: 'Compact row — for scanning: label and value on one row' + (smallerFS ? ' at ' + smallerFS + 'px' : '') + (mp.delta ? ', the change kept in full beneath' : '')
    }, 'lv' + (mp.delta ? 'd' : '') + '|row');

    return out.slice(0, 3).map(function (o) { delete o.order; return o; });
  }

  function buildInstantVariants(element, scheme) {
    if (!scheme) return [];
    var out = [];
    try {
      var mp = metricParts(element);
      if (mp) return buildMetricVariants(element, scheme, mp);

      var cs = pageDom.computed(element);
      var inner = getUtils().passwordSafeInnerHTML(element);
      var steps = pxSteps(scheme.spacing);
      var pad = parseFloat(cs.paddingTop) || 0;
      var smaller = steps.filter(function (v) { return v < pad; }).pop();
      var larger = steps.filter(function (v) { return v > pad; })[0];
      if (smaller != null) {
        out.push({ name: 'Compact', html: inner, style: 'padding:' + smaller + 'px', note: 'Compact — ' + smaller + 'px padding from the page spacing scale' });
      }
      if (larger != null) {
        out.push({ name: 'Spacious', html: inner, style: 'padding:' + larger + 'px', note: 'Spacious — ' + larger + 'px padding from the page spacing scale' });
      }

      var radius = (scheme.radius || []).filter(function (r) { return r !== cs.borderTopLeftRadius; })[0];
      var palette = (scheme.palette || []).map(function (v) { return { css: v, c: pageScheme.parseColor(v) }; })
        .filter(function (p) { return p.c && p.c.a >= 0.9; });
      // Role accent first (a var named --accent/--brand/--primary, or the
      // fill the page's buttons use); the frequency palette only as a last
      // resort, and then never a border-only colour.
      var acc = accentRef();
      var accent = acc && acc.color ? { css: acc.css, label: acc.label, c: acc.color } : null;
      var bg = pageScheme.parseColor(cs.backgroundColor);
      if (accent && !(bg && pageScheme.colorDistance(bg, accent.c) <= pageScheme.COLOR_TOLERANCE)) {
        var ink = palette.slice().sort(function (a, b) {
          return pageScheme.contrastRatio(b.c, accent.c) - pageScheme.contrastRatio(a.c, accent.c);
        })[0];
        if (ink && pageScheme.contrastRatio(ink.c, accent.c) >= 4.5) {
          out.push({
            name: 'Emphasis',
            html: inner,
            style: 'background-color:' + accent.css + ';color:' + ink.css + (radius ? ';border-radius:' + radius : ''),
            note: 'Emphasis — page accent ' + accent.label + ' with its highest-contrast page colour'
          });
        }
      }

      var shadow = (scheme.shadows || []).filter(function (v) { return v !== cs.boxShadow; })[0];
      if (shadow) {
        out.push({
          name: 'Elevated',
          html: inner,
          style: 'box-shadow:' + shadow + (radius ? ';border-radius:' + radius : ''),
          note: 'Elevated — the page’s own shadow' + (radius ? ' and ' + radius + ' radius' : '')
        });
      }
    } catch (e) { /* computed style unavailable — no instant options */ }
    return out;
  }

  return {
    metricParts: metricParts,
    buildInstantVariants: buildInstantVariants
  };
});
