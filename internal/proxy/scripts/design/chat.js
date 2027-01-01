// Talking to the agent about the element.
window.__devtool_part('design/chat', [
  'design/design-state', 'design/element-context', 'design/alternatives-view', 'design/requests'
], function(
  designState, elementContext, alternativesView, requests
) {
  'use strict';

  function getCore() { return window.__devtool_core; }

  // Chat with the agent about the current element. Returns false when the
  // message could not even be queued (nothing selected, agnt not loaded); the
  // network outcome lands on the status line once the screenshot is taken,
  // and the proxy's ack after that. extra = { intent, fitIssues,
  // contentChanges } for the fit / meaning fix requests.
  function chat(message, extra) {
    if (!designState.state.selectedElement) {
      console.error('[Design] No element selected');
      return false;
    }

    var core = getCore();
    if (!core || !core.send) {
      console.error('[Design] Core not available');
      alternativesView.setStatus('Not sent · agnt is not loaded on this page', 'danger');
      return false;
    }
    extra = extra || {};

    designState.state.chatHistory.push({
      timestamp: Date.now(),
      message: message,
      role: 'user'
    });
    alternativesView.setStatus('Sending “' + designState.clip(message, 120) + '”…', 'agent');

    // One screenshot for both the chat note and the follow-on request.
    elementContext.captureSegment(function (shot) {
      var cons = elementContext.buildConstraints() || {};
      if (extra.fitIssues) cons.fitIssues = extra.fitIssues;
      if (extra.contentChanges) cons.contentChanges = extra.contentChanges;
      var ref = requests.sendTracked('design_chat', {
        timestamp: Date.now(),
        message: message,
        intent: extra.intent || undefined,
        selector: designState.state.selector,
        xpath: designState.state.xpath,
        currentHTML: designState.state.alternatives[designState.state.currentIndex],
        originalHTML: designState.state.originalHTML,
        contextHTML: designState.state.contextHTML,
        metadata: designState.state.metadata,
        chatHistory: designState.state.chatHistory,
        slot: designState.state.slot || undefined,
        constraints: cons,
        url: window.location.href,
        screenshot: shot || undefined
      }, 'Design: ' + designState.clip(message, 40));
      if (!ref) {
        alternativesView.setStatus('Not sent · agnt is not connected · “' + designState.clip(message, 120) + '”', 'danger',
          { label: 'Retry', onClick: function () { chat(message, extra); } });
        if (designState.state.panel && !designState.state.panel.chatIn.value) designState.state.panel.chatIn.value = message;
        return;
      }
      designState.state.navSinceSend = false;
      designState.state.pendingRequest = { kind: 'chat', ref: ref, message: message, lead: 'Sent “' + designState.clip(message, 120) + '”', base: designState.state.alternatives.length, at: Date.now() };
      alternativesView.setStatus('Sent “' + designState.clip(message, 120) + '” · waiting for your AI', 'agent');
      requests.startTicker();
      if (designState.state.panel) alternativesView.renderDots();

      // Request alternatives based on chat (reuse the same screenshot).
      requests.requestAlternatives(shot, true);
    });
    return true;
  }

  return {
    chat: chat
  };
});
