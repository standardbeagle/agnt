// The stylesheet of the tab and the viewer.
window.__devtool_part('outbox/outbox-styles', ['outbox/widgets'], function(widgets) {
  'use strict';

  var kit = window.__devtoolKit;
  var T = window.__devtoolTokens;
  var V = (T && T.vars) || {};

  
  function type(role) { return T && T.typeCss ? T.typeCss(role) : 'font: 13px/1.5 system-ui, sans-serif;'; }

  function css() {
    var z = T ? T.z.critical : 2147483647;
    var font = 'font-family: ' + (T ? T.font.sans : 'system-ui, sans-serif') + ';';
    return [
      '.agnt-outbox { ' + font + ' color: ' + V.text + '; }',
      '.agnt-outbox-note { ' + type('meta') + ' color: ' + V.textMuted + '; margin: 0; overflow-wrap: anywhere; }',
      '.agnt-outbox-empty { ' + type('bodyStrong') + ' color: ' + V.text + '; margin: 0 0 4px; }',
      '.agnt-outbox-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }',
      '.agnt-outbox-list { list-style: none; margin: 0 -8px; padding: 0; }',
      '.agnt-outbox-row { display: flex; flex-direction: column; gap: 2px; width: 100%; box-sizing: border-box; padding: 9px 8px; border: 0; border-radius: 8px;' +
        ' background: transparent; color: ' + V.text + '; font: inherit; text-align: left; cursor: pointer; }',
      '.agnt-outbox-row:hover { background: ' + V.hoverBg + '; }',
      '.agnt-outbox-row:focus-visible { outline: 2px solid ' + V.focus + '; outline-offset: -2px; }',
      '.agnt-outbox-list li + li { border-top: 1px solid ' + V.hairline + '; }',
      '.agnt-outbox-row-top { display: flex; gap: 8px; ' + type('meta') + ' color: ' + V.textMuted + '; }',
      '.agnt-outbox-kind { font-weight: 600; color: ' + V.textSecondary + '; }',
      '.agnt-outbox-to { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.agnt-outbox-time { flex: 0 0 auto; font-variant-numeric: tabular-nums; }',
      '.agnt-outbox-subject { ' + type('control') + ' overflow-wrap: anywhere; }',
      '.agnt-outbox-row[data-unread] .agnt-outbox-subject { font-weight: 650; color: ' + V.textStrong + '; }',
      '.agnt-outbox-preview { ' + type('meta') + ' color: ' + V.textMuted + '; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.agnt-outbox-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }',
      // Viewer
      '.agnt-outbox-scrim { position: fixed; inset: 0; z-index: ' + z + '; display: flex; padding: min(4vh, 32px) min(3vw, 40px); box-sizing: border-box; background: ' + V.scrim + '; ' + font + ' }',
      '.agnt-outbox-viewer { container: agnt-outbox / inline-size; display: flex; flex-direction: column; flex: 1 1 auto; max-width: 1180px; min-width: 0; margin: 0 auto; overflow: hidden;' +
        ' border-radius: 12px; background: ' + V.surface + '; color: ' + V.text + '; box-shadow: 0 0 0 1px ' + V.border + ', ' + V.elev3 + '; outline: none; }',
      '.agnt-outbox-viewer[data-compare] { max-width: 1440px; }',
      '.agnt-outbox-head { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px 16px; padding: 14px 16px 12px 20px; border-bottom: 1px solid ' + V.border + '; }',
      '.agnt-outbox-headtext { flex: 1 1 320px; min-width: 0; }',
      '.agnt-outbox-title { ' + type('title') + ' margin: 0 0 2px; color: ' + V.textStrong + '; overflow-wrap: anywhere; }',
      '.agnt-outbox-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }',
      '.agnt-outbox-seg { display: inline-flex; gap: 2px; padding: 2px; border-radius: 8px; background: ' + V.surfaceInset + '; }',
      '.agnt-outbox-seg .agnt-btn[aria-pressed="true"] { background: ' + V.surface + '; color: ' + V.textStrong + '; box-shadow: ' + V.elev1 + ', 0 0 0 1px ' + V.hairline + '; }',
      '.agnt-outbox-banner { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 16px 8px 20px; ' + type('control') + ' background: ' + V.successBg + '; color: ' + V.successFg + '; }',
      '.agnt-outbox-banner[hidden] { display: none; }',
      '.agnt-outbox-banner > span { margin-right: auto; font-weight: 600; }',
      '.agnt-outbox-main { display: flex; flex: 1 1 auto; min-height: 0; }',
      '.agnt-outbox-paper { flex: 1 1 auto; min-width: 0; overflow: auto; padding: 20px; background: ' + V.surfaceInset + '; }',
      '[data-compare] .agnt-outbox-paper { display: flex; gap: 20px; align-items: flex-start; }',
      '.agnt-outbox-col { flex: 1 1 0; min-width: 0; }',
      '.agnt-outbox-coltitle { ' + type('control') + ' font-weight: 650; margin: 0 0 8px; color: ' + V.textStrong + '; }',
      '.agnt-outbox-stage { position: relative; margin: 0 auto; background: #fff; box-shadow: 0 0 0 1px ' + V.hairline + '; }',
      '.agnt-outbox-stage[data-phone] { max-width: 375px; }',
      '.agnt-outbox-frame { display: block; width: 100%; height: 320px; border: 0; background: #fff; color-scheme: light; }',
      '.agnt-outbox-layer { position: absolute; inset: 0; cursor: crosshair; touch-action: pan-y; }',
      '.agnt-outbox-fail { margin: 0; padding: 20px; ' + type('body') + ' color: #7f1d1d; }',
      '.agnt-outbox-hover, .agnt-outbox-mark { position: absolute; box-sizing: border-box; pointer-events: none; border-radius: 3px; }',
      '.agnt-outbox-hover { box-shadow: 0 0 0 2px #6366f1; }',
      '.agnt-outbox-mark { background: rgba(220, 38, 38, 0.10); box-shadow: 0 0 0 2px #dc2626; }',
      '.agnt-outbox-num { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 20px; height: 20px; border-radius: 50%;' +
        ' background: #b91c1c; color: #fff; font: 700 12px/1 ' + (T ? T.font.sans : 'system-ui') + '; }',
      '.agnt-outbox-mark .agnt-outbox-num { position: absolute; left: -10px; top: -10px; box-shadow: 0 0 0 2px #fff; }',
      '.agnt-outbox-side { flex: 0 0 300px; box-sizing: border-box; overflow: auto; padding: 16px; border-left: 1px solid ' + V.border + '; }',
      '.agnt-outbox-notes { list-style: none; margin: 0; padding: 0; }',
      '.agnt-outbox-item { display: flex; gap: 10px; padding: 10px 0; }',
      '.agnt-outbox-item + .agnt-outbox-item { border-top: 1px solid ' + V.hairline + '; }',
      '.agnt-outbox-itembody { flex: 1 1 auto; min-width: 0; }',
      '.agnt-outbox-quote { ' + type('meta') + ' color: ' + V.textMuted + '; margin: 0 0 6px; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }',
      '.agnt-outbox-said { ' + type('control') + ' margin: 0; overflow-wrap: anywhere; }',
      '.agnt-outbox-field { display: block; width: 100%; box-sizing: border-box; resize: vertical; padding: 7px 9px; border: 1px solid ' + V.border + '; border-radius: 6px;' +
        ' background: ' + V.surface + '; color: ' + V.text + '; ' + type('control') + ' }',
      '.agnt-outbox-field:focus-visible { outline: 2px solid ' + V.focus + '; outline-offset: 0; }',
      '.agnt-outbox-field::placeholder { color: ' + V.textMuted + '; opacity: 1; }',
      '.agnt-outbox-foot { display: flex; flex-direction: column; align-items: stretch; gap: 8px; margin-top: 8px; }',
      '.agnt-outbox-headers { border-collapse: collapse; ' + type('mono') + ' }',
      '.agnt-outbox-headers th { text-align: left; vertical-align: top; padding: 3px 16px 3px 0; white-space: nowrap; color: ' + V.textSecondary + '; }',
      '.agnt-outbox-headers td { padding: 3px 0; overflow-wrap: anywhere; white-space: pre-wrap; }',
      '.agnt-outbox-checks { max-width: 900px; margin: 0 auto; padding: 16px 20px; border-radius: 8px; background: ' + V.surface + '; box-shadow: 0 0 0 1px ' + V.hairline + '; }',
      '.agnt-outbox-checks .agnt-outbox-coltitle { margin-top: 16px; }',
      '.agnt-outbox-summary { margin: 0; padding-left: 18px; ' + type('control') + ' }',
      '.agnt-outbox-check { width: 100%; border-collapse: collapse; ' + type('control') + ' }',
      '.agnt-outbox-check th, .agnt-outbox-check td { text-align: left; vertical-align: top; padding: 6px 12px 6px 0; border-top: 1px solid ' + V.hairline + '; }',
      '.agnt-outbox-check th { white-space: nowrap; color: ' + V.textSecondary + '; font-weight: 600; }',
      '.agnt-outbox-result { white-space: nowrap; font-weight: 600; color: ' + V.textSecondary + '; }',
      '.agnt-outbox-result[data-result="error"] { color: #b91c1c; } .agnt-outbox-result[data-result="warning"] { color: #a16207; }',
      '.agnt-outbox-url { overflow-wrap: anywhere; ' + type('mono') + ' }',
      '.agnt-outbox-problem { ' + type('meta') + ' color: #b91c1c; margin: 2px 0 0; overflow-wrap: anywhere; }',
      // Narrow: the corrections go under the message.
      '@container agnt-outbox (max-width: 760px) {',
      '  .agnt-outbox-main { flex-direction: column; overflow: auto; } .agnt-outbox-paper { flex: 0 0 auto; padding: 12px; overflow: visible; }',
      '  .agnt-outbox-side { flex: 0 0 auto; border-left: 0; border-top: 1px solid ' + V.border + '; }',
      '  .agnt-outbox-viewer[data-compare] .agnt-outbox-paper, .agnt-outbox-paper { flex-wrap: wrap; } .agnt-outbox-col { flex: 1 1 100%; } }'
    ].join('\n');
  }

  function adoptCss(node) {
    var root = node.getRootNode ? node.getRootNode() : document;
    var host = root.head || (root.nodeType === 9 ? root.documentElement : root);
    if (!host.querySelector || host.querySelector('#__devtool-outbox-css')) return;
    var style = widgets.el('style', null, css());
    style.id = '__devtool-outbox-css';
    host.appendChild(style);
    if (kit && kit.adopt) kit.adopt(root);
  }

  return {
    adoptCss: adoptCss
  };
});
