// Design Iteration Module
// Enables iterative design exploration by selecting elements and generating alternatives
window.__devtool_part('design', [
  'design/variants', 'design/selection', 'design/element-context', 'design/panel', 'design/swap',
  'design/chat', 'design/ship', 'design/session'
], function(
  variants, selection, elementContext, panel, swap, chat, ship, session
) {
  'use strict';

  // Export public API
  window.__devtool_design = {
    start: session.start,
    stop: session.stop,
    selectElement: selection.selectElement,
    next: swap.next,
    previous: swap.previous,
    addAlternative: swap.addAlternative,
    addAlternatives: swap.addAlternatives,
    applyAlternative: swap.applyAlternative,
    setMode: panel.setMode,
    chat: chat.chat,
    ship: ship.ship,
    getState: session.getState,
    importVariantSet: variants.importVariantSet,
    exportVariantSet: variants.exportVariantSet,
    applyVariant: variants.applyVariant,
    revertVariant: variants.revertVariant,
    // Read-only checks, also used by tests: what the guards say about markup.
    checkContent: function (html) { return elementContext.contentChanges(html); }
  };

  // A ship requested before the last reload is verified on this load.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(ship.checkShippedOnLoad, 0); });
  } else {
    setTimeout(ship.checkShippedOnLoad, 0);
  }
});

window.__devtool_part.start();
