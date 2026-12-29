// "Show at this width", on the page: the session that owns the frame, its messages in
// order, restarts and its end.
window.__devtool_style_editor_part('frame-owner', [
  'state', 'stylesheets', 'kit', 'change-ledger', 'page-selection', 'edit-scope', 'rule-target',
  'rule-edits', 'rule-edit-panel', 'style-edits', 'undo-history', 'source-rows', 'attachments',
  'frame-protocol', 'frame-owner-edits', 'frame-client'
], function(
  state, stylesheets, kit, changeLedger, pageSelection, editScope, ruleTarget, ruleEdits, ruleEditPanel,
  styleEdits, undoHistory, sourceRows, attachments, frameProtocol, frameOwnerEdits, frameClient
) {
  'use strict';

  var FRAME_WATCHDOG_MS = frameProtocol.FRAME_WATCHDOG_MS;
  var FRAME_VERIFY_REFUSAL = frameProtocol.FRAME_VERIFY_REFUSAL;
  var FRAME_OTHER_EL_UNDO_MSG = frameProtocol.FRAME_OTHER_EL_UNDO_MSG;
  var FRAME_STOPPED_MSG = frameProtocol.FRAME_STOPPED_MSG;

  function showAtThisWidth(opts) {
    if (!state.isOpen || !state.selectedElement) return false;
    var label = editScope.editScopeLabel();
    var condition = frameProtocol.mediaConditionFromScope(state.scope, label);
    if (!condition) return false;
    var primary = state.selectedElement;
    if (!primary) return false;
    if (!ruleTarget.targetMembers().length) {
      kit.showNotice('warning', 'Cannot preview', 'No elements match this selector.');
      return false;
    }
    if (changeLedger.activeSelection().concat(ruleTarget.targetMembers()).some(frameProtocol.hasUnattachedRuleEditMatching)) {
      kit.showNotice('warning', 'Rule edit active', 'Attach or undo the rule edit first');
      return false;
    }
    return openShowAtWidthSession(primary, state.scope, label, condition, opts || {});
  }
  var frameNavHookInstalled = false;

  function updateFrameLockUI() {
    if (!state.panel) return;
    var lockBanner = state.panel.querySelector('#__devtool-style-frame-lock');
    var content = state.panel.querySelector('#__devtool-style-content');
    var locked = changeLedger.activeSelection().some(frameOwnerEdits.isElementLockedByFrame);
    if (locked) {
      if (lockBanner) {
        lockBanner.textContent = 'Editing at ' + state.frameSession.width + 'px';
        lockBanner.style.display = 'flex';
      }
      state.panel.setAttribute('data-frame-readonly', '1');
      if (content) {
        content.style.pointerEvents = 'none';
        content.style.opacity = '0.6';
        var controls = content.querySelectorAll('input, select, textarea, button');
        for (var i = 0; i < controls.length; i++) {
          if (!controls[i].disabled) {
            controls[i].disabled = true;
            controls[i].setAttribute('data-frame-disabled', '1');
          }
        }
      }
    } else {
      if (lockBanner) {
        lockBanner.textContent = '';
        lockBanner.style.display = 'none';
      }
      state.panel.removeAttribute('data-frame-readonly');
      if (content) {
        content.style.pointerEvents = '';
        content.style.opacity = '';
        var reControls = content.querySelectorAll('[data-frame-disabled="1"]');
        for (var j = 0; j < reControls.length; j++) {
          reControls[j].disabled = false;
          reControls[j].removeAttribute('data-frame-disabled');
        }
      }
    }
    ruleEditPanel.refreshAllRuleEditSlots();
  }

  function getMainRevision(session, key, elKey) {
    var kRev = session.revisions[key] || 0;
    var floor = (elKey && session.elementResetFloor[elKey]) || 0;
    return kRev > floor ? kRev : floor;
  }

  function bumpMainElementFloor(session, elKey) {
    if (!session || !elKey) return;
    var next = (session.elementResetFloor[elKey] || 0) + 1;
    // Ensure floor is strictly greater than any existing revision on this element
    var prefix = elKey + '|';
    for (var k in session.revisions) {
      if (Object.prototype.hasOwnProperty.call(session.revisions, k) && k.indexOf(prefix) === 0) {
        if (session.revisions[k] >= next) next = session.revisions[k] + 1;
      }
    }
    session.elementResetFloor[elKey] = next;
    for (var k2 in session.revisions) {
      if (Object.prototype.hasOwnProperty.call(session.revisions, k2) && k2.indexOf(prefix) === 0) {
        session.revisions[k2] = next;
      }
    }
  }

  function bumpFrameRevisionsForKey(elKey, property, scope) {
    var session = state.frameSession;
    if (!session || !session.active || !elKey) return;
    var key = elKey + '|' + property + '|' + (scope || 'inline');
    session.revisions[key] = getMainRevision(session, key, elKey) + 1;
  }

  function bumpFrameRevisionsForElement(el, property, scope) {
    var session = state.frameSession;
    if (!session || !session.active || !el) return;
    var elRef = (el === session.element && session.elementRef) ? session.elementRef : frameProtocol.serializeElementRef(el);
    if (!elRef) return;
    bumpFrameRevisionsForKey(frameProtocol.elementRefKey(elRef), property, scope);
  }

  function bumpAllFrameRevisions() {
    var session = state.frameSession;
    if (!session || !session.active) return;
    session.elements.forEach(function(el) {
      bumpMainElementFloor(session, frameProtocol.elementRefKey(frameProtocol.serializeElementRef(el)));
    });
    var seenElKeys = {};
    for (var k in session.revisions) {
      if (!Object.prototype.hasOwnProperty.call(session.revisions, k)) continue;
      var parts = k.split('|');
      var elKey = parts.slice(0, 2).join('|');
      if (!seenElKeys[elKey]) {
        seenElKeys[elKey] = true;
        bumpMainElementFloor(session, elKey);
      }
    }
    for (var fk in session.elementResetFloor) {
      if (Object.prototype.hasOwnProperty.call(session.elementResetFloor, fk) && !seenElKeys[fk]) {
        bumpMainElementFloor(session, fk);
      }
    }
  }

  function clearMainWatchdog(session) {
    if (session && session.watchdogTimer) {
      clearTimeout(session.watchdogTimer);
      session.watchdogTimer = null;
    }
  }

  function armMainWatchdog(session) {
    clearMainWatchdog(session);
    if (!session || !session.active || !session.watchdogMs) return;
    var expectedEpoch = session.epoch;
    session.watchdogTimer = setTimeout(function() {
      session.watchdogTimer = null;
      if (!state.frameSession || state.frameSession !== session || !session.active) return;
      if (session.epoch !== expectedEpoch || session.answered) return;
      endMainFrameSession({ closeResponsive: false });
      kit.showNotice('warning', 'Frame disconnected', FRAME_STOPPED_MSG);
    }, session.watchdogMs);
  }

  function processMainBarrier(session, msg) {
    var target = frameOwnerEdits.resolveMainTarget(session, msg.element);
    var action = msg.action;
    var result = 'applied';
    var reason = '';

    function belongs(entry) {
      if (entry.frameSession) return entry.frameSession === session.id;
      if (entry.multi && entry.subs && target.element === session.element) {
        return entry.subs.every(function(sub) { return session.elements.indexOf(sub.elementRef) >= 0; });
      }
      return false;
    }
    state.applyingFrameOp = true;
    try {
      if (action === 'undo') {
        var topH = state.history.length > 0 ? state.history[state.history.length - 1] : null;
        if (!topH) {
          result = 'noop';
        } else if (!belongs(topH) && !frameOwnerEdits.historyEntryBelongsToElement(topH, target.element, target.narrowKey)) {
          result = 'refused';
          reason = FRAME_OTHER_EL_UNDO_MSG;
        } else {
          undoHistory.undo();
        }
      } else if (action === 'redo') {
        var topR = state.redo.length > 0 ? state.redo[state.redo.length - 1] : null;
        if (!topR) {
          result = 'noop';
        } else if (!belongs(topR) && !frameOwnerEdits.redoEntryBelongsToElement(topR, target.element, target.narrowKey)) {
          result = 'refused';
          reason = 'The last undone change is on another element; redo it in the main window';
        } else {
          // Temporarily align selectedElement/scope if needed for redo of this element
          var prevSel = state.selectedElement;
          var prevScope = state.scope;
          var prevScopeW = state.scopeWidth;
          if (!topR.narrowOnly && target.element && topR.element === target.element) {
            state.selectedElement = target.element;
            if (topR.scope && topR.scope !== 'inline') {
              state.scope = session.scope;
            }
          }
          var redoScope = topR.ruleMatchSnap ? topR.ruleMatchSnap.scope : topR.scope;
          if (belongs(topR)) state.scope = editScope.scopeKey(redoScope);
          try {
            undoHistory.redo();
          } finally {
            state.selectedElement = prevSel;
            state.scope = prevScope;
            state.scopeWidth = prevScopeW;
            changeLedger.syncPrimaryLedger();
          }
        }
      } else if (action === 'reset') {
        if (session.target || msg.property) {
          var oldScope = state.scope, oldTarget = state.editTarget;
          state.editTarget = session.target;
          try {
            if (msg.property) styleEdits.resetInlineStyleEdit(msg.property);
            else ruleEdits.pendingRuleEdits().slice().forEach(function(re) {
              if (re.frameSession !== session.id) return;
              state.scope = editScope.scopeKey(re.scope);
              styleEdits.resetInlineStyleEdit(re.property);
            });
          } finally {
            state.scope = oldScope;
            state.editTarget = oldTarget;
          }
        } else if (target.element === session.element) {
          session.elements.forEach(function(el) { frameOwnerEdits.resetSingleElement(el, null); });
          var keepStep = function(entry) { return entry.attached || !entry.multi || !belongs(entry); };
          state.history = state.history.filter(keepStep);
          state.redo = state.redo.filter(keepStep);
        } else frameOwnerEdits.resetSingleElement(target.element, target.narrowKey);
        bumpMainElementFloor(session, target.elKey);
      } else if (action === 'attach') {
        var attaching = attachments.attachStyleEdits(false);
        bumpMainElementFloor(session, target.elKey);
      } else {
        result = 'refused';
        reason = 'Unknown barrier action: ' + action;
      }
    } finally {
      state.applyingFrameOp = false;
    }

    var syncPayload = frameOwnerEdits.collectSyncPayload(session, msg.element);
    // Advance expectedSeq by 1 in the sync payload since this barrier itself is
    // about to increment session.expectedSeq right after returning.
    syncPayload.nextSeq = session.expectedSeq + 1;
    var ans = {
      t: 'barrier-ack',
      epoch: session.epoch,
      opId: msg.opId,
      result: result,
      sync: syncPayload
    };
    if (reason) ans.reason = reason;
    return attaching ? attaching.then(function() { return ans; }) : ans;
  }

  function enqueueMainSeqMessage(session, msg) {
    // Recorded answers: a resent opId gets the recorded answer and is never applied twice.
    if (msg.opId && Object.prototype.hasOwnProperty.call(session.recordedAnswers, msg.opId)) {
      try { session.port.postMessage(session.recordedAnswers[msg.opId]); } catch (e) { /* ignore */ }
      return;
    }
    var seq = typeof msg.seq === 'number' ? msg.seq : session.expectedSeq;
    if (seq < session.expectedSeq) {
      // Stale/duplicate sequence already processed
      return;
    }
    if (session.waitingForAttach && seq === session.expectedSeq) return;
    if (seq > session.expectedSeq) {
      // Hold until the earlier seq gap fills
      session.holdBuffer[seq] = msg;
      return;
    }
    // seq === session.expectedSeq: process this message and drain any contiguous held messages
    var cur = msg;
    while (cur) {
      if (cur.opId && Object.prototype.hasOwnProperty.call(session.recordedAnswers, cur.opId)) {
        try { session.port.postMessage(session.recordedAnswers[cur.opId]); } catch (e0) { /* ignore */ }
      } else {
        var ans = cur.t === 'barrier' ? processMainBarrier(session, cur) : frameOwnerEdits.processMainOp(session, cur);
        if (ans && ans.then) {
          session.waitingForAttach = true;
          ans.then(function(reply) {
            if (session.epoch !== reply.epoch) return;
            session.waitingForAttach = false;
            if (cur.opId) session.recordedAnswers[cur.opId] = reply;
            try { session.port.postMessage(reply); } catch (e) { /* disconnected */ }
            session.expectedSeq++;
            var held = session.holdBuffer[session.expectedSeq];
            if (held) {
              delete session.holdBuffer[session.expectedSeq];
              enqueueMainSeqMessage(session, held);
            }
          });
          return;
        }
        if (cur.opId) session.recordedAnswers[cur.opId] = ans;
        try { session.port.postMessage(ans); } catch (e1) { /* ignore */ }
      }
      session.expectedSeq++;
      var next = session.holdBuffer[session.expectedSeq];
      if (next) {
        delete session.holdBuffer[session.expectedSeq];
        cur = next;
      } else {
        cur = null;
      }
    }
  }

  function restartMainEpoch(reason, newPort) {
    var session = state.frameSession;
    if (!session || !session.active) return null;
    var newEpoch = frameProtocol.nextFrameEpoch();
    session.epoch = newEpoch;
    session.waitingForAttach = false;
    session.expectedSeq = 1;
    session.holdBuffer = {};
    session.answered = false;

    if (newPort) {
      if (session.port) {
        try { session.port.onmessage = null; } catch (e0) { /* ignore */ }
      }
      session.port = newPort;
      bindMainPort(session);
    }

    // If element left DOM in main window after navigation/re-render, take elementGone path
    if (session.element && !session.element.isConnected) {
      attachments.attachPending();
    }

    if (typeof session.onNewEpoch === 'function') {
      session.onNewEpoch(newEpoch, reason);
    } else if (!newPort && session.port) {
      // Same port (e.g. SPA pushState/replaceState/popstate): notify frame of new epoch
      try {
        session.port.postMessage({
          t: 'epoch',
          epoch: newEpoch,
          width: session.width,
          scope: session.scope,
          scopeLabel: session.scopeLabel,
          element: session.element && session.element.isConnected ? frameProtocol.serializeElementRef(session.element) : session.elementRef
        });
      } catch (e1) { /* ignore */ }
    }
    armMainWatchdog(session);
    return newEpoch;
  }

  function onMainPortMessage(ev) {
    var msg = ev && ev.data;
    var session = state.frameSession;
    if (!msg || !session || !session.active) return;
    // Ignore messages from any earlier/other epoch.
    if (msg.epoch !== session.epoch) return;

    session.answered = true;
    clearMainWatchdog(session);

    if (msg.t === 'width') {
      sourceRows.chooseWidth(msg.label, msg.lo, msg.hi, msg.pseudo);
      return;
    }
    if (msg.t === 'hello') {
      // Clear any orphaned holdBuffer on resync so frame & main realign cleanly
      session.holdBuffer = {};
      var syncMsg = frameOwnerEdits.collectSyncPayload(session);
      try { session.port.postMessage(syncMsg); } catch (e) { /* ignore */ }
      return;
    }
    if (msg.t === 'op' || msg.t === 'barrier') {
      enqueueMainSeqMessage(session, msg);
      return;
    }
    if (msg.t === 'nav') {
      restartMainEpoch('nav');
      return;
    }
    if (msg.t === 'done') {
      endMainFrameSession({ closeResponsive: true });
      return;
    }
    if (msg.t === 'verify-failed') {
      endMainFrameSession({ closeResponsive: true });
      kit.showNotice('warning', 'Cannot preview width', msg.reason || FRAME_VERIFY_REFUSAL);
    }
  }

  function bindMainPort(session) {
    if (!session || !session.port) return;
    session.port.onmessage = onMainPortMessage;
    if (typeof session.port.start === 'function') {
      try { session.port.start(); } catch (e) { /* ignore */ }
    }
  }

  function openFrameSessionWithPort(element, width, scope, scopeLabel, condition, port, opts) {
    opts = opts || {};
    if (state.frameSession && state.frameSession.active) {
      endMainFrameSession({ closeResponsive: false });
    }
    var epoch = opts.epoch || frameProtocol.nextFrameEpoch();
    var session = {
      active: true,
      id: epoch,
      epoch: epoch,
      width: frameProtocol.clampFrameWidth(width),
      scope: scope || state.scope,
      scopeLabel: scopeLabel || editScope.editScopeLabel(),
      condition: condition || '',
      element: element,
      elementRef: frameProtocol.serializeElementRef(element),
      elements: pageSelection.isInSelection(element) ? changeLedger.activeSelection().slice() : [element],
      target: state.editTarget,
      port: port,
      expectedSeq: 1,
      holdBuffer: {},
      revisions: {},
      elementResetFloor: {},
      recordedAnswers: {},
      watchdogTimer: null,
      watchdogMs: typeof opts.watchdogMs === 'number' ? opts.watchdogMs : FRAME_WATCHDOG_MS,
      answered: false,
      viaResponsive: !!opts.viaResponsive,
      onNewEpoch: typeof opts.onNewEpoch === 'function' ? opts.onNewEpoch : null
    };
    if (session.target && session.target.match) {
      var ctx = stylesheets.isRuleInDocument(session.target.match.rule);
      if (ctx) session.pinned = { order: ctx.order, selector: ctx.writtenSelector, conditions: ctx.conditionText };
    }
    state.frameSession = session;
    bindMainPort(session);
    updateFrameLockUI();
    sourceRows.refreshWidths();
    armMainWatchdog(session);
    return session;
  }

  function endMainFrameSession(opts) {
    opts = opts || {};
    var session = state.frameSession;
    if (!session) return;
    session.active = false;
    clearMainWatchdog(session);
    if (session.port) {
      try { session.port.onmessage = null; } catch (e) { /* ignore */ }
      if (typeof session.port.close === 'function') {
        try { session.port.close(); } catch (e2) { /* ignore */ }
      }
    }
    var wasResponsive = session.viaResponsive;
    state.frameSession = null;
    updateFrameLockUI();
    sourceRows.refreshWidths();
    if (opts.closeResponsive && wasResponsive && window.__devtool_responsive && typeof window.__devtool_responsive.close === 'function') {
      try { window.__devtool_responsive.close(); } catch (e3) { /* ignore */ }
    }
  }

  function openShowAtWidthSession(element, scope, scopeLabel, condition, opts) {
    opts = opts || {};
    var candidates = frameProtocol.widthCandidatesForCondition(condition, window.innerWidth);
    var firstWidth = candidates[0];

    // If caller supplied a verifyWindow (or test matchMedia harness), verify
    // the condition across candidates before opening any session.
    if (opts.verifyWindow) {
      var vres = frameProtocol.verifyConditionInWindow(condition, opts.verifyWindow, candidates, opts.setWidth);
      if (!vres.ok) {
        kit.showNotice('warning', 'Cannot preview width', vres.reason);
        return false;
      }
      firstWidth = vres.width;
    }

    // Direct MessagePort path (used by two-runtime tests or custom harnesses)
    if (opts.port) {
      openFrameSessionWithPort(element, firstWidth, scope, scopeLabel, condition, opts.port, opts);
      return true;
    }

    // Real browser path: reuse responsive-mode.js to open the iframe at width
    // and hand it port2 restricted to window.location.origin.
    var resp = window.__devtool_responsive;
    if (!resp || typeof resp.openAtWidth !== 'function') {
      kit.showNotice('warning', 'Responsive mode unavailable', 'Responsive mode is not loaded.');
      return false;
    }

    var epoch = frameProtocol.nextFrameEpoch();
    var ch = new MessageChannel();
    var initMsg = {
      __devtool_inspect_channel: true,
      epoch: epoch,
      width: firstWidth,
      scope: scope,
      scopeLabel: scopeLabel,
      condition: condition,
      candidates: candidates,
      element: frameProtocol.serializeElementRef(element)
    };

    var opened = resp.openAtWidth(firstWidth, {
      port: ch.port2,
      message: initMsg,
      origin: window.location.origin,
      onLoad: function(fWin) {
        var curSession = state.frameSession;
        if (!curSession || !curSession.active) return;
        // Frame reloaded: create fresh channel + new epoch and hand port2
        var nextCh = new MessageChannel();
        var nextEp = restartMainEpoch('reload', nextCh.port1);
        if (nextEp) {
          resp.handPort(nextCh.port2, {
            __devtool_inspect_channel: true,
            epoch: nextEp,
            width: curSession.width,
            scope: curSession.scope,
            scopeLabel: curSession.scopeLabel,
            condition: curSession.condition,
            element: curSession.element && curSession.element.isConnected ? frameProtocol.serializeElementRef(curSession.element) : curSession.elementRef
          }, window.location.origin);
        }
      },
      onClose: function() {
        if (state.frameSession && state.frameSession.active) {
          endMainFrameSession({ closeResponsive: false });
        }
      }
    });

    if (!opened || opened.open === false) {
      try { ch.port1.close(); ch.port2.close(); } catch (e) { /* ignore */ }
      return false;
    }

    // If frame window is already readable, verify matchMedia immediately.
    var fWin0 = typeof resp.getFrameWindow === 'function' ? resp.getFrameWindow() : null;
    if (fWin0 && fWin0.document && fWin0.document.readyState === 'complete' && fWin0.location && fWin0.location.href !== 'about:blank') {
      var vr0 = frameProtocol.verifyConditionInWindow(condition, fWin0, candidates, function(w) { resp.setWidth(w); });
      if (!vr0.ok) {
        try { ch.port1.close(); ch.port2.close(); } catch (e2) { /* ignore */ }
        resp.close();
        kit.showNotice('warning', 'Cannot preview width', vr0.reason);
        return false;
      }
      firstWidth = vr0.width;
    }

    openFrameSessionWithPort(element, firstWidth, scope, scopeLabel, condition, ch.port1, {
      epoch: epoch,
      viaResponsive: true,
      onNewEpoch: function(nextEp, reason) {
        if (reason === 'nav' && state.frameSession && state.frameSession.port) {
          var s = state.frameSession;
          try {
            s.port.postMessage({
              t: 'epoch',
              epoch: nextEp,
              width: s.width,
              scope: s.scope,
              scopeLabel: s.scopeLabel,
              element: s.element && s.element.isConnected ? frameProtocol.serializeElementRef(s.element) : s.elementRef
            });
          } catch (e3) { /* ignore */ }
        }
      }
    });
    return true;
  }

  function installFrameNavHooks() {
    if (frameNavHookInstalled) return;
    frameNavHookInstalled = true;

    function onFrameRouteChange() {
      var fc = state.frameClient;
      if (!fc || !fc.active || !fc.port) return;
      var oldEpoch = fc.epoch;
      frameClient.clearFrameClientTimers(fc);
      fc.inFlight = [];
      fc.pendingBarrier = null;
      try { fc.port.postMessage({ t: 'nav', epoch: oldEpoch }); } catch (e) { /* ignore */ }
    }

    if (window.history) {
      if (typeof window.history.pushState === 'function') {
        var origPush = window.history.pushState;
        window.history.pushState = function() {
          var r = origPush.apply(this, arguments);
          onFrameRouteChange();
          return r;
        };
      }
      if (typeof window.history.replaceState === 'function') {
        var origReplace = window.history.replaceState;
        window.history.replaceState = function() {
          var r = origReplace.apply(this, arguments);
          onFrameRouteChange();
          return r;
        };
      }
    }
    window.addEventListener('popstate', onFrameRouteChange);
  }

  return {
    showAtThisWidth: showAtThisWidth,
    updateFrameLockUI: updateFrameLockUI,
    getMainRevision: getMainRevision,
    bumpFrameRevisionsForKey: bumpFrameRevisionsForKey,
    bumpFrameRevisionsForElement: bumpFrameRevisionsForElement,
    bumpAllFrameRevisions: bumpAllFrameRevisions,
    restartMainEpoch: restartMainEpoch,
    openFrameSessionWithPort: openFrameSessionWithPort,
    endMainFrameSession: endMainFrameSession,
    installFrameNavHooks: installFrameNavHooks
  };
});
