// The receipt of a sent message while the panel is closed, and where it may sit.
window.__devtool_part('indicator/receipt-pill', [
  'indicator/shared', 'indicator/button-placement', 'indicator/tabs', 'indicator/panel'
], function(
  shared, buttonPlacement, tabs, panel
) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var STYLES = I.STYLES;
  var state = I.state;
  var targetWindow = I.targetWindow;
  var panelLayout = I.panelLayout;
  var thread = I.thread;

  // ---------------------------------------------------------------------
  // Activity capsule: while the panel is closed, the newest sent message's
  // receipt grows out of the bug as one glass capsule ("Agent received it ·
  // read from the proxy log", "Agent working · measuring #total",
  // "Verified · diff 450 → 0"), drawn by the kit's compact stepper. The
  // bug is the capsule's cap, so the corner holds one object. Clicking it
  // opens the panel on that message. Fed by indicator-thread.js
  // (I.onReceipt) — only observed steps ever appear.
  // ---------------------------------------------------------------------

  function createReceiptPill() {
    var pill = document.createElement('div');
    pill.id = '__devtool-receipt-pill';
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    pill.setAttribute('title', 'Open the conversation');
    pill.style.cssText = STYLES.receiptPill;
    var text = document.createElement('span');
    text.className = '__devtool-receipt-pill-text';
    pill.appendChild(text);
    pill.addEventListener('click', function(e) {
      e.stopPropagation();
      hideReceiptPill();
      if (state.activeTab !== 'compose') tabs.switchTab('compose');
      panel.togglePanel(true);
    });
    pill.addEventListener('mouseenter', function() { clearTimeout(shared.receiptPillTimer); });
    pill.addEventListener('mouseleave', function() { armReceiptPillHide(4000); });
    state.receiptPill = pill;
    state.container.appendChild(pill);
  }

  function armReceiptPillHide(ms) {
    clearTimeout(shared.receiptPillTimer);
    shared.receiptPillTimer = setTimeout(hideReceiptPill, ms);
  }

  var receiptShown = null; // the step the capsule shows

  // Every spot covers the page: fold, and keep the step on the bug.
  function foldReceiptPill() {
    var pill = state.receiptPill, bug = state.bug, info = receiptShown;
    pill.setAttribute('data-spot', 'folded');
    hideReceiptPill();
    bug.setAttribute('title', (pill.textContent || info.step.text) + ' · click to open');
    bug.setAttribute('data-activity', info.step.state);
    shared.receiptPillTimer = setTimeout(function() {
      bug.removeAttribute('data-activity');
      bug.removeAttribute('title');
    }, info.stage === 'verified' ? 9000 : 15000);
  }

  // The bug moved, or the window or page under it changed, while the capsule
  // was showing: it goes with the bug and keeps off what is there now.
  function refreshReceiptPill() {
    var pill = state.receiptPill;
    if (!pill || !state.bug || !receiptShown || pill.style.opacity !== '1') return;
    if (!placeReceiptPill()) foldReceiptPill();
  }

  function showReceiptPill(info) {
    var pill = state.receiptPill;
    if (!pill || !state.bug || !info || !info.step) return;
    if (state.isExpanded) return; // the thread in the open panel shows it
    var kit = window.__devtoolKit;
    var slot = pill.querySelector('.__devtool-receipt-pill-text');
    if (kit && info.entry && thread.syncStepper) {
      if (!shared.receiptStepper || shared.receiptStepper.id !== info.id) {
        if (shared.receiptStepper) shared.receiptStepper.ctl.destroy();
        shared.receiptStepper = { id: info.id, ctl: kit.stepper({ flow: 'check', compact: true }) };
        slot.textContent = '';
        slot.appendChild(shared.receiptStepper.ctl.el);
      }
      thread.syncStepper(shared.receiptStepper.ctl, info.entry);
    } else {
      slot.textContent = info.step.text;
    }
    pill.setAttribute('data-state', info.step.state);
    pill.setAttribute('data-stage', info.stage);
    pill.style.transform = 'none';
    receiptShown = info;
    if (!placeReceiptPill()) {
      foldReceiptPill();
      return;
    }
    if (state.bug.hasAttribute('data-activity')) {
      state.bug.removeAttribute('data-activity');
      state.bug.removeAttribute('title');
    }
    pill.style.opacity = '1';
    pill.style.pointerEvents = 'auto';
    pill.style.transform = 'none';
    var live = info.step.state === 'live' || info.stage === 'read' || info.stage === 'logged';
    armReceiptPillHide(info.stage === 'verified' ? 9000 : (live ? 15000 : 7000));
  }

  // The capsule starts under the bug's centre and runs away from the nearer
  // viewport edge, at the bug's height. That spot can cover the page's own
  // controls (a top nav when the bug sits at the top), and a capsule over a
  // menu toggle takes the click meant for it. So the capsule tries, in order:
  // away from the nearer edge, toward it, then stacked above or below the bug,
  // and takes the first spot that covers no text, control or media in the
  // page. When none is clear it stays folded and the bug's title carries the
  // step instead, so the status is still one hover away and the page keeps
  // its clicks.
  function receiptPillSpots(v, pos) {
    var onLeft = pos.x + buttonPlacement.BUG_PX / 2 <= v.w / 2;
    var side = function(left) {
      return left ? { kind: 'side', left: (pos.x + buttonPlacement.BUG_PX / 2) + 'px', right: 'auto', bottom: pos.y,
        padding: '0 14px 0 ' + (buttonPlacement.BUG_PX / 2 + 10) + 'px', origin: 'left center' }
        : { kind: 'side', left: 'auto', right: (v.w - pos.x - buttonPlacement.BUG_PX / 2) + 'px', bottom: pos.y,
          padding: '0 ' + (buttonPlacement.BUG_PX / 2 + 10) + 'px 0 14px', origin: 'right center' };
    };
    var stack = function(bottom) {
      return onLeft ? { kind: 'stack', left: pos.x + 'px', right: 'auto', bottom: bottom, padding: '0 14px', origin: 'left center' }
        : { kind: 'stack', left: 'auto', right: (v.w - pos.x - buttonPlacement.BUG_PX) + 'px', bottom: bottom, padding: '0 14px', origin: 'right center' };
    };
    var spots = [side(onLeft), side(!onLeft)];
    var h = 40;
    if (pos.y + buttonPlacement.BUG_PX + 8 + h <= v.h - 4) spots.push(stack(pos.y + buttonPlacement.BUG_PX + 8));
    if (pos.y - 8 - h >= 4) spots.push(stack(pos.y - 8 - h));
    return spots;
  }

  function applyReceiptSpot(pill, spot) {
    pill.style.left = spot.left;
    pill.style.right = spot.right;
    pill.style.bottom = spot.bottom + 'px';
    pill.style.padding = spot.padding;
    pill.style.transformOrigin = spot.origin;
  }

  // The capsule's rect for spot, in viewport coordinates. Layout-free
  // environments report no width, so the text length stands in.
  function receiptSpotRect(pill, spot, v) {
    var w = pill.offsetWidth || 0;
    if (!w) {
      var pad = spot.kind === 'side' ? 14 + buttonPlacement.BUG_PX / 2 + 10 : 28;
      w = Math.min(460, (pill.textContent || '').length * 7 + pad);
    }
    var h = pill.offsetHeight || 40;
    var left = spot.left !== 'auto' ? parseFloat(spot.left) : v.w - parseFloat(spot.right) - w;
    var top = v.h - spot.bottom - h;
    return { left: left, top: top, right: left + w, bottom: top + h };
  }

  // shellToPage returns a function turning a rect in the shell's CSS pixels into
  // the page window's own. The content frame can sit beside something and be
  // scaled (a host's side panel), so its box on screen gives offset and scale.
  // Without a measurable frame the page fills the viewport, bottoms aligned.
  function shellToPage(pageWin, v) {
    var box = null;
    try { box = pageWin !== window && pageWin.frameElement ? pageWin.frameElement.getBoundingClientRect() : null; } catch (e) { box = null; }
    if (box && box.width > 0 && box.height > 0 && pageWin.innerWidth > 0 && pageWin.innerHeight > 0) {
      var z = v.zoom || 1;
      var kx = pageWin.innerWidth / box.width;
      var ky = pageWin.innerHeight / box.height;
      return function(r) {
        return {
          left: (r.left * z - box.left) * kx, right: (r.right * z - box.left) * kx,
          top: (r.top * z - box.top) * ky, bottom: (r.bottom * z - box.top) * ky
        };
      };
    }
    var dy = (pageWin.innerHeight || v.h) - v.h;
    return function(r) { return { left: r.left, right: r.right, top: r.top + dy, bottom: r.bottom + dy }; };
  }

  // True when page content is under rect r, sampled along its rows.
  function rectCoversContent(doc, r) {
    var inset = 6, seen = [];
    var ys = [r.top + inset, (r.top + r.bottom) / 2, r.bottom - inset];
    for (var x = r.left + inset; x <= r.right - inset + 0.5; x += 16) {
      for (var j = 0; j < ys.length; j++) {
        var el = null;
        try { el = doc.elementFromPoint(Math.min(x, r.right - inset), ys[j]); } catch (e) { el = null; }
        if (!el || el === doc.documentElement || el === doc.body || seen.indexOf(el) >= 0) continue;
        seen.push(el);
        if (el.id && String(el.id).indexOf('__devtool') === 0) continue;
        if (el.closest && el.closest('[id^="__devtool"]')) continue;
        if (el.closest && el.closest(buttonPlacement.CONTENT_SELECTOR)) return true;
        if (buttonPlacement.textUnder(doc, el, r)) return true;
      }
    }
    return false;
  }

  // True when rect r meets agnt's own "Compare with sketch" bar, which sits in
  // the bug's row at the bottom of the window. The page scan above skips
  // everything of agnt's, so the bar is asked for by name.
  function rectMeetsCompareBar(r) {
    var bar = sketchCompareBar();
    if (!bar || typeof bar.getBoundingClientRect !== 'function') return false;
    var b = bar.getBoundingClientRect();
    return b.width > 0 && b.height > 0 && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top;
  }

  // True when rect r, in the shell's CSS pixels, meets agnt's failure injection
  // bar. That bar shares the shell with the bug and the capsule.
  function rectMeetsChaosBar(r, v) {
    var root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
    var bar = root && root.querySelector ? root.querySelector('#__devtool-chaos-hud') : null;
    if (!bar) return false;
    var b = bar.getBoundingClientRect(), z = v.zoom || 1;
    return b.width > 0 && b.height > 0 && r.left * z < b.right && r.right * z > b.left && r.top * z < b.bottom && r.bottom * z > b.top;
  }

  function sketchCompareBar() {
    // The sketch tool runs in the page's own frame, so its bar is there.
    var w = targetWindow();
    try {
      var root = w.__devtoolGetMountRoot ? w.__devtoolGetMountRoot() : w.document;
      return root && root.querySelector ? root.querySelector('#__devtool-sketch-compare') : null;
    } catch (e) { return null; } // the frame is navigating
  }

  // placeReceiptPill places the capsule on the first clear spot and returns
  // true, or returns false when every spot covers page content or one of agnt's
  // own bars.
  function placeReceiptPill() {
    var pill = state.receiptPill;
    if (!pill) return false;
    var v = panelLayout.viewport();
    var spots = receiptPillSpots(v, state.position);
    var pageWin = targetWindow();
    var doc = pageWin && pageWin.document;
    if (!doc || typeof doc.elementFromPoint !== 'function') { applyReceiptSpot(pill, spots[0]); return true; }
    var toPage = shellToPage(pageWin, v);
    var prevPE = state.container.style.pointerEvents;
    state.container.style.pointerEvents = 'none';
    try {
      for (var i = 0; i < spots.length; i++) {
        applyReceiptSpot(pill, spots[i]);
        var r = receiptSpotRect(pill, spots[i], v);
        if (r.left < 0 || r.right > v.w || r.top < 0) continue; // runs off screen
        var inPage = toPage(r);
        if (!rectMeetsChaosBar(r, v) && !rectMeetsCompareBar(inPage) && !rectCoversContent(doc, inPage)) {
          pill.setAttribute('data-spot', spots[i].kind + (i === 0 ? '' : '-' + i));
          return true;
        }
      }
    } finally {
      state.container.style.pointerEvents = prevPE;
    }
    applyReceiptSpot(pill, spots[0]);
    return false;
  }

  function hideReceiptPill() {
    clearTimeout(shared.receiptPillTimer);
    shared.receiptPillTimer = 0;
    if (!state.receiptPill) return;
    state.receiptPill.style.opacity = '0';
    state.receiptPill.style.pointerEvents = 'none';
    state.receiptPill.style.transform = 'scaleX(0.6)';
  }

  // footprint(): the viewport rect agnt's corner object (bug plus activity
  // capsule) occupies, for other surfaces to pass to kit.layout.placeNear as
  // `avoid` so nothing lands on top of it.
  function footprint() {
    var rects = [];
    [state.bug, state.receiptPill].forEach(function(el) {
      if (!el || !el.isConnected) return;
      if (el === state.receiptPill && el.style.opacity === '0') return;
      var r = el.getBoundingClientRect();
      if (r.width && r.height) rects.push(r);
    });
    if (!rects.length) return null;
    var out = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    rects.forEach(function(r) {
      out.left = Math.min(out.left, r.left); out.top = Math.min(out.top, r.top);
      out.right = Math.max(out.right, r.right); out.bottom = Math.max(out.bottom, r.bottom);
    });
    out.width = out.right - out.left;
    out.height = out.bottom - out.top;
    return out;
  }

  I.onReceipt = showReceiptPill;

  return {
    createReceiptPill: createReceiptPill,
    refreshReceiptPill: refreshReceiptPill,
    shellToPage: shellToPage,
    rectMeetsCompareBar: rectMeetsCompareBar,
    rectMeetsChaosBar: rectMeetsChaosBar,
    hideReceiptPill: hideReceiptPill,
    footprint: footprint
  };
});
