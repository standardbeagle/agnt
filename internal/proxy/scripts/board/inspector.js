// The properties panel of the selected node.
window.__devtool_part('board/inspector', [
  'board/shared', 'board/model', 'board/sanitize', 'board/stencils', 'board/render', 'board/requests',
  'board/widgets', 'board/breakpoints', 'board/canvas', 'board/selected-nodes',
  'board/pages-and-components', 'board/edit-nodes', 'board/style-panel', 'board/layers'
], function(
  shared, model, sanitize, stencils, render, requests, widgets, breakpoints, canvas, selectedNodes,
  pagesAndComponents, editNodes, stylePanel, layers
) {
  'use strict';

  function inspectBoardNode(panel, id, bp) {
    var board = shared.ed;
    var slot = panel.appendChild(widgets.el('div', { 'data-board-inspect': '' }));
    var controls = slot.appendChild(widgets.el('div', { 'data-node-properties': '' }));
    if (board.multi && board.multi.length) {
      slot.appendChild(widgets.el('div', { class: 'note', text: 'Select one board node to inspect its styles.' }));
      return controls;
    }
    function resolve() {
      if (!slot.isConnected || shared.ed !== board || shared.ed.editing || shared.ed.play || shared.ed.selected !== id || breakpoints.currentBreakpoint() !== bp) return null;
      var hit = model.findNode(pagesAndComponents.view(), id);
      return hit && hit.node;
    }
    var editor = window.__devtool_style_editor;
    var ready = editor.ensure ? editor.ensure() : Promise.resolve();
    ready.then(function() { return editor._loadExtension('board-inspect'); }).then(function(api) {
      if (!resolve()) return;
      var frame = board.frames.find(function(f) { return f.bp === bp; });
      var element = frame && frame.ids[id];
      var initial = board.initialTool;
      // Keep the handoff while placement is blocked. Full screen and a
      // successful retry both remount Properties on a connected canvas.
      if (initial && initial.id === id && board.onPage && !board.spot.host.isConnected) return;
      board.initialTool = null;
      var tokens = sanitize.tokenScopes(board.doc)[id];
      var provenance = board.doc.redesign.provenance || {};
      var shadowKey = id + '|' + bp.id + '|';
      api.mount(slot, {
        view: initial && initial.id === id && initial.view,
        tokens: tokens || Object.create(null), tokenRef: sanitize.tokenRef,
        declared: provenance[id] && provenance[id].declaredTokens,
        scope: (stylePanel.scopedRedesign(board.doc) || bp.id !== board.doc.breakpoints[0].id) && {
          label: stylePanel.scopedRedesign(board.doc),
          now: function(prop) {
            var hit = provenance[id] && provenance[id].scopeSources && provenance[id].scopeSources[prop];
            return hit && hit.value;
          },
          chosen: function(prop) {
            var n = resolve(), own = n && (bp.id === board.doc.breakpoints[0].id ? n.scoped : n.at && n.at[bp.id]);
            return own && Object.keys(own).some(function(k) { return sanitize.kebab(k) === prop; });
          }
        },
        shadowModel: function(prop) { return board.shadows[shadowKey + prop]; },
        initialTool: initial && initial.id === id && initial.tool,
        frame: frame && frame.frame,
        element: element, computed: element && getComputedStyle(element),
        upload: function(file, apply) {
          if (board.replacing) return Promise.reject(new Error('Wait for the current image upload to finish.'));
          board.replacing = true;
          return requests.uploadInto(board, file, function(path) {
            board.replacing = false;
            return apply(path);
          }).catch(function(error) {
            board.replacing = false;
            throw error;
          });
        },
        dismiss: dismissBoardTool,
        onPreview: function(restore) { board.restorePreview = restore; },
        watch: function(close) {
          board.closeTool = close;
          return function() { if (board.closeTool === close) board.closeTool = null; };
        },
        nodeFor: function(target) {
          var key = target && target.getAttribute('data-b');
          if (!resolve() || !key || frame.ids[key] !== target || render.lockedPlaceholder(board.doc, key)) return null;
          var found = model.findNode(pagesAndComponents.view(), key);
          return found && found.node;
        },
        writeBatch: function(entries, frames) {
          if (!resolve() || !entries.length) return false;
          var error = frames && sanitize.frameError(frames);
          if (error) return widgets.toast(error, true);
          var clean = entries.map(function(entry) { return sanitize.sanitizeStyle(entry.patch); });
          if (clean.some(function(result) { return result.dropped.length; })) return widgets.toast('Unsupported board declaration.', true);
          stylePanel.rememberScoped(entries.map(function(entry, i) { return { node: entry.node, patch: entry.patch, style: clean[i].style }; }));
          entries.forEach(function(entry, i) { stylePanel.applyStyle(entry.node, entry.patch, clean[i].style); });
          // Copy only on a shadow edit. History keeps the old map, while
          // drafts, exports and messages only ever see the document.
          entries.forEach(function(entry) {
            ['boxShadow', 'textShadow'].forEach(function(key) {
              if (entry.node.id !== id || entry.patch[key] === undefined) return;
              var k = shadowKey + sanitize.kebab(key);
              if (!entry.shadowModel && !board.shadows[k]) return;
              board.shadows = Object.assign({}, board.shadows);
              if (entry.shadowModel) board.shadows[k] = entry.shadowModel;
              else delete board.shadows[k];
            });
          });
          if (frames) resolve().keyframes = frames;
          editNodes.commit();
          return true;
        },
        resolve: resolve, read: stylePanel.effectiveStyle, write: stylePanel.setStyle, kebab: sanitize.kebab, sanitize: sanitize.sanitizeStyle,
        groups: canvas.snapshotImageNode(resolve()) ? (board.imageGroups || (board.imageGroups = {})) :
          (board.inspectGroups || (board.inspectGroups = { Colour: true })),
        warn: function(message) { widgets.toast(message, true); }
      });
      slot.dispatchEvent(new CustomEvent('board-properties-ready', { bubbles: true }));
    }).catch(function(error) {
      if (slot.isConnected) slot.appendChild(widgets.el('div', { class: 'note', text: 'Cannot open Inspect. ' + error.message }));
    });
    return controls;
  }

  function dismissBoardTool() {
    if (shared.ed.restorePreview) shared.ed.restorePreview();
    shared.ed.restorePreview = null;
    var close = shared.ed.closeTool;
    shared.ed.closeTool = null;
    if (close) close(false);
  }

  function paintInspector() {
    dismissBoardTool();
    var p = shared.ed.insp;
    p.textContent = '';
    var meta = shared.ed.doc.redesign;
    if (meta) {
      var notes = widgets.el('details', { 'data-capture-notes': '' }, [
        widgets.el('summary', { text: 'Capture notes', style: 'cursor:pointer' }),
        widgets.el('div', { class: 'note', text: meta.summary })
      ]);
      var handoff = meta.inspectScope ? 'Inspect scope: ' + meta.inspectScope +
        '. The board edits the at-rest design. Send to AI includes this scope.' : '';
      if (meta.attachedEdits) handoff += ' Pending Inspect edits attached. Visible edits are in the snapshot.';
      if (handoff) p.appendChild(widgets.el('div', { class:'note', 'data-inspect-scope':'', text:handoff.trim() }));
    }
    var sel = selectedNodes.selectedNode();
    var bp = breakpoints.currentBreakpoint();
    var isBase = bp.id === shared.ed.doc.breakpoints[0].id;
    if (!sel && shared.ed.view && shared.ed.view.kind === 'component') {
      var cid = shared.ed.view.id, comp = shared.ed.doc.components[cid];
      p.appendChild(widgets.el('h3', { text: '◆ ' + comp.name }));
      stylePanel.field('Component name', comp.name, function(v) { comp.name = (v || comp.name).slice(0, 60); editNodes.commit(); }).forEach(function(x) { p.appendChild(x); });
      p.appendChild(widgets.el('div', { class: 'note', text: 'You are editing the master. Every instance on every page follows; instances keep their own text overrides.' }));
      p.appendChild(stylePanel.chips([{ label: 'Done', fn: function() { pagesAndComponents.goPage(shared.ed.lastPage || model.HOME); } },
        { label: 'Delete component', fn: function() { pagesAndComponents.removeComponent(cid); } }], function(it) { it.fn(); }));
      layers.appendTree(shared.ed.insp, notes);
      return;
    }
    if (!sel) {
      p.appendChild(widgets.el('h3', { text: 'Board' }));
      p.appendChild(widgets.el('div', { class: 'note', text: shared.ed.doc.redesign ? 'Click an element to edit the redesign.' : 'Click an element to edit it. Add stencils from the left: click adds into the selected container, drag drops anywhere. Layout is real CSS: what you see is what the HTML export and your AI get.' }));
      p.appendChild(widgets.el('div', { class: 'note', text: 'Keys: Delete, Ctrl+D duplicate, Alt+↑/↓ reorder, Ctrl+Z / Ctrl+Shift+Z, Esc deselect.' }));
      layers.appendTree(shared.ed.insp, notes);
      return;
    }
    var n = sel.node;
    var title = n.kind === 'stencil' ? stencils.STENCILS[n.stencil].label : n.kind === 'frame' ? (n.name || n.tag || 'Frame') :
      n.kind === 'instance' ? '◆ ' + ((shared.ed.doc.components || {})[n.ref] || { name: n.ref }).name : n.kind;
    p.appendChild(widgets.el('h3', { text: title }));
    if (!isBase) p.appendChild(widgets.el('span', { class: 'bp', text: 'Editing ' + bp.label + ' (≥ ' + (bp.minWidth || bp.width) + 'px) overrides' }));
    var s = stylePanel.effectiveStyle(n);
    if (render.lockedPlaceholder(shared.ed.doc, n.id)) {
      p.appendChild(widgets.el('div', { class: 'note', text: n.text + (n.snapshotSrc && render.isCanvasNode(shared.ed.doc, n.id) ?
        ' · Live canvas, shown as it was at capture. Locked. Keep the original element here.' :
        ' · Locked placeholder. Keep the original element here.') }));
      layers.appendTree(p, notes);
      return;
    }
    if (shared.ed.doc.redesign) p = inspectBoardNode(p, n.id, bp);
    if (!shared.ed.doc.redesign && n.kind === 'frame') {
      stylePanel.field('Name', n.name, function(v) { n.name = v; editNodes.commit(); }).forEach(function(x) { p.appendChild(x); });
    }
    if (canvas.snapshotImageNode(n)) p.appendChild(widgets.el('button', {
      class: 'btn', text: 'Replace image', onclick: function() { canvas.chooseImage(n); }
    }));

    if (n.kind === 'instance') {
      var master = shared.ed.doc.components && shared.ed.doc.components[n.ref];
      p.appendChild(widgets.el('div', { class: 'note', text: 'An instance of a component. Change its text here; change everything else in the component.' }));
      if (master) {
        pagesAndComponents.textNodes(master.root).forEach(function(t) {
          // Labelled with the master's text, so two headings are told apart.
          var lbl = (t.kind === 'stencil' ? stencils.STENCILS[t.stencil].label : 'Text') + ' "' + String(t.text || '').slice(0, 24) + '"';
          var cur = n.overrides && typeof n.overrides[t.id] === 'string' ? n.overrides[t.id] : t.text;
          stylePanel.field(lbl, cur, function(v) {
            n.overrides = n.overrides || {};
            if (v === t.text) delete n.overrides[t.id]; else n.overrides[t.id] = v;
            if (!Object.keys(n.overrides).length) delete n.overrides;
            editNodes.commit();
          }).forEach(function(x) { p.appendChild(x); });
        });
      }
      p.appendChild(stylePanel.chips([
        { label: 'Edit component', fn: function() { pagesAndComponents.editComponent(n.ref); } },
        { label: 'Detach', title: 'Replace with a plain copy that no longer follows the component', fn: pagesAndComponents.detachSelected },
        { label: 'Reset text', fn: function() { delete n.overrides; editNodes.commit(); } }
      ], function(it) { it.fn(); }));
    } else if (n.kind === 'frame' && !shared.ed.doc.redesign) {
      p.appendChild(widgets.el('label', { text: 'Layout' }));
      p.appendChild(stylePanel.chips([
        { label: 'Stack', style: { display: 'flex', flexDirection: 'column' } },
        { label: 'Row', style: { display: 'flex', flexDirection: 'row' } },
        { label: 'Grid', style: { display: 'grid', gridTemplateColumns: s.gridTemplateColumns || 'repeat(3, 1fr)' } },
        { label: 'Block', style: { display: 'block' } }
      ], function(it) { stylePanel.setStyle(n, it.style); }));
      if (s.display === 'grid') {
        stylePanel.field('grid-template-columns', s.gridTemplateColumns, function(v) { stylePanel.setStyle(n, { gridTemplateColumns: v }); },
          { placeholder: 'repeat(12, 1fr)' }).forEach(function(x) { p.appendChild(x); });
        p.appendChild(stylePanel.chips(stencils.GRID_PRESETS.map(function(g) { return { label: g.label, title: render.declarations(g.style), style: g.style }; }),
          function(it) { stylePanel.setStyle(n, it.style); }));
        stylePanel.field('grid-template-rows', s.gridTemplateRows, function(v) { stylePanel.setStyle(n, { gridTemplateRows: v }); }, { placeholder: 'auto' }).forEach(function(x) { p.appendChild(x); });
        stylePanel.field('grid-template-areas', s.gridTemplateAreas, function(v) { stylePanel.setStyle(n, { gridTemplateAreas: v }); }, { placeholder: '"header header" "nav main"' }).forEach(function(x) { p.appendChild(x); });
        stylePanel.field('grid-auto-flow', s.gridAutoFlow, function(v) { stylePanel.setStyle(n, { gridAutoFlow: v }); }, { placeholder: 'row | column | dense' }).forEach(function(x) { p.appendChild(x); });
      }
      if (s.display === 'flex') {
        p.appendChild(widgets.el('label', { text: 'Align' }));
        p.appendChild(stylePanel.chips(['flex-start', 'center', 'flex-end', 'stretch'].map(function(v) { return { label: v.replace('flex-', ''), v: v }; }),
          function(it) { stylePanel.setStyle(n, { alignItems: it.v }); }));
        p.appendChild(widgets.el('label', { text: 'Justify' }));
        p.appendChild(stylePanel.chips(['flex-start', 'center', 'space-between', 'flex-end'].map(function(v) { return { label: v.replace('flex-', ''), v: v }; }),
          function(it) { stylePanel.setStyle(n, { justifyContent: it.v }); }));
        p.appendChild(stylePanel.chips([{ label: 'wrap', v: 'wrap' }, { label: 'no wrap', v: 'nowrap' }], function(it) { stylePanel.setStyle(n, { flexWrap: it.v }); }));
      }
      stylePanel.field('gap', s.gap, function(v) { stylePanel.setStyle(n, { gap: v }); }, { placeholder: '16px' }).forEach(function(x) { p.appendChild(x); });
      stylePanel.field('padding', s.padding, function(v) { stylePanel.setStyle(n, { padding: v }); }, { placeholder: '16px' }).forEach(function(x) { p.appendChild(x); });
      p.appendChild(stylePanel.chips([{ label: n.boxed ? 'Remove border' : 'Add border' }], function() { n.boxed = !n.boxed; editNodes.commit(); }));
    } else {
      if (n.kind === 'html') {
        stylePanel.field('HTML', n.html, function(v) {
          var clean = sanitize.sanitizeHTML(v).html;
          n.html = clean;
          editNodes.commit();
          if (clean !== v) widgets.toast('Some markup was removed: scripts, styles, forms, frames, event handlers and unsafe links are not allowed', true);
        }, { multiline: true }).forEach(function(x) { p.appendChild(x); });
        p.appendChild(widgets.el('div', { class: 'note', text: 'Plain markup for what the stencils cannot say. Style the block itself below.' }));
      } else if (n.text != null || n.kind === 'text' || n.kind === 'image') stylePanel.field(n.kind === 'image' ? 'Alt text' : 'Text', n.text, function(v) { n.text = v; editNodes.commit(); }).forEach(function(x) { p.appendChild(x); });
      if (n.items != null) {
        stylePanel.field(n.stencil === 'table' ? 'Rows (cells split by |)' : n.stencil === 'scribble' ? 'Line count' : 'Items (one per line)', n.items,
          function(v) { n.items = v; editNodes.commit(); }, { multiline: n.stencil !== 'scribble' }).forEach(function(x) { p.appendChild(x); });
      }
      if (n.stencil === 'button' || n.stencil === 'checkbox') {
        p.appendChild(stylePanel.chips([{ label: n.variant ? 'Default style' : (n.stencil === 'button' ? 'Primary' : 'Checked') }], function() {
          n.variant = n.variant ? undefined : (n.stencil === 'button' ? 'primary' : 'on');
          editNodes.commit();
        }));
      }
    }

    // Placement in a grid parent: spans are grid-column / grid-row, verbatim.
    var parentStyle = sel.parent ? stylePanel.effectiveStyle(sel.parent) : null;
    if (!shared.ed.doc.redesign && parentStyle && parentStyle.display === 'grid') {
      p.appendChild(widgets.el('label', { text: 'Grid placement' }));
      p.appendChild(stylePanel.chips([
        { label: 'span 1', v: 'span 1' }, { label: 'span 2', v: 'span 2' }, { label: 'span 3', v: 'span 3' },
        { label: 'span 4', v: 'span 4' }, { label: 'span 6', v: 'span 6' }, { label: 'full row', v: '1 / -1' }, { label: 'auto', v: '' }
      ], function(it) { stylePanel.setStyle(n, { gridColumn: it.v }); }));
      stylePanel.field('grid-column', s.gridColumn, function(v) { stylePanel.setStyle(n, { gridColumn: v }); }, { placeholder: 'span 2 | 1 / -1 | 2 / 5' }).forEach(function(x) { p.appendChild(x); });
      stylePanel.field('grid-row', s.gridRow, function(v) { stylePanel.setStyle(n, { gridRow: v }); }, { placeholder: 'span 2' }).forEach(function(x) { p.appendChild(x); });
      if (parentStyle.gridTemplateAreas) stylePanel.field('grid-area', s.gridArea, function(v) { stylePanel.setStyle(n, { gridArea: v }); }, { placeholder: 'main' }).forEach(function(x) { p.appendChild(x); });
    }

    if (!shared.ed.doc.redesign) {
      appendStyleSection(p, n, s);
      p.appendChild(widgets.el('label', { text: 'Size' }));
      ['width', 'minHeight', 'maxWidth'].forEach(function(k) {
        stylePanel.field(sanitize.kebab(k), s[k], function(v) { var o = {}; o[k] = v; stylePanel.setStyle(n, o); }, { placeholder: 'auto' }).forEach(function(x) { p.appendChild(x); });
      });
    }
    if (n.at && Object.keys(n.at).length) {
      p.appendChild(widgets.el('div', { class: 'note', text: 'Overrides at: ' + Object.keys(n.at).join(', ') }));
      if (!isBase && n.at[bp.id]) p.appendChild(stylePanel.chips([{ label: 'Clear ' + bp.label + ' overrides' }], function() { delete n.at[bp.id]; if (!Object.keys(n.at).length) delete n.at; editNodes.commit(); }));
    }
    if (sel.parent) {
      p.appendChild(widgets.el('label', { text: 'Arrange' }));
      p.appendChild(stylePanel.chips([
        { label: '↑ Up', fn: function() { editNodes.nudge(-1); } }, { label: '↓ Down', fn: function() { editNodes.nudge(1); } },
        { label: 'Duplicate', fn: editNodes.duplicateSelected }, { label: 'Wrap in stack', fn: editNodes.wrapSelected }, { label: 'Delete', fn: editNodes.removeSelected }
      ].concat(shared.ed.doc.redesign || n.kind === 'instance' ? [] : [{ label: 'Make component', fn: pagesAndComponents.makeComponent }]), function(it) { it.fn(); }));
    }
    if (sel.parent && !shared.ed.doc.redesign) {
      // Prototype link: clicking this element in Play (or in the export)
      // goes to the page.
      p.appendChild(widgets.el('label', { text: 'Links to' }));
      var linkSel = widgets.el('select', { 'aria-label': 'Links to page', onchange: function() {
        if (linkSel.value) n.link = linkSel.value; else delete n.link;
        editNodes.commit();
      } });
      linkSel.appendChild(widgets.el('option', { value: '', text: 'No link' }));
      model.pageList(shared.ed.doc).forEach(function(pg) { linkSel.appendChild(widgets.el('option', { value: pg.id, text: pg.name })); });
      linkSel.value = n.link || '';
      p.appendChild(linkSel);
    }
    layers.appendTree(shared.ed.insp, notes);
  }

  // The style section: typography, colour, border, radius, shadow and
  // spacing, each a CSS declaration edited verbatim. Colours offer the
  // board's tokens, which export as var(--b-…) so a design keeps its system.
  var STYLE_FIELDS = [
    { k: 'color', label: 'color', ph: 'var(--b-color-text)', token: 'color' },
    { k: 'backgroundColor', label: 'background-color', ph: 'var(--b-color-surface)', token: 'color' },
    { k: 'fontSize', label: 'font-size', ph: '16px' },
    { k: 'fontWeight', label: 'font-weight', ph: '400 | 600 | 700' },
    { k: 'lineHeight', label: 'line-height', ph: '1.5' },
    { k: 'textAlign', label: 'text-align', ph: 'left | center | right' },
    { k: 'borderRadius', label: 'border-radius', ph: 'var(--b-radius-md)', token: 'radius' },
    { k: 'border', label: 'border', ph: '1px solid var(--b-color-border)' },
    { k: 'boxShadow', label: 'box-shadow', ph: '0 4px 12px rgba(0,0,0,.08)' },
    { k: 'margin', label: 'margin', ph: '0 auto' }
  ];

  function appendStyleSection(p, n, s) {
    var details = widgets.el('details', {});
    if (shared.ed.doc.fidelity === 'hifi') details.setAttribute('open', '');
    details.appendChild(widgets.el('summary', { text: 'Style', style: 'margin-top:12px;cursor:pointer;font-weight:600' }));
    STYLE_FIELDS.forEach(function(f) {
      if (f.k === 'margin' && n.kind === 'frame' && n === pagesAndComponents.viewRoot()) return;
      stylePanel.field(f.label, s[f.k], function(v) { var o = {}; o[f.k] = v; stylePanel.setStyle(n, o); }, { placeholder: f.ph }).forEach(function(x) { details.appendChild(x); });
      if (f.token) {
        var picks = Object.keys(shared.ed.doc.tokens).filter(function(t) { return t.indexOf(f.token + '.') === 0; });
        if (picks.length) {
          details.appendChild(stylePanel.chips(picks.map(function(t) {
            return { label: t.slice(f.token.length + 1), title: shared.ed.doc.tokens[t], v: 'var(--b-' + t.replace(/\./g, '-') + ')' };
          }), function(it) { var o = {}; o[f.k] = it.v; stylePanel.setStyle(n, o); }));
        }
      }
    });
    p.appendChild(details);
  }

  return {
    dismissBoardTool: dismissBoardTool,
    paintInspector: paintInspector
  };
});
