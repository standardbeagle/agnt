// Showing the alternatives: dots, details, checks and the status line.
window.__devtool_part('design/alternatives-view', [
  'design/design-state', 'design/element-context', 'design/panel', 'design/frame-preview',
  'design/panel-place', 'design/compare', 'design/swap', 'design/requests', 'design/page-scheme'
], function(
  designState, elementContext, panel, framePreview, panelPlace, compare, swap, requests, pageScheme
) {
  'use strict';

  function kit() { return window.__devtoolKit || null; }

  // altName / altKind turn the option's metadata into the header text:
  // a 1-3 word name ("Split header") and its provenance.
  function altName(index) {
    var meta = designState.state.altMeta && designState.state.altMeta[index];
    if (!meta || meta.label === 'original' || index === 0) return 'Original';
    var n = meta.name || (meta.note ? String(meta.note).split(/\s+[—–-]\s+/)[0] : '') || 'Option ' + (index + 1);
    n = String(n).trim();
    return n.charAt(0).toUpperCase() + n.slice(1);
  }

  function altKind(index) {
    var meta = designState.state.altMeta && designState.state.altMeta[index];
    if (!meta || index === 0 || meta.label === 'original') return 'original';
    if (meta.label === 'instant') return 'instant';
    if (meta.label === 'draft') return 'draft';
    return 'agent';
  }

  // altCounts: the option list by origin. `total` includes the original and
  // agnt's built-in instant variants; only `agent` counts options an agent
  // generated (agent and draft kinds). The agent payload and the panel report
  // them separately so four built-ins never read as four agent alternatives.
  function altCounts() {
    var c = { total: designState.state.alternatives.length, instant: 0, agent: 0 };
    for (var k = 1; k < designState.state.alternatives.length; k++) {
      var kd = altKind(k);
      if (kd === 'instant') c.instant++;
      else if (kd === 'agent' || kd === 'draft') c.agent++;
    }
    return c;
  }

  var KIND_LABEL = { original: 'Original', instant: 'Instant', draft: 'Draft', agent: 'AI' };
  var KIND_TONE = { original: '', instant: 'accent', draft: 'warning', agent: 'agent' };

  // altDetail is the subtitle: what the option does, without repeating its name.
  function altDetail(index) {
    var meta = designState.state.altMeta && designState.state.altMeta[index];
    if (!meta || index === 0) return 'as on the page';
    var note = String(meta.note || '');
    var parts = note.split(/\s+[—–]\s+/);
    return parts.length > 1 ? parts.slice(1).join(' — ') : (meta.name ? note : '');
  }

  // setStatus is the panel's single status line: one whole sentence (it
  // wraps, it is never cut), a tone, an optional detail and action.
  // tone: agent (waiting on / talking to the agent) | success | warning |
  // danger | info | ''.
  var TONE_ALIAS = { busy: 'agent', ok: 'success', error: 'danger' };
  function setStatus(text, tone, action, detail) {
    designState.state.status = { text: text, tone: TONE_ALIAS[tone] || tone || '', action: action || null, detail: detail || '' };
    renderStatus();
  }

  function renderStatus() {
    var p = designState.state.panel;
    if (!p || !designState.state.status) return;
    var s = designState.state.status;
    p.statusRow.update({ text: s.text, tone: s.tone || null, detail: s.detail || null, action: s.action || null });
    p.status.className = 'agnt-status status' + (s.tone ? ' ' + s.tone : '') + (s.tone === 'danger' ? ' error' : '');
  }

  // renderPreview repaints the panel from state — never mutates the target.
  function renderPreview(opts) {
    var p = designState.state.panel;
    if (!p) return;
    opts = opts || {};
    var K = kit();
    var i = designState.state.currentIndex;
    var n = designState.state.alternatives.length;
    var kind = altKind(i);
    var nm = altName(i);
    if (p.name.textContent !== nm) {
      p.name.textContent = nm;
      p.name.classList.remove('fade');
      void p.name.offsetWidth;
      p.name.classList.add('fade');
    }
    p.name.title = nm + (altDetail(i) ? ' — ' + altDetail(i) : '');
    p.cnt.textContent = (i + 1) + ' / ' + n;
    var ac = altCounts();
    p.cnt.setAttribute('aria-label', 'Option ' + (i + 1) + ' of ' + n + ': original, ' +
      designState.plural(ac.instant, 'instant variant') + ', ' + designState.plural(ac.agent, 'AI alternative'));
    p.cnt.title = designState.plural(ac.instant, 'instant variant') + ' (built in) · ' + designState.plural(ac.agent, 'AI alternative');
    // Meta line: kind · element · flags.
    p.meta.textContent = '';
    var kindChip = K.chip({ label: KIND_LABEL[kind], tone: KIND_TONE[kind] || undefined });
    kindChip.classList.add('kind', kind);
    p.meta.appendChild(kindChip);
    var tgt = document.createElement('span');
    tgt.className = 'tgt';
    tgt.textContent = designState.state.name ? 'on ' + designState.state.name : '';
    p.meta.appendChild(tgt);
    var fit = designState.state.fit[i] || [];
    var mean = designState.state.meaning[i] || [];
    if (fit.length) { var fc = K.chip({ label: 'Tight fit', tone: 'warning', icon: 'alert' }); fc.classList.add('flag-fit'); p.meta.appendChild(fc); }
    if (mean.length) { var mc = K.chip({ label: 'Meaning changed', tone: 'warning', icon: 'alert' }); mc.classList.add('flag-meaning'); p.meta.appendChild(mc); }
    var meta = designState.state.altMeta[i] || {};
    p.cap.textContent = meta.prompt ? 'for “' + meta.prompt + '”' : '';
    p.cap.title = meta.prompt || '';
    p.prevB.disabled = i <= 0;
    var requested = !!designState.state.shipRequested[i];
    p.shipB.disabled = i <= 0 || requested;
    var lbl = p.shipB.querySelector('.agnt-btn-label');
    if (lbl) lbl.textContent = requested ? 'Ship requested' : 'Ship this';
    p.shipB.title = i <= 0 ? 'Pick an option to ship · this is the page as it is' :
      (requested ? '“' + nm + '” is already with your AI' : 'Ship this option (' + K.keyLabels('Mod+Enter').join(' ') + ')');
    designState.MODES.forEach(function (m) {
      var on = designState.state.previewMode === m.id;
      p.segBtns[m.id].setAttribute('aria-pressed', on ? 'true' : 'false');
      p.segBtns[m.id].className = 'agnt-btn' + (on ? ' on' : '');
    });
    renderDots();
    renderGuard();
    renderChecks();
    renderScheme();
    renderStatus();

    var dir = opts.dir || 0;
    if (designState.state.previewMode === 'inplace' || designState.state.previewMode === 'compare') {
      // The alternative replaces the element in the page itself, so it is
      // judged against the real neighbours, not in a detached frame.
      p.olBox.style.display = 'none';
      p.body.textContent = '';
      swap.swapInPlace(i, { dir: dir, instant: opts.instant });
      if (designState.state.previewMode === 'compare') compare.showCompare(); else compare.hideCompare();
      // The fit verdict is measured during the swap: repaint what shows it.
      fit = designState.state.fit[i] || [];
      if (fit.length && !p.meta.querySelector('.flag-fit')) {
        var fc2 = K.chip({ label: 'Tight fit', tone: 'warning', icon: 'alert' });
        fc2.classList.add('flag-fit');
        p.meta.appendChild(fc2);
      }
      renderChecks();
      renderDots();
      panelPlace.positionSide();
      panelPlace.paintRing(true);
      return;
    }
    swap.removeSwap();
    compare.hideCompare();

    var t = elementContext.resolveTarget();
    if (designState.state.previewMode === 'overlay') {
      // The redesign is superimposed on the target, rendered inside a copy of
      // the element's own wrapper chain so the site CSS resolves exactly.
      p.body.textContent = '';
      p.olBox.textContent = '';
      var tag = designState.div('ol-tag');
      tag.textContent = nm + ' · overlay · ' + ((designState.state.origGeom && designState.state.origGeom.width) || '') + 'px';
      var doc = framePreview.buildPreviewDoc(i, 0);
      p.olBox.appendChild(framePreview.renderFrame(doc, 1));
      p.olBox.appendChild(tag);
      p.olBox.style.display = 'block';
      panelPlace.positionOverlay();
    } else {
      // Side by side: both specimens at the element's own width, stacked so
      // neither is squeezed. Scaled only when the viewport itself is
      // narrower than the element, and then it says so.
      p.olBox.style.display = 'none';
      p.body.textContent = '';
      var wNative = (t && Math.round(t.getBoundingClientRect().width)) || (designState.state.origGeom && designState.state.origGeom.width) || 0;
      var avail = panelPlace.dockWidthFor() - 26;
      [0, i].forEach(function (idx, k) {
        if (k === 1 && idx === 0) return;
        var sdoc = framePreview.buildPreviewDoc(idx, 0, wNative);
        var scale = sdoc.width && sdoc.width > avail ? avail / sdoc.width : 1;
        var pv = designState.div('pv');
        var pc = designState.div('pv-cap');
        var b = document.createElement('b');
        b.textContent = idx === 0 ? 'Original' : altName(idx);
        var w = document.createElement('span');
        w.className = 'w';
        w.textContent = (sdoc.width ? sdoc.width + 'px' : '') + (scale < 1 ? ' · shown at ' + Math.round(scale * 100) + '%' : ' · real width');
        pc.appendChild(b); pc.appendChild(w);
        var stage = designState.div('stage');
        stage.appendChild(framePreview.renderFrame(sdoc, scale));
        if (sdoc.height) stage.style.height = Math.round(sdoc.height * scale) + 'px';
        if (sdoc.width) stage.style.width = Math.round(sdoc.width * scale) + 'px';
        pv.appendChild(pc); pv.appendChild(stage);
        p.body.appendChild(pv);
      });
    }
    panelPlace.positionSide();
    panelPlace.paintRing(true);
  }

  // renderDots: the pager. Groups Original | Instant | Agent with dividers,
  // marks flagged options, and says how many are off-screen instead of
  // silently windowing. A dashed ghost dot stands for an outstanding request.
  function renderDots() {
    var p = designState.state.panel;
    p.dots.textContent = '';
    var n = designState.state.alternatives.length;
    var MAX = 12;
    var from = Math.max(0, Math.min(designState.state.currentIndex - Math.floor(MAX / 2), n - MAX));
    var to = Math.min(n, from + MAX);
    if (from > 0) { var ml = document.createElement('span'); ml.className = 'more'; ml.textContent = '‹ ' + from; ml.title = from + ' more'; p.dots.appendChild(ml); }
    var lastKind = null;
    for (var k = from; k < to; k++) {
      (function (j) {
        var kind = altKind(j);
        if (lastKind && kind !== lastKind) { var s = document.createElement('span'); s.className = 'dsep'; p.dots.appendChild(s); }
        lastKind = kind;
        var flagged = (designState.state.fit[j] && designState.state.fit[j].length) || (designState.state.meaning[j] && designState.state.meaning[j].length);
        var d = document.createElement('button');
        d.type = 'button';
        d.className = 'dot ' + kind + (j === designState.state.currentIndex ? ' on' : '') + (flagged ? ' flag' : '');
        d.setAttribute('role', 'tab');
        d.setAttribute('aria-selected', j === designState.state.currentIndex ? 'true' : 'false');
        d.setAttribute('aria-label', 'Option ' + (j + 1) + ': ' + altName(j) + (flagged ? ' (flagged)' : ''));
        d.title = (j + 1) + ' · ' + altName(j) + ' · ' + KIND_LABEL[kind] + (flagged ? ' · flagged' : '');
        d.addEventListener('click', function () { panel.userGo(j); });
        p.dots.appendChild(d);
      })(k);
    }
    if (to < n) { var mr = document.createElement('span'); mr.className = 'more'; mr.textContent = (n - to) + ' ›'; mr.title = (n - to) + ' more'; p.dots.appendChild(mr); }
    if (designState.state.pendingRequest && !designState.state.pendingRequest.arrived) {
      var g = document.createElement('span');
      g.className = 'dot ghost';
      g.title = 'Waiting for your AI';
      p.dots.appendChild(g);
    }
  }

  function swatch(css, extra) {
    var s = document.createElement('span');
    s.className = 'sw' + (extra ? ' ' + extra : '');
    if (css) s.style.background = css;
    return s;
  }

  // nearestPageColor names the on-scheme colour closest to a refused one, or
  // null when nothing on the page is close (a far "nearest" would mislead).
  function nearestPageColor(css) {
    var c = pageScheme.parseColor(css);
    var pal = ((designState.state.scheme && designState.state.scheme.palette) || []).slice();
    if (designState.state.roles && designState.state.roles.accent) pal.unshift(designState.state.roles.accent.value);
    // A saturated refusal maps to a saturated page colour (purple → the
    // page's blue accent, not the nearest grey).
    var wantSat = c && pageScheme.saturation(c) >= 0.25;
    var best = null, bd = Infinity;
    for (var i = 0; i < pal.length; i++) {
      var pc = pageScheme.parseColor(pal[i]);
      if (!pc || pc.a < 0.5) continue;
      if (wantSat && pageScheme.saturation(pc) < 0.25) continue;
      var d = c ? pageScheme.colorDistance(pc, c) : 0;
      if (d < bd) { bd = d; best = pal[i]; }
    }
    return best;
  }

  // tokenName: the page custom property holding a colour, if any.
  function tokenName(css) {
    var c = pageScheme.parseColor(css);
    var vars = (designState.state.scheme && designState.state.scheme.cssVars) || {};
    if (designState.state.roles && designState.state.roles.accent && designState.state.roles.accent.cssVar && designState.state.roles.accent.value === css) return designState.state.roles.accent.cssVar;
    for (var k in vars) {
      var vc = pageScheme.parseColor(vars[k]);
      if (c && vc && pageScheme.colorDistance(c, vc) <= 2) return k;
    }
    return '';
  }

  // renderGuard draws the refusal card: which option, each off-scheme value
  // and the page value to use instead (token name first). Once an on-scheme
  // option lands it folds to one neutral line; one click reopens it.
  function renderGuard() {
    var p = designState.state.panel;
    var K = kit();
    var list = designState.state.refusals || [];
    p.guard.textContent = '';
    if (!list.length) { p.guard.className = 'guard'; return; }
    p.guard.className = 'guard on' + (designState.state.guardCollapsed ? ' min' : '');
    var hd = designState.div('g-hd');
    hd.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('.g-x')) return;
      designState.state.guardCollapsed = !designState.state.guardCollapsed;
      renderGuard();
      panelPlace.positionSide();
    });
    hd.appendChild(K.icon('alertCircle', 16));
    var tt = document.createElement('span');
    tt.className = 'g-t';
    var cnt = 0;
    list.forEach(function (e) { cnt += e.clashes.length; });
    tt.textContent = 'Refused ' + list.length + ' AI option' + (list.length === 1 ? '' : 's') + ' · off the page scheme' +
      (designState.state.guardCollapsed ? ' · ' + designState.plural(cnt, 'value') : '');
    var chev = K.icon('chevronRight', 16);
    chev.setAttribute('class', 'agnt-icon chev');
    var gx = K.button({ icon: 'x', iconOnly: true, label: 'Dismiss refusal', variant: 'ghost', size: 'sm',
      onClick: function () { designState.state.refusals = []; renderGuard(); panelPlace.positionSide(); } });
    gx.classList.add('g-x');
    hd.appendChild(tt); hd.appendChild(chev); hd.appendChild(gx);
    p.guard.appendChild(hd);
    var last = list[list.length - 1];
    var sub = designState.div('g-sub');
    sub.textContent = (last.name ? '“' + last.name + '” was not shown. ' : 'Not shown. ') +
      'These values went back to your AI with the page’s tokens; click one to copy the page value.';
    p.guard.appendChild(sub);
    var chips = designState.div('chips');
    var seen = {}, shown = 0;
    for (var r = list.length - 1; r >= 0 && shown < 6; r--) {
      for (var c = 0; c < list[r].clashes.length && shown < 6; c++) {
        var cl = list[r].clashes[c];
        if (seen[cl]) continue;
        seen[cl] = true; shown++;
        chips.appendChild(clashChip(cl));
      }
    }
    p.guard.appendChild(chips);
  }

  function clashChip(cl) {
    var chip = document.createElement('span');
    chip.className = 'chip';
    chip.setAttribute('role', 'button');
    chip.tabIndex = 0;
    var copyVal = '';
    var m = /^colour (.+)$/.exec(cl);
    if (m) {
      chip.appendChild(swatch(m[1]));
      var bad = document.createElement('span'); bad.className = 'bad'; bad.textContent = m[1];
      chip.appendChild(bad);
      var near = nearestPageColor(m[1]);
      var nc = near && pageScheme.parseColor(near), mc = pageScheme.parseColor(m[1]);
      var arr = document.createElement('span'); arr.className = 'arr'; arr.textContent = '→';
      chip.appendChild(arr);
      if (near && (!nc || !mc || pageScheme.colorDistance(nc, mc) <= 250)) {
        var tn = tokenName(near);
        chip.appendChild(swatch(near));
        var good = document.createElement('span'); good.className = 'good'; good.textContent = tn || near;
        chip.appendChild(good);
        copyVal = tn ? 'var(' + tn + ')' : near;
        chip.title = m[1] + ' is not on this page; nearest page colour ' + near + (tn ? ' (' + tn + ')' : '');
      } else {
        var none = document.createElement('span'); none.className = 'arr'; none.textContent = 'no close page colour';
        chip.appendChild(none);
        chip.title = m[1] + ' is not on this page, and no page colour is close to it';
      }
    } else {
      var f = /^font (.+)$/.exec(cl);
      var aa = document.createElement('span'); aa.className = 'aa'; aa.textContent = 'Aa';
      if (f) aa.style.fontFamily = '"' + f[1] + '"';
      chip.appendChild(aa);
      var badf = document.createElement('span'); badf.className = 'bad';
      badf.textContent = f ? f[1] : cl;
      chip.appendChild(badf);
      var fam = pageFamilyName();
      if (f && fam) {
        var arrf = document.createElement('span'); arrf.className = 'arr'; arrf.textContent = '→';
        var gf = document.createElement('span'); gf.className = 'good'; gf.textContent = fam;
        chip.appendChild(arrf); chip.appendChild(gf);
        copyVal = fam;
      }
      chip.title = (f ? f[1] : cl) + ' is not loaded by this page' + (fam ? '; the page uses ' + fam : '');
    }
    var copy = function () {
      if (!copyVal) return;
      try { if (navigator.clipboard) navigator.clipboard.writeText(copyVal); } catch (e) { /* clipboard blocked */ }
      setStatus('Copied ' + copyVal, 'success');
    };
    chip.addEventListener('click', copy);
    chip.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); copy(); } });
    return chip;
  }

  // renderChecks: the fit guard and the meaning guard for the option on
  // screen, each a whole-sentence card with the action that fixes it.
  function renderChecks() {
    var p = designState.state.panel;
    var K = kit();
    var i = designState.state.currentIndex;
    var nm = altName(i);
    var card = function (el, issues, title, sub, act) {
      el.textContent = '';
      if (!issues.length) { el.classList.remove('on'); return; }
      el.classList.add('on');
      var hd = designState.div('g-hd');
      hd.appendChild(K.icon('alert', 16));
      var t = document.createElement('span'); t.className = 'g-t'; t.textContent = title;
      hd.appendChild(t);
      el.appendChild(hd);
      var ul = document.createElement('ul'); ul.className = 'g-list';
      issues.forEach(function (s) { var li = document.createElement('li'); li.textContent = s; ul.appendChild(li); });
      el.appendChild(ul);
      if (act) { var a = designState.div('g-act'); a.appendChild(act); el.appendChild(a); }
    };
    var fit = i > 0 ? (designState.state.fit[i] || []) : [];
    card(p.fitCard, fit, 'Tight fit · “' + nm + '” breaks its slot', '',
      K.button({ label: 'Ask your AI to fix the fit', size: 'sm', icon: 'send', onClick: function () { requests.askFix('fit'); } }));
    var mean = i > 0 ? (designState.state.meaning[i] || []) : [];
    card(p.meanCard, mean, 'Meaning changed · “' + nm + '” says something else', '',
      K.button({ label: 'Ask your AI to keep the meaning', size: 'sm', icon: 'send', onClick: function () { requests.askFix('meaning'); } }));
  }

  // pageFamilyName is the page's first named (non-generic) font family.
  function pageFamilyName() {
    var fams = (designState.state.scheme && designState.state.scheme.fontFamilies) || [];
    for (var i = 0; i < fams.length; i++) {
      var parts = fams[i].split(',');
      for (var j = 0; j < parts.length; j++) {
        var n = parts[j].trim().replace(/^['"]|['"]$/g, '');
        if (n && pageScheme.GENERIC_FONTS.indexOf(n.toLowerCase()) === -1 && n.toLowerCase() !== 'blinkmacsystemfont') return n;
      }
    }
    return '';
  }

  // renderScheme shows what the options are held to: page colours (the
  // role accent first) and the slot they must fit.
  function renderScheme() {
    var p = designState.state.panel;
    p.scheme.textContent = '';
    var sc = designState.state.scheme;
    if (!sc) return;
    var acc = designState.state.roles && designState.state.roles.accent;
    var cols = [];
    if (acc) cols.push(acc.value);
    (sc.palette || []).forEach(function (val) {
      var c = pageScheme.parseColor(val);
      if (!c || c.a < 0.9 || cols.length >= 5) return;
      for (var i = 0; i < cols.length; i++) {
        var o = pageScheme.parseColor(cols[i]);
        if (o && pageScheme.colorDistance(o, c) <= pageScheme.COLOR_TOLERANCE) return;
      }
      cols.push(val);
    });
    cols.forEach(function (val) { p.scheme.appendChild(swatch(val)); });
    var slot = designState.state.slot, sl = '';
    if (slot && slot.gridColumns) sl = slot.gridColumns.split(/\s+/).length + ' col';
    else if (slot && slot.flexDirection) sl = 'flex ' + slot.flexDirection;
    var w = designState.state.origGeom && designState.state.origGeom.width;
    var s = document.createElement('span');
    s.className = 'sl';
    s.textContent = 'On-scheme · ' + designState.plural((sc.palette || []).length, 'colour') + (sl ? ' · ' + sl : '') + (w ? ' · ' + w + 'px' : '');
    p.scheme.appendChild(s);
    p.scheme.title = 'Options are held to this page: ' + (sc.palette || []).length + ' colours' +
      (acc ? ', accent ' + (acc.cssVar || acc.value) : '') +
      (sc.fontFamilies ? ', ' + sc.fontFamilies[0] : '') + (sl ? ', slot ' + sl : '') + (slot && slot.gap ? ' · gap ' + slot.gap : '');
  }

  return {
    altName: altName,
    altKind: altKind,
    altCounts: altCounts,
    setStatus: setStatus,
    renderPreview: renderPreview,
    renderDots: renderDots
  };
});
