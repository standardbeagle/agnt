// Taking an edit back.
window.__devtool_part('transform/revert', [
  'transform/handle-state', 'transform/handles', 'transform/edit-request'
], function(
  handleState, handles, editRequest
) {
  'use strict';

  function getCore() { return window.__devtool_core; }
  function getUtils() { return window.__devtool_utils; }
  function getStore() { return window.__devtool_override_store; }

  // revert takes a sent resize back: the preview returns to its rule before
  // the drag, and the AI gets a design_edit marked revert with the earlier
  // size, so the source goes back too.
  function revert(element, oid, prevRule, before, props) {
    var store = getStore();
    var core = getCore();
    if (!store || !element || !oid) return false;
    store.pop(oid);
    if (prevRule && Object.keys(prevRule).length) store.upsert(oid, prevRule);
    var deltas = {};
    for (var k in (props || {})) {
      if (!Object.prototype.hasOwnProperty.call(props, k)) continue;
      deltas[k] = prevRule && prevRule[k] ? prevRule[k] : (before && before[k] ? before[k] : (k === 'transform' ? 'none' : ''));
    }
    handles.scheduleReposition();
    if (!core || !core.send) return true;
    var cs = getComputedStyle(element);
    var clientId = editRequest.newClientId();
    var sel = handles.safeSelector(element);
    var sent = core.send('design_edit', {
      client_id: clientId,
      selector: sel,
      xpath: getUtils().generateXPath(element),
      oid: oid,
      deltas: deltas,
      computedBefore: { width: cs.width, height: cs.height },
      computedAfter: before || {},
      revert: true,
      scope: editRequest.editScope(),
      metadata: editRequest.buildMetadata(element)
    });
    if (sent) editRequest.awaitAck(clientId, 'the undo of the resize');
    else editRequest.notify('error', 'agnt is not connected to the proxy, so the undo was not sent to your AI.', 'Undo not sent');
    return true;
  }

  // restorePreview puts the base preview rule back to what it was before a
  // queued (not yet attached) resize, without telling the AI: nothing was
  // sent. With props, only those properties go back (a row's reset).
  function restorePreview(element, oid, prevRule, props) {
    var store = getStore();
    if (!store || !element || !oid) return false;
    var now = store.read(oid) || {};
    var next = {};
    var k;
    for (k in now) if (Object.prototype.hasOwnProperty.call(now, k)) next[k] = now[k];
    var keys = props ? Object.keys(props) : Object.keys(now);
    if (!props && prevRule) {
      for (k in prevRule) if (Object.prototype.hasOwnProperty.call(prevRule, k) && keys.indexOf(k) < 0) keys.push(k);
    }
    for (var i = 0; i < keys.length; i++) {
      k = keys[i];
      if (prevRule && prevRule[k]) next[k] = prevRule[k];
      else delete next[k];
    }
    store.pop(oid);
    if (Object.keys(next).length) store.upsert(oid, next);
    if (element === handleState.state.element) handles.scheduleReposition();
    return true;
  }

  return {
    revert: revert,
    restorePreview: restorePreview
  };
});
