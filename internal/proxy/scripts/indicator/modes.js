// Opening Sketch, Design, Inspect, Page structure and Responsive from the panel.
window.__devtool_part('indicator/modes', [
  'indicator/tabs', 'indicator/attached-items', 'indicator/panel'
], function(
  tabs, attachedItems, panel
) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var core = I.core;
  var state = I.state;
  var targetWindow = I.targetWindow;

  // Sketch mode - opens sketch, on save adds as attachment
  function openSketch(opts) {
    panel.togglePanel(false);
    // Run sketch in the content frame so its overlay draws over the real page,
    // not over the shell (where it would float above an opaque iframe). The
    // attach closure stays a shell function — it captures addAttachment/
    // togglePanel here and runs them in the shell when the content frame fires
    // it (same-origin cross-frame call).
    var w = targetWindow();
    if (!w.__devtool_sketch) return;
    // sketchId -> attachment id, so an edited sketch replaces its own chip.
    state.sketchChips = state.sketchChips || {};

    var attach = function(sketchData) {
      var count = sketchData.elementCount;
      // sketch.js hands over {sketch: toJSON(), image, thumbnail (a chip-sized
      // crop of the marked region), summary, shapes, labels, caption,
      // elementCount, sketchId, captureState, compose}; the shapes live under
      // sketch.elements, each annotated with what it means on the page.
      var data = {
        label: 'Sketch \u00b7 ' + count + (count === 1 ? ' shape' : ' shapes'),
        // The readable digest ("4 shapes: 1) row of 3 equal boxes ...") is
        // what the agent reads beside the image file.
        summary: sketchData.summary || ('Sketch with ' + count + ' elements'),
        elements: (sketchData.sketch && sketchData.sketch.elements) || sketchData.elements || [],
        elementCount: count,
        shapes: sketchData.shapes || [],
        labels: sketchData.labels || [],
        // Second line for the chip: "Paid, Pending, Invoiced · 3 boxes".
        caption: sketchData.caption || '',
        sketchId: sketchData.sketchId || null,
        // 'capturing' -> 'page' (picture of the page + ink) | 'shapes-only'.
        captureState: sketchData.captureState || 'capturing',
        // The chip can reopen the drawing: targetWindow().__devtool_sketch.edit().
        editable: true,
        sketch: sketchData.sketch,
        image: sketchData.image,
        imageKind: sketchData.imageKind || 'sketch',
        thumbnail: sketchData.thumbnail || null
      };
      // Re-attaching an edited sketch replaces the chip it came from.
      var prev = data.sketchId && state.sketchChips[data.sketchId];
      if (prev && state.attachments.some(function(a) { return a.id === prev; })) attachedItems.removeAttachment(prev);
      // addAttachment sends sketch_capture (the proxy saves `image` as a PNG
      // and resolves its path into the panel message). The stored copy then
      // drops the base64 so it is not resent inside panel_message.
      var id = attachedItems.addAttachment('sketch', data);
      if (data.sketchId) state.sketchChips[data.sketchId] = id;
      delete data.image;
      delete data.sketch;

      panel.togglePanel(true);

      // Upgrade the image to the sketch drawn over the page once the capture
      // lands. The proxy keeps the newest image for this id; if the message
      // was already sent, the sketch-only image it carried stands.
      if (typeof sketchData.compose === 'function') {
        sketchData.compose(function(result) {
          data.imageKind = result.imageKind;
          data.captureState = result.captureState || (result.imageKind === 'page' ? 'page' : 'shapes-only');
          data.thumbnail = result.thumbnail || data.thumbnail;
          var pending = null;
          state.attachments.forEach(function(a) { if (a.id === id) pending = a; });
          if (result.error) {
            data.imageError = result.error;
            // No silent downgrade: the agent is told its image lacks the page.
            if (pending) pending.summary += ' (image shows the sketch alone: ' + result.error + ')';
          }
          if (result.imageKind !== 'page' || !pending) return;
          core.send('sketch_capture', {
            id: id,
            timestamp: Date.now(),
            data: { elementCount: count, image: result.image, sketch: sketchData.sketch, imageKind: 'page' }
          });
        });
      }
    };

    w.__devtool_sketch.onSave = attach;
    // Kept for edit(): "Edit sketch" (chip or compare pill) reattaches here.
    w.__devtool_sketch.attachHandler = attach;
    if (opts && opts.edit && typeof w.__devtool_sketch.edit === 'function') {
      w.__devtool_sketch.edit();
    } else {
      w.__devtool_sketch.toggle();
    }
  }

  // Design mode - start design iteration for an element
  function startDesignMode() {
    panel.togglePanel(false);
    var w = targetWindow();
    if (w.__devtool_design) {
      w.__devtool_design.start();
    } else {
      console.error('[Indicator] Design module not loaded');
      panel.togglePanel(true);
    }
  }

  // Design board - the wireframe / hi-fi page editor, in the content frame like
  // sketch mode. It opens only from this button, sketch's More menu, or the
  // board tool when the user asked their AI for a board. A board that is
  // already open keeps its unsaved work: board.open() would replace it.
  function startDesignBoard() {
    panel.togglePanel(false);
    var board = targetWindow().__devtool_board;
    if (!board) {
      console.error('[Indicator] Board module not loaded');
      panel.togglePanel(true);
      return;
    }
    if (!board.isOpen()) board.open();
  }

  // The same editor, drawn on the app's page. The board asks what to design
  // (this route's content area, or a place beside an element); a board already
  // open can be moved there.
  function startDesignOnPage() {
    panel.togglePanel(false);
    var board = targetWindow().__devtool_board;
    if (!board || !board.startOnPage) {
      console.error('[Indicator] Board module not loaded');
      panel.togglePanel(true);
      return;
    }
    board.startOnPage();
  }

  // Inspect mode - open style editor for hover-to-select. Runs in the content
  // frame so elementFromPoint resolves real page elements instead of the
  // content iframe (the always-wrap shell symptom).
  function startInspectMode() {
    var w = targetWindow();
    if (w.__devtool_style_editor) {
      w.__devtool_style_editor.open();
    } else {
      console.error('[Indicator] Style editor module not loaded');
    }
  }

  // Page structure - the panel's Structure view (indicator-structure.js).
  function openPageStructure() {
    panel.togglePanel(true);
    tabs.switchTab('structure');
  }

  // Responsive mode - open the live-iframe responsive workbench
  function startResponsiveMode() {
    panel.togglePanel(false);
    if (window.__devtool_responsive && window.__devtool_responsive.toggle) {
      window.__devtool_responsive.toggle();
    } else {
      console.error('[Indicator] Responsive mode module not loaded');
      panel.togglePanel(true);
    }
  }

  return {
    openSketch: openSketch,
    startDesignMode: startDesignMode,
    startDesignBoard: startDesignBoard,
    startDesignOnPage: startDesignOnPage,
    startInspectMode: startInspectMode,
    openPageStructure: openPageStructure,
    startResponsiveMode: startResponsiveMode
  };
});
