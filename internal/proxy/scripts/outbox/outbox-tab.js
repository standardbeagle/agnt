// The Outbox tab: the list of messages.
window.__devtool_part('outbox/outbox-tab', [
  'outbox/shared', 'outbox/caught-messages', 'outbox/widgets', 'outbox/message-viewer',
  'outbox/outbox-styles'
], function(
  shared, caughtMessages, widgets, messageViewer, outboxStyles
) {
  'use strict';

  
  function mountTab(container) {
    outboxStyles.adoptCss(container);
    shared.tabRoot = widgets.el('div', 'agnt-outbox');
    container.appendChild(shared.tabRoot);
    renderTab();
    caughtMessages.refresh();
  }

  function unmountTab() { shared.tabRoot = null; }

  function renderTab() {
    if (!shared.tabRoot) return;
    var keep = shared.tabRoot.scrollTop;
    var focused = shared.tabRoot.getRootNode().activeElement;
    var focusId = focused && shared.tabRoot.contains(focused) ? focused.getAttribute('data-id') : null;
    shared.tabRoot.textContent = '';
    if (shared.listError) {
      var err = widgets.el('p', 'agnt-outbox-note', 'The outbox could not be read: ' + shared.listError + '. ');
      err.setAttribute('role', 'alert');
      err.appendChild(widgets.button('Try again', caughtMessages.refresh));
      shared.tabRoot.appendChild(err);
      return;
    }
    if (shared.outbox.refused) {
      shared.tabRoot.appendChild(widgets.el('p', 'agnt-outbox-note', shared.outbox.refused + ' refused: ' + (shared.outbox.last_refusal || 'see the log')));
    }
    if (!shared.messages.length) {
      shared.tabRoot.appendChild(widgets.el('p', 'agnt-outbox-empty', shared.loaded ? 'Nothing sent yet.' : 'Loading…'));
      if (shared.loaded) {
        shared.tabRoot.appendChild(widgets.el('p', 'agnt-outbox-note', 'Email from scripts agnt started lands here instead of being delivered' +
          (shared.outbox.smtp_addr ? ' (mail server ' + shared.outbox.smtp_addr + ')' : '') + '. A script that was already running needs a restart.'));
      }
      return;
    }
    var bar = widgets.el('div', 'agnt-outbox-bar');
    bar.appendChild(widgets.el('span', 'agnt-outbox-note', shared.messages.length + (shared.messages.length === 1 ? ' message' : ' messages') + ', none delivered'));
    bar.appendChild(widgets.button('Clear', function() {
      caughtMessages.request('clear').then(function() { shared.marksFor = {}; caughtMessages.refresh(); }, function(e) { shared.listError = e.message; renderTab(); });
    }, { variant: 'ghost', title: 'Forget all caught messages' }));
    shared.tabRoot.appendChild(bar);
    var list = widgets.el('ul', 'agnt-outbox-list');
    shared.messages.forEach(function(m) {
      var li = widgets.el('li');
      var row = widgets.el('button', 'agnt-outbox-row');
      row.type = 'button';
      row.setAttribute('data-id', m.id);
      if (m.unread) row.setAttribute('data-unread', '');
      var top = widgets.el('span', 'agnt-outbox-row-top');
      top.appendChild(widgets.el('span', 'agnt-outbox-kind', widgets.KIND_LABEL[m.kind] || m.kind));
      top.appendChild(widgets.el('span', 'agnt-outbox-to', widgets.recipients(m) ? 'to ' + widgets.recipients(m) : m.from || ''));
      top.appendChild(widgets.el('span', 'agnt-outbox-time', widgets.clock(m.received_at)));
      row.appendChild(top);
      row.appendChild(widgets.el('span', 'agnt-outbox-subject', widgets.titleOf(m)));
      if (m.preview && m.subject) row.appendChild(widgets.el('span', 'agnt-outbox-preview', m.preview));
      if (m.unread) row.appendChild(widgets.el('span', 'agnt-outbox-sr', 'unread'));
      row.addEventListener('click', function(e) { e.stopPropagation(); messageViewer.openViewer(m.id); });
      li.appendChild(row);
      list.appendChild(li);
    });
    shared.tabRoot.appendChild(list);
    shared.tabRoot.scrollTop = keep;
    if (focusId) {
      var back = list.querySelector('[data-id="' + focusId + '"]');
      if (back) back.focus({ preventScroll: true });
    }
  }

  return {
    mountTab: mountTab,
    unmountTab: unmountTab,
    renderTab: renderTab
  };
});
