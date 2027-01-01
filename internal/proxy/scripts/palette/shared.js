// What the parts of the palette share and change.
window.__devtool_part('palette/shared', [], function() {
  'use strict';

  return {
    floatKey: '__devtool_palette_float',
    floating: false,
    // undoStack entries: { property, prevValue, element }. Cleared on hide()
    // because undoing an edit on a no-longer-selected element would silently
    // mutate page state the user can no longer see.
    undoStack: [],
    // applyingRemote suppresses outbound dispatches while we apply an event
    // received from the other surface. Without this guard, applyStyle's
    // dispatch would echo back to the panel even though the panel originated
    // the change. The guard works alongside the source-tag filter — both are
    // needed because React-style controlled inputs can fire input events on
    // programmatic value changes.
    applyingRemote: false
  };
});
