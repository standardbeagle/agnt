// What the tab and the viewer share: the messages, the open viewer and its notes.
window.__devtool_part('outbox/shared', [], function() {
  'use strict';

  return {
    outbox: { active: false, count: 0, unread: 0 },
    messages: [],
    loaded: false,
    listError: '',
    tabRoot: null, // the tab's container while it is showing
    viewer: null, // the open viewer
    marksFor: {}, // message id -> { notes: [...], sent: bool }
    noteSeq: 0
  };
});
