// The two bars above the stage.
window.__devtool_part('responsive-mode/bars', [
  'responsive-mode/stage', 'responsive-mode/settings', 'responsive-mode/widgets',
  'responsive-mode/findings', 'responsive-mode/requests', 'responsive-mode/overlays',
  'responsive-mode/sweep', 'responsive-mode/session'
], function(
  stage, settings, widgets, findings, requests, overlays, sweep, session
) {
  'use strict';

  var Z_PANEL = 2147483600;
  function T() { return window.__devtoolTokens; }
  function kit() { return window.__devtoolKit; }
  function V(k) {
    var t = T();
    return (t && t.vars && t.vars[k]) || 'currentColor';
  }
  function type(role) { var t = T(); return t ? t.typeCss(role) : ''; }
  function motion() {
    var t = T();
    return t && t.motion ? t.motion() : { reduce: true, t: function() { return 'none'; }, dur: { fast: 0, base: 0, slow: 0, deliberate: 0 } };
  }
  function stageColors() {
    var dark = true;
    try { dark = T().isDark(); } catch (e) { dark = true; }
    return dark
      ? { bg: '#0b0e17', dot: 'rgba(255,255,255,0.05)', dark: true }
      : { bg: '#e7eaf0', dot: 'rgba(15,23,42,0.08)', dark: false };
  }

  
  function numBadge(n, tone, size) {
    size = size || 18;
    var b = widgets.el('span', 'display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto;' +
      ' box-sizing: border-box; width: ' + size + 'px; height: ' + size + 'px; border-radius: 50%;' +
      ' background: ' + V(tone === 'muted' ? 'textMuted' : tone + 'Fg') + '; color: ' + V('onTone') + ';' +
      ' box-shadow: 0 0 0 1.5px ' + V('shieldOuter') + ';' +
      ' font-family: ' + (T() ? T().font.sans : 'sans-serif') + '; font-size: 12px; line-height: 1; font-weight: 700;' +
      ' font-variant-numeric: tabular-nums;', String(n));
    b.setAttribute('aria-hidden', 'true');
    return b;
  }

  // A small switch (role="switch") — the kit has no toggle primitive yet.
  function previewSwitch(on, onToggle, bare) {
    var b = widgets.el('button', 'all: unset; box-sizing: border-box; display: inline-flex; align-items: center; gap: 6px; cursor: pointer;' +
      ' height: 24px; padding: 0 6px 0 4px; border-radius: 6px; ' + type('control') + ' color: ' + V(on ? 'successFg' : 'textSecondary') + ';');
    b.type = 'button';
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-checked', on ? 'true' : 'false');
    b.setAttribute('data-agnt-resp', 'preview-fix');
    b.title = on ? 'Stop previewing this fix' : 'Apply this fix to the page in the frame (nothing is saved; close or Reset removes it)';
    var track = widgets.el('span', 'position: relative; display: inline-block; width: 28px; height: 16px; border-radius: 999px; flex: 0 0 auto;' +
      ' background: ' + (on ? V('success') : V('activeBg')) + '; box-shadow: inset 0 0 0 1px ' + V(on ? 'successBorder' : 'border') + ';' +
      ' transition: ' + motion().t('background-color', 'fast'));
    var knob = widgets.el('span', 'position: absolute; top: 2px; left: ' + (on ? 14 : 2) + 'px; width: 12px; height: 12px; border-radius: 50%;' +
      ' background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.3); transition: ' + motion().t('left', 'fast'));
    track.appendChild(knob);
    b.appendChild(track);
    if (bare) { b.setAttribute('aria-label', 'Preview fix'); } else { b.appendChild(document.createTextNode('Preview fix')); }
    b.addEventListener('focus', function() { b.style.outline = '2px solid ' + V('focus'); b.style.outlineOffset = '2px'; });
    b.addEventListener('blur', function() { b.style.outline = 'none'; });
    b.addEventListener('click', function(e) { e.stopPropagation(); onToggle(); });
    return b;
  }

  function segGroup(label) {
    var g = widgets.el('div', 'display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: 8px;' +
      ' background: ' + V('chipBg') + '; flex: 0 0 auto;');
    g.setAttribute('role', 'group');
    g.setAttribute('aria-label', label);
    return g;
  }

  function buildShell(panel) {
    var k = kit();
    var shell = k.modeShell({
      mode: 'responsive',
      label: 'Responsive',
      icon: 'devices',
      mount: panel,
      frame: false,
      primary: { label: settings.SEND_LABEL, icon: 'send', onClick: onPrimary },
      onClose: function() { session.teardown(); }
    });
    // The workbench owns the whole viewport: the shell becomes its top row
    // instead of a floating dock.
    var s = shell.el.style;
    s.position = 'relative';
    s.left = 'auto';
    s.top = 'auto';
    s.transform = 'none';
    s.translate = 'none';
    s.width = '100%';
    s.maxWidth = 'none';
    s.minHeight = settings.BAR1_H + 'px';
    s.padding = '3px 8px 3px 12px';
    s.gap = '4px 12px';
    s.borderRadius = '0';
    s.border = '0';
    s.borderBottom = '1px solid ' + V('hairline');
    s.boxShadow = 'none';
    s.background = V('surface');
    s.backdropFilter = 'none';
    s.animation = 'none';
    s.flex = '0 0 auto';
    s.zIndex = '1';
    var grip = shell.el.querySelector('.agnt-shell-grip');
    if (grip) { grip.style.display = 'none'; }
    shell.el.setAttribute('data-agnt-resp', 'toolbar');
    shell.tools.style.gap = '4px 12px';

    // Viewport group: presets + the width field.
    var presets = segGroup('Width presets');
    stage.state.presetBtns = [];
    settings.PRESETS.forEach(function(pr) {
      var b = k.button({ label: String(pr.width), variant: 'ghost', size: 'sm', pressed: false,
        title: pr.name + ' · ' + pr.width + 'px', onClick: function() { session.applyWidth(pr.width); } });
      b.setAttribute('data-width', String(pr.width));
      b.style.fontWeight = '600';
      b.style.fontVariantNumeric = 'tabular-nums';
      stage.state.presetBtns.push(b);
      presets.appendChild(b);
    });
    stage.state.presetGroup = presets;

    var field = widgets.el('label', 'display: inline-flex; align-items: center; height: 28px; box-sizing: border-box; padding: 0 8px 0 2px;' +
      ' border-radius: 6px; background: ' + V('surfaceInset') + '; border: 1px solid ' + V('border') + '; ' + type('control') +
      ' color: ' + V('textMuted') + '; flex: 0 0 auto;');
    var numInput = document.createElement('input');
    numInput.type = 'text';
    numInput.inputMode = 'numeric';
    numInput.value = String(stage.state.width);
    numInput.setAttribute('aria-label', 'Viewport width in CSS pixels, 320 to 1920');
    numInput.style.cssText = 'all: unset; box-sizing: border-box; width: 52px; padding: 0 4px; text-align: right; ' + type('control') +
      ' font-weight: 700; color: ' + V('textStrong') + '; font-variant-numeric: tabular-nums;';
    numInput.addEventListener('keydown', function(e) {
      var step = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowUp') { e.preventDefault(); session.applyWidth(stage.state.width + step); numInput.select(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); session.applyWidth(stage.state.width - step); numInput.select(); }
      if (e.key === 'Enter') { e.preventDefault(); commitField(); }
      if (e.key === 'Escape' && numInput.value !== String(stage.state.width)) {
        e.preventDefault(); e.stopPropagation(); numInput.value = String(stage.state.width);
      }
    });
    numInput.addEventListener('blur', commitField);
    numInput.addEventListener('change', commitField);
    var px = widgets.el('span', 'cursor: ew-resize; user-select: none; padding-left: 2px;', 'px');
    px.title = 'Drag sideways to scrub the width (Shift: 10px steps)';
    attachScrub(px);
    field.appendChild(numInput);
    field.appendChild(px);
    stage.state.numInput = numInput;

    var sep = widgets.el('span', 'width: 1px; align-self: stretch; margin: 8px 0; background: ' + V('hairline') + '; flex: 0 0 auto;');

    var modes = segGroup('Annotations');
    stage.state.modeBtns = {};
    [['causes', 'Causes', 'Show only the root causes of the sideways scroll'],
     ['all', 'All', 'Show every finding at this width'],
     ['off', 'Off', 'Hide the annotations']].forEach(function(m) {
      var b = k.button({ label: m[1], variant: 'ghost', size: 'sm', title: m[2], onClick: function() { overlays.setOverlayMode(m[0]); } });
      stage.state.modeBtns[m[0]] = b;
      modes.appendChild(b);
    });

    var spacer = widgets.el('span', 'flex: 1 1 auto; min-width: 0;');

    var sweepBtn = k.button({ label: 'Check all widths', variant: 'ghost', icon: 'ruler',
      title: 'Measure the page at every preset and breakpoint and paint the ruler red or green', onClick: function() { sweep.runAutoSweep(); } });
    sweepBtn.setAttribute('data-agnt-resp', 'sweep');
    stage.state.sweepBtn = sweepBtn;

    // Shown only while the primary slot is Recheck or Sweep and there is
    // still a break at the current width to send.
    var again = k.button({ label: 'Send', variant: 'secondary', icon: 'send', title: 'Send this width and its causes to your AI',
      onClick: function() { requests.sendRequest(); } });
    again.setAttribute('data-agnt-resp', 'send-again');
    again.style.display = 'none';
    stage.state.sendAgainBtn = again;

    [presets, field, sep, modes, spacer, sweepBtn, again].forEach(function(n) { shell.tools.appendChild(n); });

    // widthLabel is kept for callers that read it; the ruler chip is the
    // on-stage readout.
    var widthLabel = widgets.el('span', 'display: none', stage.state.width + 'px');
    stage.state.widthLabel = widthLabel;
    shell.tools.appendChild(widthLabel);
    return shell;
  }

  function commitField() {
    var n = stage.state.numInput;
    if (!n) { return; }
    var raw = String(n.value).replace(/px$/i, '').trim();
    var v = Number(raw);
    if (!raw || isNaN(v) || v < settings.MIN_WIDTH || v > settings.MAX_WIDTH) {
      n.style.color = V('dangerFg');
      n.title = 'Enter 320–1920px';
      if (raw && !isNaN(v)) { session.applyWidth(v); }
      setTimeout(function() { if (stage.state.numInput) { stage.state.numInput.style.color = V('textStrong'); stage.state.numInput.title = ''; stage.state.numInput.value = String(stage.state.width); } }, 1200);
      return;
    }
    session.applyWidth(v);
  }

  function attachScrub(node) {
    node.addEventListener('pointerdown', function(e) {
      if (e.button !== 0) { return; }
      e.preventDefault();
      var x0 = e.clientX;
      var w0 = stage.state.width;
      function move(ev) { session.applyWidth(w0 + Math.round((ev.clientX - x0) * (ev.shiftKey ? 10 : 1))); }
      function up() {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
      }
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', up, true);
    });
  }

  // primaryMode: what the one primary action is right now.
  //   send    — the current width breaks and has not been sent
  //   recheck — a report is out and not yet verified fixed
  //   sweep   — nothing to send (fits, or verified fixed)
  function primaryMode() {
    var s = stage.state.lastSent;
    var cur = findings.current();
    var breaks = !!(cur && cur.overflow > 0);
    // While a report is out, Recheck holds the primary slot; a break at
    // another width is offered as the secondary "Send <w>px".
    if (s && s.outcome !== 'fixed') { return 'recheck'; }
    return breaks ? 'send' : 'sweep';
  }

  function renderPrimary() {
    var shell = stage.state.shell;
    if (!shell || !shell.primaryButton) { return; }
    var b = shell.primaryButton;
    var mode = primaryMode();
    var s = stage.state.lastSent;
    var label = mode === 'send' ? settings.SEND_LABEL : mode === 'recheck' ? 'Recheck ' + s.width + 'px' : 'Check all widths';
    var lab = b.querySelector('.agnt-btn-label');
    if (lab && lab.textContent !== label) { lab.textContent = label; }
    b.setAttribute('data-agnt-resp', 'primary');
    b.setAttribute('data-mode', mode);
    b.title = mode === 'send' ? 'Hand off this width, the measured page width and its root causes to your AI'
      : mode === 'recheck' ? 'Return to ' + s.width + 'px and measure again against what you sent'
      : 'Measure the page at every preset and breakpoint';
    var ic = b.querySelector('.agnt-icon');
    var want = mode === 'send' ? 'send' : mode === 'recheck' ? 'refresh' : 'ruler';
    if (ic && ic.getAttribute('data-icon') !== want && kit()) { b.replaceChild(kit().icon(want, 16), ic); }
    var old = b.querySelector('[data-agnt-resp="send-count"]');
    if (old) { old.parentNode.removeChild(old); }
    var a = stage.state.analysis;
    if (mode === 'send' && findings.settled() && a && a.causes.length) {
      var badge = widgets.el('span', 'display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px;' +
        ' padding: 0 5px; box-sizing: border-box; border-radius: 999px; background: rgba(255,255,255,.22); color: ' + V('onPrimary') + ';' +
        ' font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums;', String(a.causes.length));
      badge.setAttribute('data-agnt-resp', 'send-count');
      badge.title = widgets.plural(a.causes.length, 'root cause') + ' will be sent';
      b.appendChild(badge);
    }
    if (stage.state.sendAgainBtn) {
      var cur = findings.current();
      // Only for a break at another width: at the sent width, Recheck is the move.
      var sentW = stage.state.lastSent && stage.state.lastSent.width;
      stage.state.sendAgainBtn.style.display = (mode !== 'send' && cur && cur.overflow > 0 && stage.state.width !== sentW) ? '' : 'none';
      var al = stage.state.sendAgainBtn.querySelector('.agnt-btn-label');
      if (al) { al.textContent = 'Send ' + stage.state.width + 'px'; }
    }
    if (stage.state.sweepBtn) { stage.state.sweepBtn.style.display = mode === 'sweep' ? 'none' : ''; }
  }

  function onPrimary() {
    var mode = primaryMode();
    if (mode === 'send') { requests.sendRequest(); }
    else if (mode === 'recheck') { session.recheck(); }
    else { sweep.runAutoSweep(); }
  }

  function buildPanel() {
    var sc = stageColors();
    var panel = widgets.el('div', 'position: fixed; top: 0; right: 0; bottom: 0; left: 0; width: 100%; z-index: ' + Z_PANEL + ';' +
      ' display: flex; flex-direction: column; background: ' + sc.bg + '; font-family: ' + (T() ? T().font.sans : 'sans-serif') + ';' +
      ' color: ' + V('text') + ';');
    panel.id = settings.PANEL_ID;
    panel.setAttribute('data-agnt-scheme', sc.dark ? 'dark' : 'light');

    stage.state.shell = buildShell(panel);

    var headline = widgets.el('div', 'display: flex; align-items: center; gap: 16px; padding: 0 12px 0 16px; height: ' + settings.BAR2_H + 'px;' +
      ' box-sizing: border-box; flex: 0 0 auto; background: ' + V('surface') + '; border-bottom: 1px solid ' + V('hairline') + ';' +
      ' ' + type('control') + ' color: ' + V('text') + '; white-space: nowrap; overflow: hidden;');
    headline.setAttribute('data-agnt-resp', 'headline');
    panel.appendChild(headline);
    stage.state.headline = headline;

    // Settled verdicts only are announced, never every drag frame.
    var live = widgets.el('div', 'position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap;');
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    panel.appendChild(live);
    stage.state.liveRegion = live;

    var host = widgets.el('div', 'flex: 1 1 auto; position: relative; overflow: hidden; min-height: 0;' +
      ' background-color: ' + sc.bg + '; background-image: radial-gradient(' + sc.dot + ' 1px, transparent 1.4px);' +
      ' background-size: 20px 20px; background-position: 10px 10px;');
    host.setAttribute('data-agnt-resp', 'stage');
    var ruler = widgets.el('div', 'position: absolute; left: 0; right: 0; top: 0; height: ' + settings.RULER_H + 'px; user-select: none; ' + type('caption') +
      ' font-variant-numeric: tabular-nums; color: ' + V('textMuted') + ';');
    ruler.setAttribute('data-agnt-resp', 'ruler');
    host.appendChild(ruler);
    var tray = widgets.el('div', 'position: absolute; left: 16px; right: 16px; bottom: 12px; display: none; flex-direction: column; gap: 4px;');
    tray.setAttribute('data-agnt-resp', 'tray');
    host.appendChild(tray);
    stage.state.tray = tray;
    stage.state.ruler = ruler;
    stage.state.host = host;
    panel.appendChild(host);

    var resultsPane = widgets.el('div', 'display: none; flex: 0 0 auto; max-height: 34%; overflow: auto; background: ' + V('surface') + ';' +
      ' border-top: 1px solid ' + V('hairline') + '; padding: 8px 16px 12px; ' + type('control') + ' color: ' + V('text') + ';');
    resultsPane.setAttribute('data-agnt-resp', 'sweep-results');
    panel.appendChild(resultsPane);
    stage.state.resultsPane = resultsPane;
    return panel;
  }

  function repaintScheme() {
    if (!stage.state.panel || !stage.state.host) { return; }
    var sc = stageColors();
    stage.state.panel.style.background = sc.bg;
    stage.state.panel.setAttribute('data-agnt-scheme', sc.dark ? 'dark' : 'light');
    stage.state.host.style.backgroundColor = sc.bg;
    stage.state.host.style.backgroundImage = 'radial-gradient(' + sc.dot + ' 1px, transparent 1.4px)';
    session.layoutStage();
  }

  return {
    numBadge: numBadge,
    previewSwitch: previewSwitch,
    renderPrimary: renderPrimary,
    buildPanel: buildPanel,
    repaintScheme: repaintScheme
  };
});
