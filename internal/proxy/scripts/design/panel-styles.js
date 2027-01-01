// The stylesheets of the Design panel and of its overlay.
window.__devtool_part('design/panel-styles', [], function() {
  'use strict';

  function tok() { return window.__devtoolTokens || null; }
  var designZ = window.__devtoolTokens ? window.__devtoolTokens.z :
    { highlight: 2147483640, overlay: 2147483642, annotation: 2147483643, panel: 2147483644, critical: 2147483647 };
  function cv(key) { var t = tok(); return (t && t.vars && t.vars[key]) || 'currentColor'; }
  function typeCss(role) { var t = tok(); return t ? t.typeCss(role) : 'font: 13px/18px system-ui, sans-serif;'; }
  function material(level) { var t = tok(); return t ? t.material(level) : 'background: Canvas; color: CanvasText; border: 1px solid GrayText;'; }
  function dur(name) { var t = tok(); return 'var(--agnt-dur-' + name + ', ' + (t ? t.dur[name] : 180) + 'ms)'; }
  function ease(name) { var t = tok(); return 'var(--agnt-ease-' + name + ', ' + (t ? t.ease[name] : 'ease') + ')'; }

  function panelCSS() {
    return [
      ':host{all:initial}',
      '.dock{position:fixed;right:16px;bottom:16px;z-index:' + designZ.panel + ';box-sizing:border-box;width:480px;max-width:calc(100vw - 24px);max-height:80vh;' +
        'display:flex;flex-direction:column;overflow:hidden;border-radius:14px;' + material('floating') + typeCss('control') +
        '-webkit-font-smoothing:antialiased;outline:none;animation:dz-in ' + dur('slow') + ' ' + ease('emphasized') + ' both}',
      '.dock *{box-sizing:border-box}',
      '.dock[data-leaving]{opacity:0;transform:translateY(4px);transition:opacity ' + dur('fast') + ' ' + ease('exit') + ',transform ' + dur('fast') + ' ' + ease('exit') + '}',
      // The kit mode shell, docked as the panel's header row.
      '.dock .agnt-shell{position:static;transform:none;left:auto;width:auto;max-width:none;min-height:44px;margin:0;padding:8px 8px 8px 10px;border:0;border-radius:0;' +
        'box-shadow:none;background:transparent;-webkit-backdrop-filter:none;backdrop-filter:none;animation:none;border-bottom:1px solid ' + cv('hairline') + '}',
      '.dock .agnt-shell-grip{cursor:grab}',
      '.dock[data-pinned] .agnt-shell-grip{color:' + cv('accentFg') + '}',
      '.dock .agnt-shell-tools{justify-content:flex-end}',
      '.seg{display:inline-flex;flex-wrap:wrap;gap:2px;padding:2px;border-radius:8px;background:' + cv('chipBg') + '}',
      '.seg .agnt-btn{height:26px;padding:0 8px}',
      // The mode name never clips ("Desig"); the tools give way first.
      '.dock .agnt-shell-mode{flex:none}',
      '.seg .agnt-btn[aria-pressed="true"]{background:' + cv('surface') + ';color:' + cv('textStrong') + ';box-shadow:' + cv('elev1') + ';border-color:' + cv('hairline') + '}',
      // Option row.
      '.opt{display:flex;align-items:center;gap:10px;padding:10px 12px 4px}',
      '.stp{flex:none;display:inline-flex;align-items:center;border:1px solid ' + cv('border') + ';border-radius:8px;overflow:hidden}',
      '.stp .agnt-btn{border-radius:0;height:28px;width:28px}',
      '.stp .prev .agnt-icon{transform:scaleX(-1)}',
      '.cnt{min-width:46px;text-align:center;' + typeCss('meta') + 'font-weight:600;font-variant-numeric:tabular-nums;color:' + cv('text') + '}',
      '.ttl{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}',
      '.name{' + typeCss('title') + 'color:' + cv('textStrong') + ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.name.fade{animation:dz-fade ' + dur('fast') + ' ' + ease('standard') + '}',
      '.meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;' + typeCss('caption') + 'color:' + cv('textSecondary') + '}',
      '.meta .tgt{white-space:nowrap}',
      '.cap{padding:0 12px;' + typeCss('caption') + 'color:' + cv('textMuted') + ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.cap:empty{display:none}',
      // Checks.
      '.checks{display:flex;flex-direction:column;gap:8px;padding:8px 12px 0}',
      '.checks:empty{display:none}',
      '.guard,.check{border-radius:10px;padding:8px 10px;display:none}',
      '.guard.on,.check.on{display:block}',
      '.guard{border:1px solid ' + cv('dangerBorder') + ';background:' + cv('dangerBg') + '}',
      '.guard.min{border-color:' + cv('hairline') + ';background:' + cv('chipBg') + ';padding:6px 10px}',
      '.guard.min .g-sub,.guard.min .chips{display:none}',
      '.check{border:1px solid ' + cv('warningBorder') + ';background:' + cv('warningBg') + '}',
      '.g-hd{display:flex;align-items:center;gap:8px;' + typeCss('control') + 'font-weight:600;color:' + cv('textStrong') + ';cursor:pointer}',
      '.check .g-hd{cursor:default}',
      '.g-hd .agnt-icon{flex:none}',
      '.guard .g-hd .agnt-icon{color:' + cv('dangerFg') + '}',
      '.guard.min .g-hd .agnt-icon{color:' + cv('textMuted') + '}',
      '.check .g-hd .agnt-icon{color:' + cv('warningFg') + '}',
      '.g-hd .chev{transition:transform ' + dur('fast') + ' ' + ease('standard') + '}',
      '.guard:not(.min) .g-hd .chev{transform:rotate(90deg)}',
      '.g-t{flex:1;min-width:0}',
      '.g-sub{' + typeCss('meta') + 'color:' + cv('textSecondary') + ';margin:4px 0 6px 24px}',
      '.g-list{margin:4px 0 0 24px;padding:0;list-style:none;' + typeCss('meta') + 'color:' + cv('text') + '}',
      '.g-list li{margin:2px 0}',
      '.g-act{margin:8px 0 0 24px;display:flex;gap:8px}',
      '.chips{display:flex;flex-wrap:wrap;gap:6px;margin-left:24px}',
      '.chip{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px 0 5px;border-radius:999px;' + typeCss('mono') +
        'font-size:12px;background:' + cv('surface') + ';border:1px solid ' + cv('hairline') + ';white-space:nowrap;color:' + cv('text') + ';cursor:pointer}',
      '.chip .bad{color:' + cv('textSecondary') + '}',
      '.chip .arr{color:' + cv('textMuted') + '}',
      '.chip .good{color:' + cv('textStrong') + '}',
      '.sw{flex:none;display:inline-block;width:14px;height:14px;border-radius:50%;box-shadow:inset 0 0 0 1px ' + cv('shieldInner') + '}',
      '.aa{flex:none;font-family:inherit;font-weight:600;font-size:12px;color:' + cv('textSecondary') + '}',
      // Side / overlay preview: specimens at the element's real width.
      '.body{display:flex;flex-direction:column;gap:10px;padding:10px 12px 0;overflow:auto}',
      '.body:empty{display:none}',
      '.pv{min-width:0}',
      '.pv-cap{display:flex;justify-content:space-between;gap:8px;margin:0 2px 4px;' + typeCss('caption') + 'color:' + cv('textSecondary') + '}',
      '.pv-cap b{font-weight:600;color:' + cv('textStrong') + '}',
      '.pv-cap .w{font-variant-numeric:tabular-nums;color:' + cv('textMuted') + '}',
      '.stage{border-radius:10px;overflow:hidden;box-shadow:0 0 0 1px ' + cv('hairline') + '}',
      '.frender{border:0;display:block;transform-origin:0 0}',
      // Ship receipt.
      '.rcpt{padding:10px 12px 0}',
      '.rcpt:empty{display:none}',
      // Composer.
      '.comp{display:flex;gap:8px;padding:10px 12px 0}',
      '.in{flex:1;min-width:0;height:32px;border:1px solid ' + cv('border') + ';border-radius:6px;padding:0 10px;' + typeCss('body') +
        'color:' + cv('text') + ';background:' + cv('surfaceInset') + ';outline:none;margin:0}',
      '.in::placeholder{color:' + cv('textMuted') + '}',
      '.in:focus-visible{border-color:' + cv('focus') + ';box-shadow:0 0 0 2px ' + cv('accentBg') + '}',
      '.comp .agnt-btn{height:32px}',
      // Status: one whole sentence, wraps, never truncated.
      '.st{padding:4px 12px 0}',
      // Footer: pager · what the options are held to.
      '.foot{display:flex;align-items:center;gap:12px;padding:8px 12px;margin-top:8px;border-top:1px solid ' + cv('hairline') + ';background:' + cv('chipBg') + '}',
      '.dots{flex:none;display:flex;align-items:center;gap:8px}',
      '.dot{position:relative;width:10px;height:10px;padding:0;margin:0;border-radius:99px;border:0;cursor:pointer;opacity:.6;background:' + cv('textMuted') +
        ';transition:width ' + dur('fast') + ' ' + ease('standard') + ',opacity ' + dur('fast') + ' ' + ease('standard') + ',background-color ' + dur('fast') + ' ' + ease('standard') + '}',
      '.dot::before{content:"";position:absolute;inset:-6px -3px}',
      '.dot.instant{background:' + cv('accent') + '}',
      '.dot.agent{background:' + cv('agent') + '}',
      '.dot.draft{background:' + cv('warning') + '}',
      '.dot.on{width:20px;opacity:1}',
      '.dot.flag{box-shadow:0 0 0 2px ' + cv('warning') + '}',
      '.dot:focus-visible{outline:2px solid ' + cv('focus') + ';outline-offset:3px}',
      '.dot.ghost{cursor:default;background:transparent;box-shadow:inset 0 0 0 1px ' + cv('agentFg') + ';animation:dz-pulse 1.2s ' + ease('standard') + ' infinite}',
      '.dsep{width:1px;height:12px;background:' + cv('border') + '}',
      '.more{' + typeCss('caption') + 'color:' + cv('textMuted') + ';font-variant-numeric:tabular-nums}',
      '.grow{flex:1}',
      '.scheme{flex:none;display:inline-flex;align-items:center;gap:4px;' + typeCss('caption') + 'color:' + cv('textSecondary') + ';white-space:nowrap}',
      '.scheme .sw{width:12px;height:12px}',
      '.scheme .sl{margin-left:4px;font-variant-numeric:tabular-nums}',
      '.keys{display:flex;flex-wrap:wrap;gap:4px 12px;padding:6px 12px 0;' + typeCss('caption') + 'color:' + cv('textMuted') + '}',
      '.keys:empty{display:none}',
      '.keys span{display:inline-flex;align-items:center;gap:4px}',
      // Collapsed: every dock position covered content, so only the header,
      // option row and composer stay.
      '.dock[data-compact] .checks,.dock[data-compact] .body,.dock[data-compact] .foot,.dock[data-compact] .keys,.dock[data-compact] .cap{display:none}',
      '@keyframes dz-in{from{opacity:0;transform:translateY(4px) scale(.98)}to{opacity:1;transform:none}}',
      '@keyframes dz-fade{from{opacity:.2}to{opacity:1}}',
      '@keyframes dz-pulse{0%,100%{opacity:1}50%{opacity:.35}}',
      '@media (prefers-reduced-motion: reduce){.dock,.name.fade,.dot,.dot.ghost,.g-hd .chev{animation:none!important;transition:none!important}}'
    ].join('');
  }

  // The page-side layer: the selection ring, the compare scrubber and the
  // overlay preview, in their own shadow host so app CSS never reaches them.
  function overlayCSS() {
    return ':host{all:initial}' +
      '.ring{position:fixed;box-sizing:border-box;pointer-events:none;z-index:' + designZ.highlight + ';border:1.5px solid ' + cv('accentFg') +
        ';box-shadow:0 0 0 1px ' + cv('shieldOuter') + ',0 0 0 4px ' + cv('accentBg') + ';display:none;' +
        'transition:opacity ' + dur('slow') + ' ' + ease('standard') + ',border-color ' + dur('fast') + ' ' + ease('standard') + '}' +
      '.ring.dim{opacity:.45}' +
      '.ring.draft{border-style:dashed}' +
      '.ring.flag{border-color:' + cv('warningFg') + ';box-shadow:0 0 0 1px ' + cv('shieldOuter') + ',0 0 0 4px ' + cv('warningBg') + '}' +
      '.ring-tag{position:absolute;right:-1.5px;bottom:calc(100% + 6px);max-width:calc(100% + 3px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block;padding:3px 8px;border-radius:6px;' +
        'background:' + cv('accentFg') + ';color:' + cv('onTone') + ';' + typeCss('micro') + 'white-space:nowrap;box-shadow:0 0 0 1px ' + cv('shieldOuter') + '}' +
      '.ring.flag .ring-tag{background:' + cv('warningFg') + '}' +
      '.ring.below .ring-tag{bottom:auto;top:calc(100% + 6px)}' +
      '.ol{position:fixed;z-index:' + designZ.panel + ';overflow:visible;border-radius:6px;outline:2px solid ' + cv('accentFg') + ';outline-offset:2px;box-shadow:' + cv('elev3') + '}' +
      '.frender{border:0;display:block}' +
      '.ol-tag{position:absolute;left:0;top:-28px;padding:3px 8px;border-radius:6px;background:' + cv('accentFg') + ';color:' + cv('onTone') + ';' + typeCss('micro') + 'white-space:nowrap}' +
      '.cmp{position:fixed;z-index:' + designZ.annotation + ';pointer-events:none;display:none}' +
      '.cmp-orig{position:absolute;left:0;top:0;overflow:hidden;will-change:clip-path}' +
      '.cmp-orig.spring{transition:clip-path 220ms cubic-bezier(.2,.9,.3,1.2)}' +
      '.cmp-div{position:absolute;top:-8px;bottom:-8px;width:2px;margin-left:-1px;background:' + cv('accentFg') + ';box-shadow:0 0 0 1px ' + cv('shieldOuter') + ';pointer-events:auto;cursor:ew-resize;touch-action:none;outline:none}' +
      '.cmp-div.spring{transition:left 220ms cubic-bezier(.2,.9,.3,1.2)}' +
      '.cmp-grip{position:absolute;top:50%;left:50%;width:24px;height:24px;transform:translate(-50%,-50%);border-radius:50%;background:' + cv('surface') +
        ';border:2px solid ' + cv('accentFg') + ';box-shadow:' + cv('elev2') + ';display:grid;place-items:center;color:' + cv('accentFg') + '}' +
      '.cmp-div:focus-visible .cmp-grip{outline:2px solid ' + cv('focus') + ';outline-offset:2px}' +
      '.cmp-tag{position:absolute;top:-28px;padding:3px 8px;border-radius:6px;' + typeCss('micro') + 'white-space:nowrap;box-shadow:0 0 0 1px ' + cv('shieldOuter') + '}' +
      '.cmp-tag.l{left:0;background:' + cv('surface') + ';color:' + cv('textStrong') + '}' +
      '.cmp-tag.r{right:0;background:' + cv('accentFg') + ';color:' + cv('onTone') + '}' +
      '@media (prefers-reduced-motion: reduce){.ring,.cmp-orig.spring,.cmp-div.spring{transition:none!important}}';
  }

  return {
    panelCSS: panelCSS,
    overlayCSS: overlayCSS
  };
});
