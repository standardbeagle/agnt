// The two looks of a board: the default tokens, wireframe CSS and hi-fi CSS.
window.__devtool_part('board/theme', [], function() {
  'use strict';

  
  var DEFAULT_TOKENS = {
    'color.primary': '#2563eb',
    'color.text': '#0f172a',
    'color.muted': '#64748b',
    'color.surface': '#ffffff',
    'color.canvas': '#f8fafc',
    'color.border': '#e2e8f0',
    'radius.md': '8px',
    'font.body': 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif',
    'font.heading': 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif'
  };

  function tokenVars(tokens) {
    return Object.keys(tokens).map(function(k) {
      return '--b-' + k.replace(/\./g, '-') + ':' + tokens[k] + ';';
    }).join('');
  }

  // Wireframe lettering: sketch mode's embedded hand face ('agnt-hand',
  // registered by sketch's loadHandFont for wireframes) for headings,
  // buttons and the logo; a plain UI sans for body text, so a board reads as
  // UI. Neither stack ends in a bare `cursive`, which is a serif on most Linux
  // desktops; the exported page has no webfont and uses the fallbacks.
  var HAND = '"agnt-hand", "Comic Sans MS", "Segoe Print", "Bradley Hand", "Chalkboard SE", ui-rounded, system-ui, sans-serif';
  var UI_SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

  // Theme CSS. Every rule is scoped under .agb (the board root), so the same
  // text works inside the editor's shadow root and in the exported page.
  // Wireframe: greyscale, hand lettering, 2px ink borders (Balsamiq's look).
  // Hi-fi: tokens as CSS custom properties.
  var BASE_CSS = [
    '.agb, .agb * { box-sizing: border-box; }',
    '.agb { margin: 0; }',
    '.agb [data-k="frame"]:not([data-static]) { min-height: 24px; }',
    '.agb.agb [data-static].snapshot-placeholder { min-height:0; }',
    '.agb.agb [data-static].snapshot-placeholder:not(.snapshot-canvas) { background:#edf1f5; border-radius:2px; }',
    // See-through, so it never paints over the page's own colours. Containment
    // keeps the label from giving the box a size or a text baseline.
    '.agb.agb [data-static].snapshot-canvas { contain:layout paint; outline:1px dashed currentColor; outline-offset:-1px; }',
    '.agb .snapshot-canvas > span { display:block; padding:2px 4px; font:11px/1.3 system-ui, sans-serif; white-space:nowrap; }',
    '.agb.agb [data-static], .agb.agb[data-static] { all: unset; display: block; }',
    '.agb .s-instance { display: block; }',
    '.agb [data-k="image"], .agb .s-image, .agb .s-video, .agb .s-map, .agb .s-chart, .agb .s-avatar { position: relative; overflow: hidden; }',
    '.agb .s-row { display: flex; align-items: center; gap: 8px; }',
    '.agb .s-grow { flex: 1; }',
    '.agb .s-tabs, .agb .s-breadcrumb, .agb .s-pagination, .agb .s-navbar-links { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }',
    '.agb .s-list { list-style: none; margin: 0; padding: 0; }',
    '.agb .s-list li { padding: 8px 0; }',
    '.agb table { border-collapse: collapse; width: 100%; }',
    '.agb th, .agb td { text-align: left; padding: 6px 8px; }',
    '.agb .s-x { position: absolute; inset: 0; width: 100%; height: 100%; }',
    '.agb .s-caption { position: relative; z-index: 1; display: flex; align-items: center; justify-content: center; height: 100%; }',
    // height: 100% resolves to nothing under a min-height, so the caption sat at the top.
    '.agb [data-k="image"] > .s-caption, .agb .s-image > .s-caption, .agb .s-video > .s-caption, .agb .s-map > .s-caption, .agb .s-chart > .s-caption { position: absolute; inset: 0; }',
    '.agb img.s-img { display: block; width: 100%; height: auto; max-width: 100%; object-fit: cover; }'
  ].join('\n');

  var WIREFRAME_CSS = [
    '.agb.wf { font-family: ' + UI_SANS + '; color: #222; background: #fff; font-size: 16px; }',
    '.agb.wf .s-heading, .agb.wf .s-button, .agb.wf .s-logo, .agb.wf .s-modal-title, .agb.wf .s-tab, .agb.wf .s-badge, .agb.wf .s-caption { font-family: ' + HAND + '; }',
    '.agb.wf .s-heading { letter-spacing: .01em; }',
    '.agb.wf [data-k="frame"].boxed, .agb.wf .s-card, .agb.wf .s-modal, .agb.wf .s-alert, .agb.wf .s-sidebar { border: 2px solid #333; border-radius: 6px; padding: 12px; background: #fff; }',
    '.agb.wf .s-button { font-size: 1.15em; display: inline-flex; align-items: center; justify-content: center; border: 2px solid #222; border-radius: 8px; padding: 8px 18px; background: #eee; font-weight: 700; }',
    '.agb.wf .s-button.primary { background: #333; color: #fff; }',
    '.agb.wf .s-link { color: #1d4ed8; text-decoration: underline; }',
    '.agb.wf .s-input, .agb.wf .s-select, .agb.wf .s-textarea, .agb.wf .s-search { border: 2px solid #333; border-radius: 4px; padding: 8px 10px; background: #fff; color: #888; min-height: 40px; display: flex; align-items: center; justify-content: space-between; }',
    '.agb.wf .s-textarea { min-height: 96px; align-items: flex-start; }',
    '.agb.wf .s-field { display: flex; flex-direction: column; gap: 4px; }',
    '.agb.wf .s-label { font-size: 14px; color: #444; }',
    '.agb.wf .s-box { width: 18px; height: 18px; border: 2px solid #333; border-radius: 3px; display: inline-block; flex: none; }',
    '.agb.wf .s-box.round { border-radius: 50%; }',
    '.agb.wf .s-box.on { background: #333; box-shadow: inset 0 0 0 3px #fff; }',
    '.agb.wf .s-toggle { width: 40px; height: 22px; border: 2px solid #333; border-radius: 11px; position: relative; flex: none; }',
    '.agb.wf .s-toggle::after { content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: #333; }',
    '.agb.wf .s-heading { font-size: 28px; font-weight: 700; margin: 0; }',
    '.agb.wf .s-paragraph { margin: 0; line-height: 1.5; color: #555; }',
    '.agb.wf .s-scribble { display: block; height: 10px; margin: 8px 0; border-radius: 5px; background: repeating-linear-gradient(90deg, #bbb 0 60%, transparent 60% 64%); }',
    '.agb.wf .s-image, .agb.wf .s-video, .agb.wf .s-map, .agb.wf .s-chart, .agb.wf [data-k="image"]:not([data-static]) { border: 2px solid #333; background: #f3f3f3; min-height: 120px; }',
    '.agb.wf .s-x line { stroke: #999; stroke-width: 2; }',
    '.agb.wf .s-avatar { width: 48px; height: 48px; border-radius: 50%; border: 2px solid #333; background: #eee; flex: none; }',
    '.agb.wf .s-icon { width: 24px; height: 24px; border: 2px solid #333; border-radius: 4px; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; flex: none; }',
    '.agb.wf .s-navbar { display: flex; align-items: center; gap: 16px; border-bottom: 2px solid #333; padding: 12px 0; }',
    '.agb.wf .s-logo { font-weight: 700; font-size: 20px; border: 2px dashed #333; padding: 2px 10px; }',
    '.agb.wf .s-footer { border-top: 2px solid #333; padding: 16px 0; color: #666; display: flex; gap: 16px; flex-wrap: wrap; }',
    '.agb.wf .s-tab { padding: 6px 14px; border: 2px solid #333; border-bottom-width: 0; border-radius: 6px 6px 0 0; background: #eee; }',
    '.agb.wf .s-tab.on { background: #fff; font-weight: 700; }',
    '.agb.wf .s-tabs { border-bottom: 2px solid #333; gap: 4px; }',
    '.agb.wf .s-page { min-width: 32px; padding: 4px 8px; border: 2px solid #333; border-radius: 4px; text-align: center; }',
    '.agb.wf .s-page.on { background: #333; color: #fff; }',
    '.agb.wf .s-badge { display: inline-block; padding: 2px 10px; border: 2px solid #333; border-radius: 999px; font-size: 13px; }',
    '.agb.wf .s-progress { height: 14px; border: 2px solid #333; border-radius: 7px; overflow: hidden; }',
    '.agb.wf .s-progress > i { display: block; height: 100%; width: 60%; background: #333; }',
    '.agb.wf .s-slider { height: 4px; background: #333; position: relative; margin: 12px 0; }',
    '.agb.wf .s-slider > i { position: absolute; left: 40%; top: -8px; width: 18px; height: 18px; border-radius: 50%; border: 2px solid #333; background: #fff; }',
    '.agb.wf .s-list li { border-bottom: 2px dashed #bbb; }',
    '.agb.wf th, .agb.wf td { border: 2px solid #333; }',
    '.agb.wf th { background: #eee; }',
    '.agb.wf .s-alert { border-style: dashed; background: #fafafa; }',
    '.agb.wf .s-modal { box-shadow: 6px 6px 0 #333; }',
    '.agb.wf .s-modal-title { font-weight: 700; font-size: 20px; margin-bottom: 8px; }'
  ].join('\n');

  var HIFI_CSS = [
    '.agb.hifi { font-family: var(--b-font-body); color: var(--b-color-text); background: var(--b-color-canvas); font-size: 16px; }',
    '.agb.hifi [data-k="frame"].boxed, .agb.hifi .s-card, .agb.hifi .s-modal, .agb.hifi .s-sidebar { background: var(--b-color-surface); border: 1px solid var(--b-color-border); border-radius: var(--b-radius-md); padding: 16px; }',
    '.agb.hifi .s-card, .agb.hifi .s-modal { box-shadow: 0 1px 2px rgba(15,23,42,.06), 0 4px 12px rgba(15,23,42,.06); }',
    '.agb.hifi .s-button { display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--b-color-border); border-radius: var(--b-radius-md); padding: 10px 18px; background: var(--b-color-surface); font-weight: 600; font-size: 15px; }',
    '.agb.hifi .s-button.primary { background: var(--b-color-primary); border-color: var(--b-color-primary); color: #fff; }',
    '.agb.hifi .s-link { color: var(--b-color-primary); }',
    '.agb.hifi .s-input, .agb.hifi .s-select, .agb.hifi .s-textarea, .agb.hifi .s-search { border: 1px solid var(--b-color-border); border-radius: var(--b-radius-md); padding: 10px 12px; background: var(--b-color-surface); color: var(--b-color-muted); min-height: 42px; display: flex; align-items: center; justify-content: space-between; }',
    '.agb.hifi .s-textarea { min-height: 96px; align-items: flex-start; }',
    '.agb.hifi .s-field { display: flex; flex-direction: column; gap: 6px; }',
    '.agb.hifi .s-label { font-size: 14px; font-weight: 500; }',
    '.agb.hifi .s-box { width: 18px; height: 18px; border: 1px solid var(--b-color-muted); border-radius: 4px; display: inline-block; flex: none; }',
    '.agb.hifi .s-box.round { border-radius: 50%; }',
    '.agb.hifi .s-box.on { background: var(--b-color-primary); border-color: var(--b-color-primary); }',
    '.agb.hifi .s-toggle { width: 40px; height: 22px; border-radius: 11px; background: var(--b-color-primary); position: relative; flex: none; }',
    '.agb.hifi .s-toggle::after { content: ""; position: absolute; top: 3px; right: 3px; width: 16px; height: 16px; border-radius: 50%; background: #fff; }',
    '.agb.hifi .s-heading { font-family: var(--b-font-heading); font-size: 30px; font-weight: 700; letter-spacing: -0.02em; margin: 0; }',
    '.agb.hifi .s-paragraph { margin: 0; line-height: 1.6; color: var(--b-color-muted); }',
    '.agb.hifi .s-scribble { display: none; }',
    '.agb.hifi .s-image, .agb.hifi .s-video, .agb.hifi .s-map, .agb.hifi .s-chart, .agb.hifi [data-k="image"]:not([data-static]) { background: linear-gradient(135deg, #e0e7ff, #f1f5f9); border-radius: var(--b-radius-md); min-height: 120px; }',
    '.agb.hifi .s-x { display: none; }',
    '.agb.hifi .s-avatar { width: 44px; height: 44px; border-radius: 50%; background: linear-gradient(135deg, #c7d2fe, #a5b4fc); flex: none; }',
    '.agb.hifi .s-icon { width: 24px; height: 24px; border-radius: 6px; background: #e2e8f0; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; flex: none; }',
    '.agb.hifi .s-navbar { display: flex; align-items: center; gap: 20px; padding: 14px 0; border-bottom: 1px solid var(--b-color-border); }',
    '.agb.hifi .s-logo { font-weight: 800; font-size: 20px; color: var(--b-color-primary); }',
    '.agb.hifi .s-footer { border-top: 1px solid var(--b-color-border); padding: 20px 0; color: var(--b-color-muted); display: flex; gap: 20px; flex-wrap: wrap; font-size: 14px; }',
    '.agb.hifi .s-tabs { border-bottom: 1px solid var(--b-color-border); gap: 16px; }',
    '.agb.hifi .s-tab { padding: 8px 2px; color: var(--b-color-muted); border-bottom: 2px solid transparent; }',
    '.agb.hifi .s-tab.on { color: var(--b-color-primary); border-bottom-color: var(--b-color-primary); font-weight: 600; }',
    '.agb.hifi .s-page { min-width: 34px; padding: 6px 10px; border: 1px solid var(--b-color-border); border-radius: 6px; text-align: center; }',
    '.agb.hifi .s-page.on { background: var(--b-color-primary); border-color: var(--b-color-primary); color: #fff; }',
    '.agb.hifi .s-badge { display: inline-block; padding: 2px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #e0e7ff; color: var(--b-color-primary); }',
    '.agb.hifi .s-progress { height: 8px; border-radius: 4px; background: var(--b-color-border); overflow: hidden; }',
    '.agb.hifi .s-progress > i { display: block; height: 100%; width: 60%; background: var(--b-color-primary); }',
    '.agb.hifi .s-slider { height: 4px; border-radius: 2px; background: var(--b-color-border); position: relative; margin: 12px 0; }',
    '.agb.hifi .s-slider > i { position: absolute; left: 40%; top: -7px; width: 18px; height: 18px; border-radius: 50%; background: #fff; border: 2px solid var(--b-color-primary); }',
    '.agb.hifi .s-list li { border-bottom: 1px solid var(--b-color-border); }',
    '.agb.hifi th, .agb.hifi td { border-bottom: 1px solid var(--b-color-border); }',
    '.agb.hifi th { font-size: 13px; color: var(--b-color-muted); font-weight: 600; }',
    '.agb.hifi .s-alert { border-radius: var(--b-radius-md); padding: 12px 16px; background: #eff6ff; border: 1px solid #bfdbfe; }',
    '.agb.hifi .s-modal-title { font-weight: 700; font-size: 20px; margin-bottom: 8px; }'
  ].join('\n');

  return {
    DEFAULT_TOKENS: DEFAULT_TOKENS,
    tokenVars: tokenVars,
    BASE_CSS: BASE_CSS,
    WIREFRAME_CSS: WIREFRAME_CSS,
    HIFI_CSS: HIFI_CSS
  };
});
