// Telling the agent about an edit, and what it says about it.
window.__devtool_part('transform/edit-request', [
  'transform/handle-state', 'transform/handles'
], function(
  handleState, handles
) {
  'use strict';

  function getCore() { return window.__devtool_core; }
  function getUtils() { return window.__devtool_utils; }
  function getStore() { return window.__devtool_override_store; }

  // queueMultiEdit hands a finished multi-element resize or move drag to the
  // style editor as ONE history step covering every selected element.
  function queueMultiEdit(d) {
    var se = window.__devtool_style_editor;
    if (!se || typeof se.queueMultiResize !== 'function' || typeof se.isOpen !== 'function' || !se.isOpen()) return false;
    var store = getStore();
    var scope = editScope();
    var kind = d.def.move ? 'move' : 'resize';
    var payloadItems = [];
    for (var i = 0; i < d.items.length; i++) {
      var item = d.items[i];
      if (!item || !item.el || !item.el.isConnected || !item.props || Object.keys(item.props).length === 0) continue;
      var oid = item.el.getAttribute(store.OID_ATTR);
      var scopedPrev = null;
      if (scope && scope !== 'inline' && typeof se.scopeResize === 'function') {
        try {
          scopedPrev = se.scopeResize(item.el, item.props) || {};
          store.pop(oid);
          if (item.prevRule && Object.keys(item.prevRule).length) store.upsert(oid, item.prevRule);
        } catch (e) {
          console.error('[DevTool] transform: moving multi-resize into ' + scope + ' failed', e);
          scopedPrev = null;
        }
      }
      payloadItems.push({
        element: item.el,
        oid: oid,
        props: item.props,
        before: item.before,
        prevRule: item.prevRule,
        scopedPrev: scopedPrev,
        tokens: sizeTokens(item.props, d.dimCandidates),
        fixedNotes: item.notes
      });
    }
    var ok = false;
    try {
      ok = se.queueMultiResize({
        kind: kind,
        scope: scope,
        items: payloadItems
      }) !== false;
    } catch (e) {
      console.error('[DevTool] transform: queueing multi-resize failed', e);
      ok = false;
    }
    handles.scheduleReposition();
    return ok;
  }

  // queueEdit hands a finished drag to the style editor's change queue.
  // While the editor edits a state or a width the preview moves from the
  // base override into that scoped rule, as the queued change says.
  // Returns false when no open style editor took it.
  function queueEdit(d) {
    var se = window.__devtool_style_editor;
    if (!se || typeof se.queueResize !== 'function' || typeof se.isOpen !== 'function' || !se.isOpen()) return false;
    var store = getStore();
    var oid = handleState.state.element.getAttribute(store.OID_ATTR);
    var scope = editScope();
    var scopedPrev = null;
    if (scope && scope !== 'inline' && typeof se.scopeResize === 'function') {
      try {
        scopedPrev = se.scopeResize(handleState.state.element, d.props) || {};
        store.pop(oid);
        if (d.prevRule && Object.keys(d.prevRule).length) store.upsert(oid, d.prevRule);
      } catch (e) {
        console.error('[DevTool] transform: moving the resize into ' + scope + ' failed', e);
        scopedPrev = null;
        scope = 'inline';
      }
    }
    var ok = false;
    try {
      ok = se.queueResize({
        element: handleState.state.element,
        oid: oid,
        kind: d.def.move ? 'move' : 'resize',
        props: d.props,
        before: d.before,
        prevRule: d.prevRule,
        scope: scope,
        scopedPrev: scopedPrev,
        tokens: sizeTokens(d.props, d.dimCandidates)
      }) !== false;
    } catch (e) {
      console.error('[DevTool] transform: queueing the resize failed', e);
      ok = false;
    }
    handles.scheduleReposition();
    return ok;
  }

  // ── Emit ───────────────────────────────────────────────────────────────────

  function emitEdit(d) {
    var core = getCore();
    if (!core || !core.send) {
      console.warn('[DevTool] transform: core unavailable; design_edit not sent');
      notify('error', 'agnt is not loaded on this page, so the new size was not sent to your AI.', 'Resize not sent');
      return;
    }
    var store = getStore();
    var oid = handleState.state.element.getAttribute(store.OID_ATTR);
    var deltas = store.read(oid) || d.props;
    var cs = getComputedStyle(handleState.state.element);
    var clientId = newClientId();
    var label = describeEdit(handleState.state.selector, cs);

    // While the style editor edits a state or a width, the resize belongs
    // there: its preview moves from the base override into that scoped rule.
    var scope = editScope();
    var se = window.__devtool_style_editor;
    if (scope && scope !== 'inline' && se && typeof se.scopeResize === 'function') {
      try { se.scopeResize(handleState.state.element, d.props); store.pop(oid); if (d.prevRule) store.upsert(oid, d.prevRule); } catch (e) { /* keep the base preview */ }
    }
    var sent = core.send('design_edit', {
      client_id: clientId,
      selector: handleState.state.selector,
      xpath: handleState.state.xpath,
      oid: oid,
      deltas: deltas,
      computedBefore: d.before,
      computedAfter: { width: cs.width, height: cs.height, boxSizing: cs.boxSizing },
      sources: d.sources,
      tokens: sizeTokens(deltas, d.dimCandidates),
      scope: scope,
      metadata: buildMetadata(handleState.state.element)
    });
    if (!sent) {
      notify('error', 'agnt is not connected to the proxy, so ' + label + ' was not sent to your AI. Drag again once it reconnects.', 'Resize not sent');
      return;
    }
    awaitAck(clientId, label);
    // Tell the other surfaces a resize went out, so the style editor's undo
    // history can take it back (and tell the AI).
    try {
      document.dispatchEvent(new CustomEvent('devtool:design-state', {
        detail: { source: 'transform', kind: 'resize', element: handleState.state.element, oid: oid,
          prevRule: d.prevRule, before: d.before, props: d.props }
      }));
    } catch (e) { /* no CustomEvent: no undo for this resize */ }
  }

  // ── Delivery outcome ───────────────────────────────────────────────────────
  //
  // The proxy answers every design_edit with a panel_ack keyed by client_id:
  // delivered (your AI session took it), logged (no AI session attached; the
  // edit is in agnt's proxy log, where a channel-mode or watching AI reads
  // it) or failed. Each outcome is a toast, so a release never vanishes. No
  // ack in ACK_TIMEOUT_MS says so too.
  var ACK_TIMEOUT_MS = 8000;
  var pendingAcks = {};
  var ackSeq = 0;
  var ackListening = false;

  function newClientId() {
    ackSeq++;
    return 'resize-' + Date.now().toString(36) + '-' + ackSeq + '-' + Math.random().toString(36).slice(2, 6);
  }

  function describeEdit(selector, cs) {
    return (selector || 'the element') + ' at ' + Math.round(parseFloat(cs.width) || 0) + ' \u00d7 ' +
      Math.round(parseFloat(cs.height) || 0);
  }

  function awaitAck(clientId, label) {
    listenForAcks();
    pendingAcks[clientId] = {
      label: label,
      timer: setTimeout(function() {
        if (!pendingAcks[clientId]) return;
        delete pendingAcks[clientId];
        notify('warning', 'agnt did not confirm ' + label + '; it may not have reached your AI.', 'Resize unconfirmed');
      }, ACK_TIMEOUT_MS)
    };
  }

  function listenForAcks() {
    if (ackListening) return;
    var core = getCore();
    if (!core || typeof core.onMessage !== 'function') return;
    ackListening = core.onMessage(onAck) !== false;
  }

  function onAck(message) {
    if (!message || message.type !== 'panel_ack' || typeof message.client_id !== 'string') return;
    var p = pendingAcks[message.client_id];
    if (!p) return;
    delete pendingAcks[message.client_id];
    clearTimeout(p.timer);
    if (message.status === 'delivered') {
      notify('success', 'Your AI has ' + p.label + ' and will write it into the source.', 'Sent to your AI');
    } else if (message.status === 'logged') {
      notify('warning', 'No AI session is attached, so nobody took ' + p.label + ' live. It is saved in agnt\u2019s proxy log; start your AI with agnt run to get resizes straight away.', 'Saved, no AI session');
    } else {
      notify('error', p.label + ' was not sent: ' + (message.error || 'your AI session did not accept it') + '.', 'Resize not sent');
    }
  }

  // notify shows the outcome as a toast; without the toast module it falls
  // back to the console so the outcome is still recorded somewhere visible.
  function notify(kind, message, title) {
    var t = window.__devtool_toast;
    if (t && typeof t[kind] === 'function') {
      try { t[kind](message, title); return; } catch (e) { /* fall through to console */ }
    }
    (kind === 'error' ? console.error : console.warn)('[DevTool] transform: ' + title + ': ' + message);
  }

  // sizeTokens names the token each sent width/height equals.
  function sizeTokens(deltas, candidates) {
    var out = {};
    var names = candidates && candidates.names;
    if (!names || !deltas) return out;
    ['width', 'height'].forEach(function(p) {
      var v = deltas[p];
      if (!v || !/px$/.test(v)) return;
      var n = names[parseFloat(v)];
      if (n) out[p] = n;
    });
    return out;
  }

  // editScope: the style editor's Edit menu ("inline" for the base style),
  // so a resize made while editing a state or a width says so.
  function editScope() {
    var se = window.__devtool_style_editor;
    try { return se && typeof se.editScopeLabel === 'function' ? se.editScopeLabel() : 'inline'; } catch (e) { return 'inline'; }
  }

  // authoredSources asks the style editor where each property is authored
  // ({prop: {selector, sheet, media, value, important}}); {} without it.
  function authoredSources(element, props) {
    var out = {};
    var se = window.__devtool_style_editor;
    if (!se || typeof se.authoredSource !== 'function') return out;
    for (var i = 0; i < props.length; i++) {
      try {
        // authoredSourceFor sees through inline values agnt itself wrote.
        var src = typeof se.authoredSourceFor === 'function' ? se.authoredSourceFor(element, props[i])
          : se.authoredSource(element, props[i], element.style.getPropertyValue(props[i]));
        if (src && src.selector) out[props[i]] = src;
      } catch (e) {
        // A source we cannot resolve is left out; the computed delta still goes.
      }
    }
    return out;
  }

  function buildMetadata(element) {
    return {
      tag: element.tagName.toLowerCase(),
      id: element.id || null,
      classes: Array.prototype.slice.call(element.classList),
      attributes: captureAttributes(element),
      text: (element.textContent || '').trim().substring(0, 100),
      rect: { width: element.offsetWidth, height: element.offsetHeight }
    };
  }

  function captureAttributes(element) {
    var attrs = {};
    var list = element.attributes;
    for (var i = 0; i < list.length; i++) {
      attrs[list[i].name] = getUtils().exportAttrValue(element, list[i]);
    }
    return attrs;
  }

  return {
    queueMultiEdit: queueMultiEdit,
    queueEdit: queueEdit,
    emitEdit: emitEdit,
    newClientId: newClientId,
    awaitAck: awaitAck,
    notify: notify,
    editScope: editScope,
    authoredSources: authoredSources,
    buildMetadata: buildMetadata
  };
});
