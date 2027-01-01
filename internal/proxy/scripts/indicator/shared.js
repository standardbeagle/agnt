// What the parts of the indicator share and change, beside the store in indicator-data.js.
window.__devtool_part('indicator/shared', [], function() {
  'use strict';

  return {
    receiptPillTimer: 0,
    receiptStepper: null, // { id, ctl }
    bugHome: null,
    // A home set by the host page (setHome), used over bugHome and never saved.
    hostHome: null
  };
});
