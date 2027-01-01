// Outbox: the email and notifications the app sent, caught by agnt and shown
// in the panel (chrome role). See internal/proxy/outbox.go for the server side.
//
// The tab exists only while the project's outbox is on (outbox_state). A
// message opens in a viewer over the page: click a part of it, or drag over
// some words, write what is wrong, and send the numbered corrections to your
// AI. When the app sends the same message again, the two are offered side by
// side.
//
// A message is untrusted content. It is rendered by the proxy into a document
// with its own policy, inside a frame that cannot run scripts. A layer above
// the frame takes every click, so nothing in the message can be pressed and no
// link is followed. Everything this file puts in the panel itself is text.
window.__devtool_part('outbox', [
  'outbox/shared', 'outbox/caught-messages', 'outbox/outbox-tab', 'outbox/message-viewer'
], function(
  shared, caughtMessages, outboxTab, messageViewer
) {
  'use strict';

  var core = window.__devtool_core;

  if (core && typeof core.onMessage === 'function') core.onMessage(caughtMessages.onMessage);

  window.__devtool_outbox = {
    state: function() { return shared.outbox; },
    mountTab: outboxTab.mountTab,
    unmountTab: outboxTab.unmountTab,
    open: messageViewer.openViewer,
    close: messageViewer.closeViewer
  };
});

window.__devtool_part.start(function() {
  if (window.__devtool_outbox) return;
  return true;
});
