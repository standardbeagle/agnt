// "Show at this width", inside the frame: previews edits and sends them to the page.
window.__devtool_style_editor_part('frame-client', [
  'theme', 'state', 'stylesheets', 'kit', 'change-ledger', 'page-selection', 'edit-scope', 'rule-target',
  'rule-edits', 'source-rows', 'frame-protocol', 'frame-owner', 'inspect-panel'
], function(
  theme, state, stylesheets, kit, changeLedger, pageSelection, editScope, ruleTarget, ruleEdits,
  sourceRows, frameProtocol, frameOwner, inspectPanel
) {
  'use strict';

  var SE_Z = theme.SE_Z;
  var TOKENS = theme.TOKENS;
  var FRAME_RESEND_DELAYS = frameProtocol.FRAME_RESEND_DELAYS;
  var FRAME_PAUSE_AFTER_LAST_MS = frameProtocol.FRAME_PAUSE_AFTER_LAST_MS;
  var FRAME_SESSION_END_AFTER_PAUSE_MS = frameProtocol.FRAME_SESSION_END_AFTER_PAUSE_MS;
  var FRAME_PAUSED_MSG = frameProtocol.FRAME_PAUSED_MSG;
  var FRAME_FINGERPRINT_MISMATCH_MSG = frameProtocol.FRAME_FINGERPRINT_MISMATCH_MSG;

  var frameWindowMsgListenerInstalled = false;

  function clearFrameClientTimers(fc) {
    if (!fc) return;
    for (var i = 0; i < fc.inFlight.length; i++) {
      if (fc.inFlight[i].timer) {
        clearTimeout(fc.inFlight[i].timer);
        fc.inFlight[i].timer = null;
      }
    }
    if (fc.pendingBarrier && fc.pendingBarrier.timer) {
      clearTimeout(fc.pendingBarrier.timer);
      fc.pendingBarrier.timer = null;
    }
    if (fc.pauseEndTimer) {
      clearTimeout(fc.pauseEndTimer);
      fc.pauseEndTimer = null;
    }
  }

  function renderFrameBanner(fc) {
    if (!fc || !fc.active) return;
    if (!fc.bannerEl || !fc.bannerEl.isConnected) {
      var banner = document.createElement('div');
      banner.id = '__devtool-frame-banner';
      banner.setAttribute('data-frame-banner', '1');
      banner.style.cssText = [
        'position: fixed',
        'top: 8px',
        'right: 8px',
        'z-index: ' + SE_Z.critical,
        'display: flex',
        'align-items: center',
        'gap: 8px',
        'padding: 6px 10px',
        'background: ' + TOKENS.colors.surface,
        'color: ' + TOKENS.colors.text,
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius: ' + TOKENS.radius.md,
        'box-shadow: ' + TOKENS.shadow.lg,
        'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        'font-size: 12px',
        'font-weight: 600'
      ].join(';');
      var label = document.createElement('span');
      label.setAttribute('data-frame-banner-text', '1');
      banner.appendChild(label);

      var doneBtn = document.createElement('button');
      doneBtn.type = 'button';
      doneBtn.setAttribute('data-frame-done', '1');
      doneBtn.textContent = 'Done';
      doneBtn.style.cssText = [
        'padding: 2px 8px',
        'font-size: 11px',
        'font-weight: 600',
        'background: ' + TOKENS.colors.primary,
        'color: ' + TOKENS.colors.textInverse,
        'border: none',
        'border-radius: ' + TOKENS.radius.sm,
        'cursor: pointer'
      ].join(';');
      doneBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        if (state.frameClient && state.frameClient.port) {
          try { state.frameClient.port.postMessage({ t: 'done', epoch: state.frameClient.epoch }); } catch (err) { /* ignore */ }
        }
        endFrameClientSession();
      });
      banner.appendChild(doneBtn);

      var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
      if (mount) mount.appendChild(banner);
      fc.bannerEl = banner;
    }
    var txtEl = fc.bannerEl.querySelector('[data-frame-banner-text]');
    if (txtEl) {
      if (fc.paused) {
        txtEl.textContent = FRAME_PAUSED_MSG;
        fc.bannerEl.setAttribute('data-frame-paused', '1');
      } else {
        txtEl.textContent = 'Editing at ' + fc.width + 'px';
        fc.bannerEl.removeAttribute('data-frame-paused');
      }
    }
  }

  function removeFrameBanner(fc) {
    if (fc && fc.bannerEl && fc.bannerEl.parentNode) {
      fc.bannerEl.parentNode.removeChild(fc.bannerEl);
    }
    if (fc) fc.bannerEl = null;
  }

  // Preview selector targets with the same cascade as a real rule edit.
  // The main document retains its own CSSRule identity and history.
  function previewFrameRule(fc, change) {
    var scope = change.scope === 'inline' ? '' : change.scope;
    var value = change.value || change.current, prop = change.property;
    var rule, saved;
    var selector = change.selector || fc.selector, pinned = change.pinned || fc.pinned;
    try {
      if (!ruleTarget.queryPageElements(selector).length) throw new Error('No elements match ' + selector);
      if (pinned) {
        stylesheets.walkReadableRules(function(ctx) {
          if (ctx.order === pinned.order && ctx.writtenSelector === pinned.selector &&
              ctx.conditionText === pinned.conditions && stylesheets.ruleInScope(ctx, scope)) rule = ctx.rule;
        });
        if (!rule) throw new Error('The selected rule does not match in this frame.');
      } else rule = ruleTarget.selectorMatch(selector, scope).rule;
      saved = ruleEdits.captureRuleProps(rule, ruleEdits.touchedPropertiesForRuleEdit(prop, value));
      var decl = stylesheets.readRuleDeclForProp(rule, prop);
      rule.style.setProperty(prop, value, change.priority || (decl && decl.priority) || '');
      if (!rule.style.getPropertyValue(prop)) throw new Error('The browser refused this declaration.');
      fc.previewApplied.push({ rule: rule, saved: saved, property: prop });
      if (editScope.scopeState(scope)) editScope.applyForcedState();
      return true;
    } catch (err) {
      if (saved) ruleEdits.restoreRuleProps(rule, saved, prop);
      if (rule) ruleTarget.discardEmptyTargetRule(rule);
      kit.showNotice('warning', 'Cannot preview rule', err.message);
      return false;
    }
  }

  // Intermediate scrub and slider positions are local drafts. Restore the
  // exact previous preview before capturing the original for the single op.
  function restoreFrameGesture() {
    var fc = state.frameClient;
    if (!fc || !fc.restoreDraft) return;
    fc.restoreDraft();
    fc.restoreDraft = null;
  }

  function previewFrameGesture(property, values) {
    restoreFrameGesture();
    var fc = state.frameClient;
    if (!fc || fc.paused || fc.fingerprintMismatch || fc.pendingBarrier) return;
    var scope = editScope.editScopeLabel();
    if (fc.selector) {
      if (!previewFrameRule(fc, { property: property, value: values[0], scope: scope })) return;
      var preview = fc.previewApplied.pop();
      fc.restoreDraft = function() {
        ruleEdits.restoreRuleProps(preview.rule, preview.saved, property);
        ruleTarget.discardEmptyTargetRule(preview.rule);
      };
      return;
    }
    var restores = fc.elements.map(function(el, i) {
      var value = values.length === 1 ? values[0] : values[i];
      if (scope !== 'inline') {
        var previous = editScope.setScopedValue(el, scope, property, value);
        return function() { editScope.setScopedValue(el, scope, property, previous); };
      }
      var saved = ruleEdits.captureRuleProps(el, ruleEdits.touchedPropertiesForRuleEdit(property, value));
      el.style.setProperty(property, value);
      return function() { ruleEdits.restoreRuleProps(el, saved, property); };
    });
    fc.restoreDraft = function() { restores.forEach(function(restore) { restore(); }); };
  }

  function clearFramePreviews(fc) {
    restoreFrameGesture();
    if (!fc || !fc.previewApplied) return;
    state.applyingFramePreview = true;
    try {
      for (var i = fc.previewApplied.length - 1; i >= 0; i--) {
        var p = fc.previewApplied[i];
        if (p.rule) {
          ruleEdits.restoreRuleProps(p.rule, p.saved, p.property);
          ruleTarget.discardEmptyTargetRule(p.rule);
          continue;
        }
        if (!p.element) continue;
        if (p.scope && p.scope !== 'inline') {
          editScope.setScopedValue(p.element, p.scope, p.property, '');
        } else if (p.prevInline) {
          p.element.style.setProperty(p.property, p.prevInline);
        } else {
          changeLedger.clearInlineProperty(p.element, p.property);
        }
      }
      fc.previewApplied = [];
      if (editScope.scopeState(state.scope)) editScope.applyForcedState();
    } finally {
      state.applyingFramePreview = false;
    }
  }

  function writeFramePreview(fc, el, property, scope, value) {
    if (!fc || !el || !property) return;
    state.applyingFramePreview = true;
    try {
      var found = null;
      for (var i = 0; i < fc.previewApplied.length; i++) {
        var p = fc.previewApplied[i];
        if (p.element === el && p.property === property && p.scope === scope) {
          found = p;
          break;
        }
      }
      if (!found) {
        var prevInline = (scope === 'inline' && el.style) ? el.style.getPropertyValue(property) : '';
        fc.previewApplied.push({ element: el, property: property, scope: scope, prevInline: prevInline });
      }
      if (scope && scope !== 'inline') {
        editScope.setScopedValue(el, scope, property, value);
      } else if (value) {
        el.style.setProperty(property, value);
      } else {
        changeLedger.clearInlineProperty(el, property);
      }
    } finally {
      state.applyingFramePreview = false;
    }
  }

  function applyFrameSyncedPreviews(fc, changes) {
    clearFramePreviews(fc);
    fc.syncedChanges = frameProtocol.cloneChangesList(changes || []);
    for (var i = 0; i < fc.syncedChanges.length; i++) {
      var ch = fc.syncedChanges[i];
      if (ch.kind === 'revert') continue;
      if (ch.rulePreview) {
        previewFrameRule(fc, ch);
        continue;
      }
      var targetEl = fc.element;
      if (ch.elementRef) {
        var r = frameProtocol.resolveElementRef(ch.elementRef, document);
        if (r.status === 'matched') targetEl = r.element;
        else targetEl = null;
      }
      if (targetEl) {
        writeFramePreview(fc, targetEl, ch.property, ch.scope || 'inline', ch.current);
      }
    }
  }

  function pauseFrameSession(fc) {
    if (!fc || !fc.active || fc.paused) return;
    clearFrameClientTimers(fc);
    fc.paused = true;
    // Never roll back on its own: keep existing previews until resync or session end.
    renderFrameBanner(fc);
    kit.showNotice('warning', 'Connection lost', FRAME_PAUSED_MSG);
    fc.pauseEndTimer = setTimeout(function() {
      fc.pauseEndTimer = null;
      if (state.frameClient === fc && fc.active && fc.paused) {
        endFrameClientSession();
      }
    }, FRAME_SESSION_END_AFTER_PAUSE_MS);
  }

  function scheduleFrameResend(fc, item) {
    if (!fc || !fc.active || fc.paused) return;
    if (item.timer) {
      clearTimeout(item.timer);
      item.timer = null;
    }
    var expectedEpoch = fc.epoch;
    if (item.attempts < FRAME_RESEND_DELAYS.length) {
      var delay = FRAME_RESEND_DELAYS[item.attempts];
      item.timer = setTimeout(function() {
        item.timer = null;
        if (!state.frameClient || state.frameClient !== fc || !fc.active || fc.epoch !== expectedEpoch || fc.paused) return;
        item.attempts++;
        try { fc.port.postMessage(item.msg); } catch (e) { /* ignore */ }
        scheduleFrameResend(fc, item);
      }, delay);
    } else {
      // Final wait after the 4s (last) resend before pausing edits
      item.timer = setTimeout(function() {
        item.timer = null;
        if (!state.frameClient || state.frameClient !== fc || !fc.active || fc.epoch !== expectedEpoch || fc.paused) return;
        pauseFrameSession(fc);
      }, FRAME_PAUSE_AFTER_LAST_MS);
    }
  }

  function maybeFlushPendingBarrier(fc) {
    if (!fc || !fc.active || fc.paused || !fc.pendingBarrier || fc.pendingBarrier.sent) return;
    var pb = fc.pendingBarrier;
    for (var i = 0; i < fc.inFlight.length; i++) {
      if (fc.inFlight[i].elementKey === pb.elementKey) {
        return; // still waiting for earlier in-flight ops on this element
      }
    }
    pb.seq = fc.nextSeq++;
    pb.opId = 'bar-' + fc.epoch + '-' + pb.seq + '-' + (fc.opSeq++);
    pb.sent = true;
    pb.attempts = 0;
    pb.msg = {
      t: 'barrier',
      epoch: fc.epoch,
      opId: pb.opId,
      seq: pb.seq,
      action: pb.action,
      property: pb.property,
      element: pb.elementRef
    };
    try { fc.port.postMessage(pb.msg); } catch (e) { /* ignore */ }
    scheduleFrameResend(fc, pb);
  }

  function requestFrameResync() {
    var fc = state.frameClient;
    if (!fc || !fc.active || !fc.port) return false;
    try {
      fc.port.postMessage({ t: 'hello', epoch: fc.epoch });
      return true;
    } catch (e) {
      return false;
    }
  }

  function applySyncMessageToFrame(fc, msg) {
    clearFrameClientTimers(fc);
    fc.inFlight = [];
    fc.pendingBarrier = null;
    fc.paused = false;
    if (msg.width) fc.width = msg.width;
    if (msg.scope) fc.scope = msg.scope;
    if (msg.scopeLabel) fc.scopeLabel = msg.scopeLabel;
    fc.revisions = frameProtocol.clonePlainMap(msg.revisions || {});
    fc.elementFloors = frameProtocol.clonePlainMap(msg.elementFloors || {});
    if (typeof msg.nextSeq === 'number') {
      fc.nextSeq = msg.nextSeq;
    }
    if (msg.element) {
      fc.refs = msg.elements || [msg.element];
      fc.elements = [];
      fc.selector = msg.selector;
      fc.pinned = msg.pinned;
      fc.refs.forEach(function(ref) {
        var resolved = frameProtocol.resolveElementRef(ref, document);
        if (resolved.status === 'matched' && fc.elements.indexOf(resolved.element) < 0) fc.elements.push(resolved.element);
      });
      var missing = Math.max(msg.elementGone || 0, fc.refs.length - fc.elements.length);
      fc.fingerprintMismatch = !!missing;
      if (missing) {
        fc.element = fc.elementRef = null;
        clearFramePreviews(fc);
        var reason = missing + ' of ' + fc.refs.length + (fc.refs.length === 1 ? ' selected element' : ' selected elements') + ' could not be matched. ' + FRAME_FINGERPRINT_MISMATCH_MSG;
        kit.showNotice('warning', 'Element mismatch', reason);
        renderFrameBanner(fc);
        fc.bannerEl.querySelector('[data-frame-banner-text]').textContent = reason;
        return;
      }
      fc.element = fc.elements[0];
      fc.elementRef = fc.refs[0];
      if (fc.condition || editScope.scopeState(fc.scopeLabel) || fc.elements.length > 1 || fc.selector) {
        if (!state.isOpen) inspectPanel.open(fc.element);
        pageSelection.setSelection(fc.elements);
        editScope.setScope(editScope.scopeKey(fc.scopeLabel));
      }
    }
    applyFrameSyncedPreviews(fc, msg.changes || []);
    if (state.isOpen) inspectPanel.updateAttachButton();
    renderFrameBanner(fc);
  }

  function onFramePortMessage(ev) {
    var msg = ev && ev.data;
    var fc = state.frameClient;
    if (!msg || !fc || !fc.active) return;

    // New epoch initiated by main window (e.g. after pushState/replaceState/popstate)
    if (msg.t === 'epoch' && msg.epoch && msg.epoch !== fc.epoch) {
      clearFrameClientTimers(fc);
      fc.epoch = msg.epoch;
      fc.nextSeq = 1;
      fc.inFlight = [];
      fc.pendingBarrier = null;
      fc.paused = false;
      if (msg.width) fc.width = msg.width;
      if (msg.scope) fc.scope = msg.scope;
      if (msg.scopeLabel) fc.scopeLabel = msg.scopeLabel;
      renderFrameBanner(fc);
      try { fc.port.postMessage({ t: 'hello', epoch: fc.epoch }); } catch (e) { /* ignore */ }
      return;
    }

    // Ignore any message from an earlier/other epoch.
    if (msg.epoch !== fc.epoch) return;

    if (msg.t === 'sync') {
      applySyncMessageToFrame(fc, msg);
      return;
    }

    // If the frame was paused and the channel answers again, resync from main editor.
    if (fc.paused) {
      requestFrameResync();
      return;
    }

    if (msg.t === 'width') {
      if (fc.pinned && !msg.selector) {
        fc.selector = fc.pinned = null;
        kit.showNotice('info', 'Target changed', 'The pinned rule belongs to another width. Editing selected elements.');
      }
      fc.width = msg.width;
      fc.scope = msg.scope;
      fc.scopeLabel = msg.scopeLabel;
      editScope.setScope(msg.scope);
      renderFrameBanner(fc);
      sourceRows.refreshWidths();
      return;
    }
    if (msg.t === 'ack') {
      var idx = -1;
      for (var i = 0; i < fc.inFlight.length; i++) {
        if (fc.inFlight[i].opId === msg.opId) { idx = i; break; }
      }
      if (idx !== -1) {
        var item = fc.inFlight[idx];
        if (item.timer) { clearTimeout(item.timer); item.timer = null; }
        fc.inFlight.splice(idx, 1);
        if (typeof msg.revision === 'number') {
          var prevR = fc.revisions[item.key] || 0;
          if (msg.revision > prevR) fc.revisions[item.key] = msg.revision;
        }
        if (item.msg.members) {
          if (msg.result !== 'applied') {
            kit.showNotice('warning', 'Edit refused', msg.reason || 'The selection changed.');
            requestFrameResync();
          } else item.msg.members.forEach(function(member) {
            var memberKey = frameProtocol.elementRefKey(member.ref) + '|' + item.msg.change.property + '|' + item.msg.change.scope;
            fc.revisions[memberKey] = Math.max(fc.revisions[memberKey] || 0, member.base + 1);
          });
        } else if (msg.result === 'stale' || msg.result === 'refused') {
          var elRes = item.msg && item.msg.element ? frameProtocol.resolveElementRef(item.msg.element, document) : { status: 'matched', element: fc.element };
          if (elRes.status === 'matched' && elRes.element) {
            writeFramePreview(fc, elRes.element, item.msg.change.property, item.msg.change.scope || 'inline', msg.current || '');
          }
          if (msg.result === 'refused' && msg.reason) {
            kit.showNotice('warning', 'Edit refused', msg.reason);
          }
        } else if (msg.result === 'applied') {
          var elOk = item.msg && item.msg.element ? frameProtocol.resolveElementRef(item.msg.element, document) : { status: 'matched', element: fc.element };
          if (elOk.status === 'matched' && elOk.element) {
            writeFramePreview(fc, elOk.element, item.msg.change.property, item.msg.change.scope || 'inline', msg.current);
          }
        }
        if (msg.result === 'applied' && state.isOpen) {
          // Read-only row state. Only the main document owns the queue.
          var accepted = item.msg.change;
          fc.syncedChanges = fc.syncedChanges.filter(function(ch) {
            return ch.property !== accepted.property || ch.scope !== accepted.scope;
          });
          fc.syncedChanges.push({ property: accepted.property, scope: accepted.scope, current: accepted.value });
          inspectPanel.updateAttachButton();
        }
        if (fc.lastAcks) fc.lastAcks.push(msg);
      }
      maybeFlushPendingBarrier(fc);
      return;
    }

    if (msg.t === 'barrier-ack') {
      var pb = fc.pendingBarrier;
      if (pb && pb.opId === msg.opId) {
        if (pb.timer) { clearTimeout(pb.timer); pb.timer = null; }
        fc.pendingBarrier = null;
      }
      if (fc.lastBarrierAcks) fc.lastBarrierAcks.push(msg);
      if (msg.result === 'refused' && msg.reason) {
        kit.showNotice('warning', 'Undo refused', msg.reason);
      }
      if (msg.sync) {
        fc.revisions = frameProtocol.clonePlainMap(msg.sync.revisions || {});
        fc.elementFloors = frameProtocol.clonePlainMap(msg.sync.elementFloors || {});
        if (typeof msg.sync.nextSeq === 'number' && msg.sync.nextSeq > fc.nextSeq) {
          fc.nextSeq = msg.sync.nextSeq;
        }
        applyFrameSyncedPreviews(fc, msg.sync.changes || []);
        if (state.isOpen) inspectPanel.updateAttachButton();
      }
    }
  }

  function acceptFramePort(port, initData) {
    initData = initData || {};
    if (state.frameClient && state.frameClient.active) {
      endFrameClientSession();
    }
    if (!port) return null;

    // If condition and candidates were provided, verify matchMedia in this frame.
    if (initData.condition && initData.verifyInFrame) {
      var vr = frameProtocol.verifyConditionInWindow(initData.condition, window, initData.candidates || frameProtocol.widthCandidatesForCondition(initData.condition));
      if (!vr.ok) {
        try { port.postMessage({ t: 'verify-failed', epoch: initData.epoch, reason: vr.reason }); } catch (e) { /* ignore */ }
        kit.showNotice('warning', 'Cannot preview width', vr.reason);
        return null;
      }
    }

    frameOwner.installFrameNavHooks();
    var fc = {
      active: true,
      epoch: initData.epoch || frameProtocol.nextFrameEpoch(),
      width: frameProtocol.clampFrameWidth(initData.width || window.innerWidth || 766),
      scope: initData.scope || 'max',
      scopeLabel: initData.scopeLabel || '@media (max-width: ' + (frameProtocol.clampFrameWidth(initData.width || 766) + 1) + 'px)',
      condition: initData.condition || '',
      port: port,
      element: null,
      elementRef: initData.element || null,
      fingerprintMismatch: false,
      nextSeq: 1,
      opSeq: 1,
      revisions: {},
      elementFloors: {},
      inFlight: [],
      pendingBarrier: null,
      paused: false,
      pauseEndTimer: null,
      bannerEl: null,
      syncedChanges: [],
      previewApplied: [],
      lastAcks: [],
      lastBarrierAcks: []
    };
    state.frameClient = fc;
    port.onmessage = onFramePortMessage;
    if (typeof port.start === 'function') {
      try { port.start(); } catch (e2) { /* ignore */ }
    }
    renderFrameBanner(fc);
    try { port.postMessage({ t: 'hello', epoch: fc.epoch }); } catch (e3) { /* ignore */ }
    return fc;
  }

  function endFrameClientSession() {
    var fc = state.frameClient;
    if (!fc) return;
    fc.active = false;
    clearFrameClientTimers(fc);
    clearFramePreviews(fc);
    removeFrameBanner(fc);
    if (fc.port) {
      try { fc.port.onmessage = null; } catch (e) { /* ignore */ }
      if (typeof fc.port.close === 'function') {
        try { fc.port.close(); } catch (e2) { /* ignore */ }
      }
    }
    state.frameClient = null;
  }

  function selectFrameElement(el) {
    var fc = state.frameClient;
    if (!fc || !fc.active || !el || el.nodeType !== 1) return false;
    fc.elements = [el];
    fc.refs = [frameProtocol.serializeElementRef(el)];
    fc.element = el;
    fc.elementRef = fc.refs[0];
    fc.fingerprintMismatch = false;
    return true;
  }

  function commitFrameEdit(property, value, opts) {
    opts = opts || {};
    var fc = state.frameClient;
    if (!fc || !fc.active) return null;
    if (fc.paused) return null;
    if (fc.fingerprintMismatch) return null;
    if (fc.pendingBarrier) return null;

    var el = opts.element || fc.element || state.selectedElement;
    if (!el || el.nodeType !== 1) return null;
    if (el !== fc.element) {
      fc.element = el;
      fc.elementRef = frameProtocol.serializeElementRef(el);
    }

    var scope = opts.scope || fc.scopeLabel || 'inline';
    var grouped = fc.elements && (fc.elements.length > 1 || fc.selector);
    if (grouped && state.isOpen && (state.selection.length !== fc.elements.length ||
        state.selection.some(function(node, i) { return node !== fc.elements[i]; }))) {
      kit.showNotice('warning', 'Selection changed', 'Reopen Show at this width for the new selection.');
      return null;
    }
    var elRef = grouped ? fc.refs[0] : frameProtocol.serializeElementRef(el);
    var elKey = frameProtocol.elementRefKey(elRef);
    var key = elKey + '|' + property + '|' + scope;

    // base = last heard revision + count of earlier in-flight ops on the same key
    var heardRev = fc.revisions[key] || 0;
    var floor = fc.elementFloors[elKey] || 0;
    if (floor > heardRev) heardRev = floor;
    var earlierOnKey = 0;
    for (var i = 0; i < fc.inFlight.length; i++) {
      if (fc.inFlight[i].key === key) earlierOnKey++;
    }
    var base = heardRev + earlierOnKey;
    var seq = fc.nextSeq++;
    var opId = 'op-' + fc.epoch + '-' + seq + '-' + (fc.opSeq++);

    var orig = opts.original;
    if (orig === undefined) {
      try { orig = stylesheets.rowStyle(el, scope).getPropertyValue(property).trim(); } catch (e) { orig = ''; }
    }

    var msg = {
      t: 'op',
      epoch: fc.epoch,
      opId: opId,
      seq: seq,
      key: key,
      base: base,
      element: elRef,
      change: {
        property: property,
        scope: scope,
        value: value,
        original: orig
      }
    };

    msg.width = fc.condition ? window.innerWidth : fc.width;
    if (grouped) {
      var missing = fc.elements.filter(function(node, i) {
        return !node.isConnected || frameProtocol.resolveElementRef(fc.refs[i], document).element !== node;
      }).length;
      var values = opts.values || fc.elements.map(function() { return value; });
      if (missing || values.length !== fc.elements.length || values.some(function(v) {
        return !String(v || '').trim() || (window.CSS && window.CSS.supports && !window.CSS.supports(property, v));
      })) {
        fc.nextSeq--;
        kit.showNotice('warning', 'Cannot preview', missing ? missing + (missing === 1 ? ' selected element no longer matches.' : ' selected elements no longer match.') : 'Invalid CSS value.');
        return null;
      }
      msg.members = fc.elements.map(function(node, i) {
        var id = frameProtocol.elementRefKey(fc.refs[i]);
        var memberKey = id + '|' + property + '|' + scope;
        return { ref: fc.refs[i], value: values[i],
          original: i === 0 ? orig : stylesheets.rowStyle(node, scope).getPropertyValue(property).trim(),
          base: Math.max(fc.revisions[memberKey] || 0, fc.elementFloors[id] || 0) + earlierOnKey };
      });
      if (fc.selector) {
        if (!previewFrameRule(fc, msg.change)) {
          fc.nextSeq--;
          return null;
        }
      } else fc.elements.forEach(function(node, i) { writeFramePreview(fc, node, property, scope, msg.members[i].value); });
    } else writeFramePreview(fc, el, property, scope, value);

    var item = {
      opId: opId,
      seq: seq,
      key: key,
      base: base,
      elementKey: elKey,
      msg: msg,
      attempts: 0,
      timer: null
    };
    fc.inFlight.push(item);
    try { fc.port.postMessage(msg); } catch (e2) { /* ignore */ }
    scheduleFrameResend(fc, item);
    return { opId: opId, seq: seq, base: base, key: key };
  }

  function sendFrameBarrier(action, opts) {
    opts = opts || {};
    var fc = state.frameClient;
    if (!fc || !fc.active || fc.paused || fc.fingerprintMismatch || fc.pendingBarrier) return false;
    var elRef = opts.element ? frameProtocol.serializeElementRef(opts.element) : fc.elementRef;
    if (!elRef) return false;
    fc.pendingBarrier = {
      action: action,
      property: opts.property,
      elementRef: elRef,
      elementKey: frameProtocol.elementRefKey(elRef),
      opId: null,
      seq: null,
      sent: false,
      attempts: 0,
      timer: null,
      msg: null
    };
    maybeFlushPendingBarrier(fc);
    return true;
  }

  // Receive the private MessageChannel port from the main window, strictly
  // restricted to the proxy's own origin.
  function installFrameWindowMessageListener() {
    if (frameWindowMsgListenerInstalled) return;
    frameWindowMsgListenerInstalled = true;
    window.addEventListener('message', function(e) {
      if (!e || e.origin !== window.location.origin) return;
      if (!e.data || e.data.__devtool_inspect_channel !== true) return;
      if (!e.ports || !e.ports[0]) return;
      acceptFramePort(e.ports[0], e.data);
    });
  }
  installFrameWindowMessageListener();

  return {
    clearFrameClientTimers: clearFrameClientTimers,
    restoreFrameGesture: restoreFrameGesture,
    previewFrameGesture: previewFrameGesture,
    requestFrameResync: requestFrameResync,
    acceptFramePort: acceptFramePort,
    endFrameClientSession: endFrameClientSession,
    selectFrameElement: selectFrameElement,
    commitFrameEdit: commitFrameEdit,
    sendFrameBarrier: sendFrameBarrier
  };
});
