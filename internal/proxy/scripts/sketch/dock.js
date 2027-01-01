// The dock: its tools, its style and More popovers, and where it sits.
window.__devtool_part('sketch/dock', [
  'sketch/ink-colors', 'sketch/drawing-state', 'sketch/tool-set', 'sketch/text-font',
  'sketch/sketch-elements', 'sketch/hints', 'sketch/text-editing', 'sketch/voice-notes',
  'sketch/history', 'sketch/gestures', 'sketch/keyboard', 'sketch/page-room', 'sketch/painting',
  'sketch/page-targets', 'sketch/picture', 'sketch/session'
], function(
  inkColors, drawingState, toolSet, textFont, sketchElements, hints, textEditing, voiceNotes, history,
  gestures, keyboard, pageRoom, painting, pageTargets, picture, session
) {
  'use strict';

  var T = window.__devtoolTokens || null;
  var V = T ? T.vars : null;
  var SK_Z = T ? T.z : { overlay: 2147483600, annotation: 2147483620, panel: 2147483644, toast: 2147483645, critical: 2147483647 };
  function kit() { return window.__devtoolKit || null; }

  
  function v(name, fallback) { return (V && V[name]) || fallback; }
  function typeCss(role, fallback) { return T && T.typeCss ? T.typeCss(role) : fallback; }

  function sheet() {
    var r = [];
    var raised = T && T.material ? T.material('raised') : 'background: #fff; border: 1px solid #ddd;';
    var floating = T && T.material ? T.material('floating') : raised;
    r.push('#__devtool-sketch { position: fixed; inset: 0; z-index: ' + SK_Z.panel + '; background: transparent; font-family: ' + textFont.SANS_FAMILY + '; }');
    r.push('#__devtool-sketch-canvas { position: absolute; top: 0; left: 0; cursor: crosshair; touch-action: none; }');
    // The dock: the kit shell, narrowed. Tool buttons are 32px.
    r.push('#__devtool-sketch .agnt-shell { max-width: min(600px, calc(100vw - 24px)); }');
    r.push('#__devtool-sketch .agnt-shell-tools .agnt-btn[data-icon-only] { width: 32px; height: 32px; }');
    r.push('#__devtool-sketch .agnt-shell-tools .agnt-btn[data-tool][aria-pressed="true"] .agnt-icon { color: var(--sk-ink, currentColor); }');
    r.push('#__devtool-sketch .sk-sep { width: 1px; align-self: stretch; margin: 6px 2px; background: ' + v('hairline', 'rgba(127,127,127,.3)') + '; flex-shrink: 0; }');
    r.push('.sk-styleface { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; }');
    r.push('.sk-styleface-dot { width: 14px; height: 14px; border-radius: 50%; box-shadow: 0 0 0 1px ' + v('shieldOuter', 'rgba(0,0,0,.4)') + ', 0 0 0 2px ' + v('shieldInner', 'rgba(255,255,255,.5)') + '; }');
    r.push('.sk-styleface-bar { position: absolute; left: 1px; right: 1px; bottom: -3px; border-radius: 2px; background: currentColor; }');
    // Popovers hang off the dock and follow it when it is dragged.
    r.push('.sk-pop { box-sizing: border-box; position: absolute; top: calc(100% + 8px); z-index: 2; width: 264px; padding: 12px; border-radius: ' + ((T && T.radius && T.radius.md) || '10px') + '; ' + raised + ' ' + typeCss('control', 'font-size: 13px;') + ' }');
    r.push('.agnt-shell[data-edge="bottom"] .sk-pop { top: auto; bottom: calc(100% + 8px); }');
    r.push('.sk-pop[hidden] { display: none; }');
    r.push('.sk-pop-label { display: block; margin: 12px 0 6px; ' + typeCss('micro', 'font-size: 12px; font-weight: 600;') + ' color: ' + v('textMuted', '#64748b') + '; text-transform: uppercase; }');
    r.push('.sk-pop-label:first-child { margin-top: 0; }');
    r.push('.sk-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }');
    r.push('.__devtool-sketch-swatch { position: relative; box-sizing: border-box; width: 28px; height: 28px; padding: 0; border-radius: 50%; cursor: pointer; border: 1px solid ' + v('hairline', 'rgba(127,127,127,.35)') + '; background: var(--sk-swatch); display: inline-flex; align-items: center; justify-content: center; color: var(--sk-on, #fff); transition: transform ' + ((T && T.dur && T.dur.fast) || 120) + 'ms; }');
    r.push('.__devtool-sketch-swatch .agnt-icon { opacity: 0; }');
    r.push('.__devtool-sketch-swatch[aria-pressed="true"] { transform: scale(1.12); box-shadow: 0 0 0 2px ' + v('surface', '#fff') + ', 0 0 0 4px var(--sk-swatch); }');
    r.push('.__devtool-sketch-swatch[aria-pressed="true"] .agnt-icon { opacity: 1; }');
    r.push('.__devtool-sketch-swatch:focus-visible { outline: 2px solid ' + v('focus', '#6366f1') + '; outline-offset: 4px; }');
    r.push('.sk-seg { display: flex; gap: 2px; padding: 2px; border-radius: 8px; background: ' + v('surfaceInset', 'rgba(127,127,127,.12)') + '; }');
    r.push('.sk-seg button { flex: 1; height: 28px; padding: 0 6px; border: 0; border-radius: 6px; background: transparent; color: ' + v('textSecondary', '#475569') + '; cursor: pointer; font: inherit; font-variant-numeric: tabular-nums; white-space: nowrap; }');
    r.push('.sk-seg button[aria-pressed="true"] { background: ' + v('surface', '#fff') + '; color: ' + v('textStrong', '#0f172a') + '; box-shadow: 0 0 0 1px ' + v('selectedBorder', 'rgba(99,102,241,.4)') + ', ' + v('elev1', '0 1px 2px rgba(0,0,0,.1)') + '; }');
    r.push('.sk-seg button:focus-visible { outline: 2px solid ' + v('focus', '#6366f1') + '; outline-offset: 1px; }');
    r.push('.sk-menu-tools { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }');
    r.push('.sk-menu-tools .agnt-btn { justify-content: flex-start; width: 100%; }');
    r.push('.sk-keys { margin-top: 12px; ' + typeCss('caption', 'font-size: 12px;') + ' color: ' + v('textMuted', '#64748b') + '; }');
    // Hint pill (the kit's .agnt-hint), quiet once the user is drawing.
    r.push('#__devtool-sketch-hint { transition: opacity ' + ((T && T.dur && T.dur.slow) || 240) + 'ms; }');
    r.push('#__devtool-sketch-hint[data-quiet] { opacity: 0; }');
    r.push('#__devtool-sketch-hint[data-tone="warning"] { color: ' + v('warningFg', '#b45309') + '; }');
    // Live tags: size readout, target lock, interpretation, arrow relation.
    r.push('.sk-tag { position: absolute; z-index: 1; pointer-events: none; box-sizing: border-box; max-width: 420px; padding: 3px 8px; border-radius: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; ' +
      floating + ' ' + typeCss('caption', 'font-size: 12px;') + ' font-weight: 600; }');
    r.push('.sk-tag[data-kind="readout"] { font-family: ' + textFont.MONO_FAMILY + '; font-variant-numeric: tabular-nums; font-weight: 500; padding: 2px 6px; border-radius: 4px; }');
    r.push('.sk-tag[data-kind="lock"] { color: ' + v('accentFg', '#4338ca') + '; }');
    r.push('.sk-tag[hidden], .sk-lock[hidden] { display: none; }');
    r.push('.sk-lock { position: absolute; pointer-events: none; box-sizing: border-box; border: 1.5px dashed ' + v('accent', '#6366f1') + '; border-radius: 6px; box-shadow: 0 0 0 1px ' + v('shieldOuter', 'rgba(0,0,0,.35)') + '; }');
    r.push('.__devtool-sketch-text-input { position: absolute; background: transparent; border: none; border-bottom: 1.5px dashed currentColor; border-radius: 0; outline: none; padding: 0; margin: 0; min-width: 24px; caret-color: currentColor; }');
    r.push('.__devtool-sketch-text-input::placeholder { color: currentColor; opacity: 0.4; }');
    r.push('.sk-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }');
    // Ghost / compare.
    r.push('#__devtool-sketch-ghost { position: fixed; inset: 0; pointer-events: none; z-index: ' + SK_Z.annotation + '; transition: opacity ' + ((T && T.dur && T.dur.deliberate) || 360) + 'ms; }');
    r.push('#__devtool-sketch-ghost[data-leaving] { opacity: 0; }');
    r.push('#__devtool-sketch-ghost canvas { position: absolute; top: 0; left: 0; }');
    r.push('.sk-ghost-tag { position: absolute; transform: translateY(calc(-100% - 6px)); pointer-events: none; }');
    r.push('.sk-ghost-hit { position: absolute; box-sizing: border-box; border: 1.5px solid ' + v('successFg', '#15803d') + '; border-radius: 8px; box-shadow: 0 0 0 1px ' + v('shieldOuter', 'rgba(0,0,0,.35)') + ', 0 0 0 4px ' + v('successBg', 'rgba(22,163,74,.12)') + '; }');
    r.push('#__devtool-sketch-compare { box-sizing: border-box; position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: ' + SK_Z.panel + '; display: flex; align-items: center; gap: 10px; max-width: calc(100vw - 32px); padding: 6px 6px 6px 12px; border-radius: ' + ((T && T.radius && T.radius.lg) || '14px') + '; ' + floating + ' ' + typeCss('meta', 'font-size: 13px;') + ' pointer-events: auto; font-family: ' + textFont.SANS_FAMILY + '; }');
    r.push('#__devtool-sketch-compare .sk-compare-text { color: ' + v('text', '#0f172a') + '; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }');
    r.push('#__devtool-sketch-compare .sk-compare-text b { font-weight: 600; color: ' + v('textStrong', '#0f172a') + '; }');
    r.push('#__devtool-sketch-compare .agnt-icon { color: ' + v('accent', '#6366f1') + '; flex-shrink: 0; }');
    return r.join('\n');
  }

  function isMacPlatform() {
    var k = kit();
    if (k && k.isMac) return k.isMac();
    try { return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || ''); } catch (e) { return false; }
  }

  function tagEl(kind, id) {
    var t = document.createElement('div');
    t.className = 'sk-tag';
    t.id = id;
    t.setAttribute('data-kind', kind);
    t.hidden = true;
    return t;
  }

  function sizeCanvas() {
    var c = drawingState.sketchState.canvas;
    if (!c) return;
    var dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    var w = window.innerWidth, h = window.innerHeight;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    c.style.width = w + 'px';
    c.style.height = h + 'px';
    drawingState.sketchState.dpr = dpr;
  }

  function sep() {
    var s = document.createElement('span');
    s.className = 'sk-sep';
    s.setAttribute('aria-hidden', 'true');
    return s;
  }

  function createToolbar(container) {
    var k = kit();
    var ui = drawingState.sketchState.ui;
    var shell = k.modeShell({
      mode: 'sketch',
      label: 'Sketch',
      icon: 'pen',
      id: '__devtool-sketch-toolbar',
      mount: container,
      primary: { label: 'Attach sketch', icon: 'paperclip', onClick: function() { session.saveAndClose(); } },
      onClose: function(reason) {
        if (!drawingState.sketchState.shell) return; // close() is already tearing down
        drawingState.sketchState.shell = null;
        session.close(reason);
      }
    });
    drawingState.sketchState.shell = shell;
    drawingState.sketchState.toolbar = shell.el;
    shell.el.setAttribute('aria-label', 'Sketch tools');

    // Attach: the dock's one primary action. The id and a visually hidden
    // "Done" keep the long-standing selectors working.
    var primary = shell.primaryButton;
    primary.id = '__devtool-sketch-done';
    primary.setAttribute('aria-label', 'Attach sketch');
    primary.title = 'Attach sketch to your message (' + (isMacPlatform() ? '⌘↵' : 'Ctrl+Enter') + ')';
    var legacy = document.createElement('span');
    legacy.className = 'sk-sr';
    legacy.textContent = 'Done';
    primary.appendChild(legacy);
    ui.primary = primary;

    var closeBtn = shell.closeButton;
    closeBtn.id = '__devtool-sketch-close';
    // Close with shapes on the page asks once instead of discarding.
    closeBtn.addEventListener('click', function(e) {
      if (drawingState.sketchState.elements.length && !keyboard.escArmed()) {
        e.stopImmediatePropagation();
        e.preventDefault();
        keyboard.armDiscard();
      }
    }, true);

    var tools = shell.tools;
    toolSet.DOCK_TOOLS.forEach(function(id) {
      var t = toolSet.TOOLS[id];
      var b = k.button({ icon: t.icon, iconOnly: true, label: t.name, kbd: t.key, variant: 'ghost', pressed: false,
        onClick: function() { gestures.setTool(id); } });
      b.id = '__devtool-tool-' + id;
      b.setAttribute('data-tool', id);
      tools.appendChild(b);
    });
    tools.appendChild(sep());

    // Style: one button showing the current ink and weight; the popover
    // holds the swatches, stroke, text size and fill.
    var styleBtn = k.button({ iconOnly: true, label: 'Ink, stroke and text size', variant: 'ghost', pressed: false,
      onClick: function() { togglePopover('style'); } });
    styleBtn.id = '__devtool-sketch-style';
    styleBtn.setAttribute('aria-haspopup', 'dialog');
    var face = document.createElement('span');
    face.className = 'sk-styleface';
    face.setAttribute('aria-hidden', 'true');
    var dot = document.createElement('span');
    dot.className = 'sk-styleface-dot';
    var bar = document.createElement('span');
    bar.className = 'sk-styleface-bar';
    face.appendChild(dot);
    face.appendChild(bar);
    styleBtn.appendChild(face);
    ui.styleBtn = styleBtn;
    ui.styleDot = dot;
    ui.styleBar = bar;
    tools.appendChild(styleBtn);

    ui.undoBtn = k.button({ icon: 'undo', iconOnly: true, label: 'Undo', kbd: 'Mod+Z', variant: 'ghost', onClick: history.undo });
    ui.undoBtn.id = '__devtool-sketch-undo';
    tools.appendChild(ui.undoBtn);

    ui.moreBtn = k.button({ icon: 'more', iconOnly: true, label: 'More tools', variant: 'ghost', pressed: false,
      onClick: function() { togglePopover('more'); } });
    ui.moreBtn.id = '__devtool-sketch-more';
    ui.moreBtn.setAttribute('aria-haspopup', 'dialog');
    tools.appendChild(ui.moreBtn);

    createStylePopover(shell.el);
    createMorePopover(shell.el);

    // Re-read the edge after the user drags the dock by its grip.
    var grip = shell.el.querySelector('.agnt-shell-grip');
    if (grip) {
      grip.title = 'Move toolbar';
      grip.addEventListener('pointerdown', function() {
        var up = function() {
          window.removeEventListener('pointerup', up, true);
          var r = shell.el.getBoundingClientRect();
          setEdge(r.top + r.height / 2 > window.innerHeight / 2 ? 'bottom' : 'top');
          hints.positionHint();
        };
        window.addEventListener('pointerup', up, true);
      });
    }

    // Escape guard: sits above the shell's own Escape entry so the first
    // Escapes finish text, cancel, deselect and ask before the mode exits.
    keyboard.pushEscapeGuard();
  }

  function createStylePopover(host) {
    var k = kit();
    var ui = drawingState.sketchState.ui;
    var pop = document.createElement('div');
    pop.className = 'sk-pop';
    pop.id = '__devtool-sketch-style-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Ink and stroke');
    pop.hidden = true;

    pop.appendChild(popLabel('Ink'));
    var row = document.createElement('div');
    row.className = 'sk-row';
    ui.swatches = [];
    inkColors.swatchColors().forEach(function(sw, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = '__devtool-sketch-swatch';
      b.setAttribute('data-ink', String(i));
      b.setAttribute('aria-label', sw.name + ' ink (' + sw.key + ')');
      b.title = sw.name + ' (' + sw.key + ')';
      b.appendChild(k.icon('check', 14));
      b.onclick = function() { setStrokeColor(inkColors.swatchColors()[i].color); };
      ui.swatches.push(b);
      row.appendChild(b);
    });
    pop.appendChild(row);

    pop.appendChild(popLabel('Stroke'));
    ui.strokeBtns = [];
    pop.appendChild(segRow(toolSet.STROKE_PRESETS.map(function(p) {
      return {
        id: '__devtool-sketch-stroke-' + p.id,
        text: p.name + ' · ' + p.width,
        title: p.name + ' · ' + p.width + 'px',
        isOn: function() { return drawingState.sketchState.strokeWidth === p.width; },
        onClick: function() {
          drawingState.sketchState.strokeWidth = p.width;
          sketchElements.updateSelectedElements({ strokeWidth: p.width });
        }
      };
    })));

    pop.appendChild(popLabel('Text size'));
    pop.appendChild(segRow(toolSet.FONT_PRESETS.map(function(p) {
      return {
        id: '__devtool-sketch-font-' + p.id,
        text: p.id + ' · ' + p.size,
        title: 'Text ' + p.size + 'px',
        isOn: function() { return drawingState.sketchState.fontSize === p.size; },
        onClick: function() {
          drawingState.sketchState.fontSize = p.size;
          sketchElements.updateSelectedElements({ fontSize: p.size });
          textEditing.remeasureText();
          painting.render();
        }
      };
    })));

    pop.appendChild(popLabel('Fill'));
    pop.appendChild(segRow([
      { id: '__devtool-sketch-nofill', text: 'Outline', isOn: function() { return drawingState.sketchState.fillColor === 'transparent'; },
        onClick: function() { if (drawingState.sketchState.fillColor !== 'transparent') toggleFill(); } },
      { id: '__devtool-sketch-fill', text: 'Tinted fill', title: 'Fill (F)', isOn: function() { return drawingState.sketchState.fillColor !== 'transparent'; },
        onClick: function() { if (drawingState.sketchState.fillColor === 'transparent') toggleFill(); } }
    ]));

    host.appendChild(pop);
    ui.stylePop = pop;
  }

  function createMorePopover(host) {
    var k = kit();
    var ui = drawingState.sketchState.ui;
    var pop = document.createElement('div');
    pop.className = 'sk-pop';
    pop.id = '__devtool-sketch-sidebar';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'More sketch tools and options');
    pop.hidden = true;
    pop.style.display = 'none';
    pop.style.right = '0';

    pop.appendChild(popLabel('Tools'));
    var grid = document.createElement('div');
    grid.className = 'sk-menu-tools';
    var pin = k.button({ label: 'Pin', variant: 'ghost', size: 'sm', kbd: 'M', onClick: function() { gestures.setTool('marker'); hidePopovers(); } });
    pin.insertAdjacentHTML('afterbegin', toolSet.PIN_SVG);
    pin.id = '__devtool-tool-marker';
    pin.setAttribute('data-tool', 'marker');
    var eraser = k.button({ label: 'Eraser', icon: 'eraser', variant: 'ghost', size: 'sm', kbd: 'E', onClick: function() { gestures.setTool('eraser'); hidePopovers(); } });
    eraser.id = '__devtool-tool-eraser';
    eraser.setAttribute('data-tool', 'eraser');
    ui.redoBtn = k.button({ label: 'Redo', icon: 'redo', variant: 'ghost', size: 'sm', onClick: history.redo });
    ui.redoBtn.id = '__devtool-sketch-redo';
    ui.clearBtn = k.button({ label: 'Clear sketch', icon: 'trash', variant: 'ghost', size: 'sm', onClick: function() { hidePopovers(); history.clearAll(); } });
    ui.clearBtn.id = '__devtool-sketch-clear';
    var room = k.button({ label: 'Make room', icon: 'plus', variant: 'ghost', size: 'sm', kbd: 'K', onClick: function() { gestures.setTool('room'); hidePopovers(); } });
    room.id = '__devtool-tool-room';
    room.setAttribute('data-tool', 'room');
    room.title = 'Drag a page section down to open space above it';
    grid.appendChild(pin);
    grid.appendChild(eraser);
    grid.appendChild(room);
    grid.appendChild(ui.redoBtn);
    grid.appendChild(ui.clearBtn);
    // Board: a blank wireframe (stencils, templates, CSS-grid containers,
    // breakpoints) over the page. Sketch closes so the board takes the
    // pointer; the board's Draw button brings these tools back over it.
    if (window.__devtool_board) {
      var boardBtn = k.button({ label: 'Wireframe board', icon: 'layers', variant: 'ghost', size: 'sm',
        onClick: function() {
          var onPage = !!drawingState.sketchState.blankPage;
          hidePopovers();
          session.close('api');
          if (onPage && window.__devtool_board.newPageHere) window.__devtool_board.newPageHere();
          else window.__devtool_board.open();
        } });
      boardBtn.id = '__devtool-sketch-board';
      boardBtn.title = 'Lay it out with blocks instead of ink: full screen, or in the empty content area when New page in this layout is on';
      grid.appendChild(boardBtn);
    }
    var voice = window.__devtool_voice;
    if (voice && voice.isSupported && voice.isSupported().any) {
      var voiceBtn = k.button({ label: 'Dictate a note', icon: 'message', variant: 'ghost', size: 'sm', pressed: false,
        onClick: function() { voiceNotes.toggleVoiceAnnotation(); } });
      voiceBtn.id = '__devtool-voice-btn';
      drawingState.sketchState.voiceBtn = voiceBtn;
      grid.appendChild(voiceBtn);
    }
    pop.appendChild(grid);

    // A new page: this app's header, navigation and footer stay, its
    // content area is shown empty, and the drawing is the new content.
    pop.appendChild(popLabel('Page'));
    pop.appendChild(segRow([
      { id: '__devtool-sketch-page-this', text: 'This page', title: 'Sketch over this page as it is',
        isOn: function() { return !drawingState.sketchState.blankPage; }, onClick: function() { pageRoom.setBlankPage(false); } },
      { id: '__devtool-sketch-page-new', text: 'New page in this layout',
        title: 'Keep the header, navigation and footer, empty the content area, and draw a new page in it',
        isOn: function() { return !!drawingState.sketchState.blankPage; }, onClick: function() { pageRoom.setBlankPage(true); } }
    ]));

    pop.appendChild(popLabel('Snap to the page'));
    pop.appendChild(segRow([
      { id: '__devtool-sketch-snap', text: 'Snap', title: 'Snap to page edges, boxes and gaps (hold Alt to draw free)',
        isOn: function() { return drawingState.sketchState.snap; }, onClick: function() { drawingState.sketchState.snap = true; } },
      { id: '__devtool-sketch-nosnap', text: 'Free', isOn: function() { return !drawingState.sketchState.snap; },
        onClick: function() { drawingState.sketchState.snap = false; } }
    ]));

    pop.appendChild(popLabel('Background'));
    pop.appendChild(segRow([
      ['none', 'Live page'], ['capture', 'Snapshot'], ['solid', 'Wash']
    ].map(function(opt) {
      return {
        id: '__devtool-sketch-bg-' + opt[0],
        text: opt[1],
        isOn: function() { return drawingState.sketchState.backgroundMode === opt[0]; },
        onClick: function() { session.setBackgroundMode(opt[0]); }
      };
    })));
    var bgOpacity = document.createElement('input');
    bgOpacity.type = 'range';
    bgOpacity.min = 0;
    bgOpacity.max = 1;
    bgOpacity.step = 0.05;
    bgOpacity.value = drawingState.sketchState.backgroundOpacity;
    bgOpacity.setAttribute('aria-label', 'Wash opacity');
    bgOpacity.style.cssText = 'width:100%;margin:8px 0 0;accent-color:' + v('accent', '#6366f1');
    bgOpacity.oninput = function(e) {
      drawingState.sketchState.backgroundOpacity = parseFloat(e.target.value);
      painting.render();
    };
    pop.appendChild(bgOpacity);

    pop.appendChild(popLabel('Canvas'));
    pop.appendChild(segRow([
      { id: '__devtool-sketch-grid', text: 'Grid', isOn: function() { return drawingState.sketchState.showGrid; },
        onClick: function() { drawingState.sketchState.showGrid = !drawingState.sketchState.showGrid; painting.render(); } },
      { id: '__devtool-sketch-invert', text: 'Invert', isOn: function() { return drawingState.sketchState.invertBackground; },
        onClick: function() { drawingState.sketchState.invertBackground = !drawingState.sketchState.invertBackground; painting.render(); } },
      { id: '__devtool-sketch-rough', text: 'Sketchy', isOn: function() { return drawingState.sketchState.roughness > 0; },
        onClick: function() { drawingState.sketchState.roughness = drawingState.sketchState.roughness > 0 ? 0 : 1; painting.render(); } }
    ]));

    pop.appendChild(popLabel('Toolbar'));
    pop.appendChild(segRow([
      { id: '__devtool-sketch-dock-top', text: 'Top', isOn: function() { return drawingState.sketchState.dockEdge === 'top'; },
        onClick: function() { placeDock('top'); } },
      { id: '__devtool-sketch-dock-bottom', text: 'Bottom', isOn: function() { return drawingState.sketchState.dockEdge === 'bottom'; },
        onClick: function() { placeDock('bottom'); } }
    ]));

    var recaptureBtn = k.button({ label: 'Recapture page', variant: 'secondary', size: 'sm' });
    recaptureBtn.id = '__devtool-sketch-recapture';
    recaptureBtn.style.cssText = 'width:100%;margin-top:12px';
    recaptureBtn.onclick = function() {
      var lbl = recaptureBtn.querySelector('.agnt-btn-label') || recaptureBtn;
      recaptureBtn.disabled = true;
      lbl.textContent = 'Capturing…';
      picture.capturePageBackground(function(ok) {
        recaptureBtn.disabled = false;
        lbl.textContent = ok ? 'Recapture page' : 'Capture failed · retry';
        if (ok && drawingState.sketchState.backgroundMode !== 'capture') {
          drawingState.sketchState.backgroundMode = 'capture';
          painting.render();
        }
        refreshStyleBar();
      });
    };
    pop.appendChild(recaptureBtn);

    var keys = document.createElement('div');
    keys.className = 'sk-keys';
    keys.textContent = 'V R O A P T K tools · 1–5 ink · F fill · Alt draws free · Shift squares · arrows nudge';
    pop.appendChild(keys);

    host.appendChild(pop);
    ui.sidebar = pop;
  }

  function popLabel(text) {
    var l = document.createElement('div');
    l.className = 'sk-pop-label';
    l.textContent = text;
    return l;
  }

  function segRow(items) {
    var ui = drawingState.sketchState.ui;
    ui.segments = ui.segments || [];
    var row = document.createElement('div');
    row.className = 'sk-seg';
    row.setAttribute('role', 'group');
    items.forEach(function(it) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = it.text;
      if (it.id) b.id = it.id;
      if (it.title) b.title = it.title;
      b.onclick = function() { it.onClick(); refreshStyleBar(); };
      ui.segments.push({ btn: b, isOn: it.isOn });
      row.appendChild(b);
    });
    return row;
  }

  // ---- popovers -------------------------------------------------------------

  function togglePopover(which) {
    var ui = drawingState.sketchState.ui;
    if (!ui) return;
    var pop = which === 'style' ? ui.stylePop : ui.sidebar;
    var open = pop && !pop.hidden;
    hidePopovers();
    if (open || !pop) return;
    pop.hidden = false;
    pop.style.display = 'block';
    var btn = which === 'style' ? ui.styleBtn : ui.moreBtn;
    if (which === 'style' && btn && btn.offsetLeft) pop.style.left = Math.max(0, btn.offsetLeft - 8) + 'px';
    if (btn) btn.setAttribute('aria-pressed', 'true');
    ui.openPop = which;
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.push('sketch:popover', function() { hidePopovers(); });
    refreshStyleBar();
  }

  function hidePopovers() {
    var ui = drawingState.sketchState.ui;
    if (!ui) return;
    [ui.stylePop, ui.sidebar].forEach(function(p) {
      if (p) { p.hidden = true; p.style.display = 'none'; }
    });
    if (ui.styleBtn) ui.styleBtn.setAttribute('aria-pressed', 'false');
    if (ui.moreBtn) ui.moreBtn.setAttribute('aria-pressed', 'false');
    if (ui.openPop && window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('sketch:popover');
    ui.openPop = null;
  }

  // ---- dock placement -------------------------------------------------------

  // placeDock puts the dock where it covers the least of the host: top
  // centre, top shifted left or right, or bottom centre, scored by how much
  // of the dock's footprint lands on interactive elements, headings or text.
  // Ties go to the top. A forced edge (More > Toolbar) skips the scoring.
  function placeDock(force) {
    var shell = drawingState.sketchState.shell;
    var k = kit();
    if (!shell || !k) return;
    var el = shell.el;
    var ins = k.layout.safeInsets({ gap: 12 });
    var w = el.offsetWidth || 560;
    var h = el.offsetHeight || 44;
    var vw = window.innerWidth || 1024;
    var vh = window.innerHeight || 768;
    var cands = force ? [[force, 0.5]] : [['top', 0.5], ['top', 0.64], ['top', 0.36], ['bottom', 0.5]];
    var best = null;
    cands.forEach(function(c, i) {
      var left = Math.max(8, Math.min(vw - w - 8, vw * c[1] - w / 2));
      var top = c[0] === 'top' ? ins.top : vh - ins.bottom - h;
      var score = force ? 0 : coverScore({ left: left, top: top, width: w, height: h }) + i * 0.01;
      if (!best || score < best.score) best = { edge: c[0], left: left, top: top, score: score };
    });
    el.style.transform = 'none';
    el.style.left = Math.round(best.left) + 'px';
    el.style.top = Math.round(best.top) + 'px';
    setEdge(best.edge);
    hints.positionHint();
    refreshStyleBar();
  }

  function setEdge(edge) {
    drawingState.sketchState.dockEdge = edge;
    if (drawingState.sketchState.shell) drawingState.sketchState.shell.el.setAttribute('data-edge', edge);
  }

  var IMPORTANT_TAGS = /^(a|button|input|select|textarea|label|h1|h2|h3|h4|h5|h6|img|svg|video|canvas|summary)$/;
  function isImportant(el) {
    var tag = el.tagName.toLowerCase();
    if (IMPORTANT_TAGS.test(tag)) return true;
    var role = el.getAttribute && el.getAttribute('role');
    if (role && /^(button|link|tab|menuitem|checkbox|switch|textbox|search)$/.test(role)) return true;
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && /\S/.test(n.nodeValue)) return true;
    }
    return false;
  }

  // coverScore: the share of sample points in rect that land on something a
  // person reads or clicks.
  // Samples every ~20px across the dock plus an 8px margin, so a single nav
  // link under its edge counts.
  function coverScore(rect) {
    var hits = 0, total = 0;
    var L = rect.left - 8, W = rect.width + 16;
    var cols = Math.max(6, Math.ceil(W / 20));
    for (var ix = 0; ix < cols; ix++) {
      for (var iy = 0; iy < 3; iy++) {
        var x = L + W * (ix + 0.5) / cols;
        var y = rect.top + rect.height * (iy + 0.5) / 3;
        total++;
        var stack = pageTargets.pageElementsAt(x, y);
        for (var i = 0; i < stack.length; i++) {
          var tag = stack[i].tagName.toLowerCase();
          if (tag === 'html' || tag === 'body') break;
          if (isImportant(stack[i])) { hits++; break; }
        }
      }
    }
    return total ? hits / total : 0;
  }

  // ---- style state ----------------------------------------------------------

  function setStrokeColor(color) {
    drawingState.sketchState.strokeColor = color;
    // A translucent fill follows the ink it was derived from.
    if (drawingState.sketchState.fillColor !== 'transparent') drawingState.sketchState.fillColor = translucent(color);
    sketchElements.updateSelectedElements({ strokeColor: color });
    refreshStyleBar();
  }

  function translucent(color) {
    if (/^#[0-9a-f]{6}$/i.test(color)) return color + '2e';
    return 'rgba(129, 140, 248, 0.18)';
  }

  function toggleFill() {
    var next = drawingState.sketchState.fillColor === 'transparent' ? translucent(drawingState.sketchState.strokeColor) : 'transparent';
    drawingState.sketchState.fillColor = next;
    sketchElements.updateSelectedElements({ fillColor: next });
    refreshStyleBar();
  }

  // refreshStyleBar mirrors ink, weight, fill, size, history and attach
  // state onto the dock and its popovers.
  function refreshStyleBar() {
    var ui = drawingState.sketchState.ui;
    if (!ui) return;
    var ink = String(drawingState.sketchState.strokeColor).toLowerCase();
    var colors = inkColors.swatchColors();
    (ui.swatches || []).forEach(function(b, i) {
      var c = colors[i].color;
      var on = c.toLowerCase() === ink;
      b.style.setProperty('--sk-swatch', c);
      var rgb = inkColors.hexToRgb(c);
      b.style.setProperty('--sk-on', rgb && inkColors.luminance(rgb) > 0.6 ? '#111827' : '#ffffff');
      b.setAttribute('data-color', c);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (ui.styleDot) ui.styleDot.style.background = drawingState.sketchState.strokeColor;
    if (ui.styleBar) {
      ui.styleBar.style.height = Math.max(1.5, drawingState.sketchState.strokeWidth / 2) + 'px';
      ui.styleBar.style.opacity = drawingState.sketchState.tool === 'text' ? '0' : '0.8';
    }
    if (drawingState.sketchState.shell) drawingState.sketchState.shell.el.style.setProperty('--sk-ink', drawingState.sketchState.strokeColor);
    (ui.segments || []).forEach(function(seg) {
      seg.btn.setAttribute('aria-pressed', seg.isOn() ? 'true' : 'false');
    });
    refreshHistoryButtons();
  }

  function refreshHistoryButtons() {
    var ui = drawingState.sketchState.ui;
    if (!ui) return;
    if (ui.undoBtn) ui.undoBtn.disabled = drawingState.sketchState.historyIndex < 0;
    if (ui.redoBtn) ui.redoBtn.disabled = drawingState.sketchState.historyIndex >= drawingState.sketchState.history.length - 1;
    if (ui.clearBtn) ui.clearBtn.disabled = drawingState.sketchState.elements.length === 0;
    var n = drawingState.sketchState.elements.length;
    if (drawingState.sketchState.shell) {
      drawingState.sketchState.shell.setPrimary({ disabled: n === 0 });
    }
    if (ui.primary) {
      ui.primary.title = n === 0 ? 'Draw something first' : 'Attach ' + n + (n === 1 ? ' shape' : ' shapes') + ' to your message (' + (isMacPlatform() ? '⌘↵' : 'Ctrl+Enter') + ')';
    }
    if (n !== ui.lastCount) {
      ui.lastCount = n;
      hints.updateHint();
    }
  }

  return {
    sheet: sheet,
    tagEl: tagEl,
    sizeCanvas: sizeCanvas,
    createToolbar: createToolbar,
    hidePopovers: hidePopovers,
    placeDock: placeDock,
    setStrokeColor: setStrokeColor,
    toggleFill: toggleFill,
    refreshStyleBar: refreshStyleBar,
    refreshHistoryButtons: refreshHistoryButtons
  };
});
