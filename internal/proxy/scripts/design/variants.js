// Alternatives as a variant set that a walkthrough can show.
window.__devtool_part('design/variants', [], function() {
  'use strict';

  // Declarative publish variants are kept separate from HTML alternatives.
  // The variant engine owns validation and DOM mutation; design mode only
  // provides a small import/export bridge for authoring hand-off.
  var importedVariantSet = null;
  var importedVariantEngine = null;

  function cloneJSON(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function importVariantSet(variantSet, routeBinding, opts) {
    var api = window.__variantEngine;
    if (!api || typeof api.create !== 'function') {
      throw new Error('[Design] Variant engine not available');
    }
    var snapshot = cloneJSON(variantSet);
    var next = api.create(cloneJSON(snapshot), routeBinding || { when: 'any' }, opts || {});
    if (importedVariantEngine) importedVariantEngine.destroy();
    importedVariantSet = snapshot;
    importedVariantEngine = next;
    return { success: true, variantIds: next.variantIds() };
  }

  function exportVariantSet() {
    return importedVariantSet ? cloneJSON(importedVariantSet) : null;
  }

  function applyVariant(variantId) {
    if (!importedVariantEngine) throw new Error('[Design] No VariantSet imported');
    importedVariantEngine.apply(variantId);
  }

  function revertVariant() {
    if (importedVariantEngine) importedVariantEngine.revert();
  }

  return {
    importVariantSet: importVariantSet,
    exportVariantSet: exportVariantSet,
    applyVariant: applyVariant,
    revertVariant: revertVariant
  };
});
