// The chaos HUD and its popover.
window.__devtool_part('agent-loop/hud', [
  'agent-loop/shared', 'agent-loop/settings', 'agent-loop/loop-state', 'agent-loop/widgets',
  'agent-loop/verify', 'agent-loop/chaos', 'agent-loop/hud-place', 'agent-loop'
], function(
  shared, settings, loopState, widgets, verify, chaos, hudPlace, root
) {
  'use strict';

  var T = window.__devtoolTokens;
  var kit = window.__devtoolKit;
  var Z = T.z.toast;

  function renderEndPill() {
    if (!loopState.state.endUndo) return;
    widgets.mount();
    if (!shared.endPill || !shared.endPill.isConnected) {
      shared.endPill = widgets.el('div', '__dtal-row');
      shared.endPill.id = '__devtool-chaos-ended';
      shared.endPill.style.cssText = 'position:fixed;z-index:' + Z + ';';
      shared.mountRoot.appendChild(shared.endPill);
    }
    var u = loopState.state.endUndo;
    shared.endPill.textContent = '';
    if (u.error) {
      var note = widgets.el('span', null, u.error);
      note.setAttribute('role', 'alert');
      shared.endPill.appendChild(note);
    } else {
      shared.endPill.appendChild(widgets.el('span', null, u.busy ? 'Restoring the rules…' : 'Chaos ended · rules removed'));
    }
    var undo = kit.button({ label: u.error ? 'Retry' : 'Undo', variant: 'ghost', size: 'sm', onClick: chaos.undoEnd });
    if (u.busy) undo.disabled = true;
    shared.endPill.appendChild(undo);
    hudPlace.placeFixed(shared.endPill, hudPlace.currentSlot());
  }

  function updateHud() {
    var s = chaos.hudState();
    updateLine(s);
    if (!s) {
      if (shared.hud) { shared.hud.remove(); shared.hud = null; hudPlace.announceHud(); }
      closePop();
      return;
    }
    widgets.mount();
    if (!shared.hud || !shared.hud.isConnected) {
      shared.hud = widgets.el('div');
      shared.hud.id = '__devtool-chaos-hud';
      shared.hud.setAttribute('role', 'group');
      shared.hud.setAttribute('aria-label', 'Chaos testing');
      shared.mountRoot.appendChild(shared.hud);
      hudPlace.wireDrag(shared.hud);
    }
    var prevHits = Number(shared.hud.getAttribute('data-hits') || 0);
    // The HUD re-renders on every pushed count; keep keyboard focus on the
    // control that had it.
    var active = shared.mountRoot.activeElement || document.activeElement;
    var focusRole = active && shared.hud.contains(active) && active.closest('[data-role]') ? active.closest('[data-role]').getAttribute('data-role') : '';
    shared.hud.setAttribute('data-state', s.mode);
    shared.hud.setAttribute('data-hits', String(s.hits));
    shared.hud.textContent = '';

    var ic = widgets.el('span', '__dtal-hud-icon');
    ic.appendChild(kit.icon('bolt', 16));
    shared.hud.appendChild(ic);
    shared.hud.appendChild(widgets.el('span', '__dtal-hud-state', s.firing ? 'Injecting' : s.spent ? 'Spent · max hits reached' : s.paused ? 'Paused · rules kept' : 'Ready · not injecting'));

    var rule = widgets.el('button', '__dtal-hud-rule');
    rule.type = 'button';
    rule.setAttribute('data-role', 'rules');
    rule.setAttribute('aria-expanded', loopState.state.popOpen ? 'true' : 'false');
    rule.setAttribute('aria-haspopup', 'dialog');
    rule.title = 'Rules, presets and hit log';
    rule.appendChild(widgets.el('span', null, s.label));
    rule.appendChild(kit.icon('chevronDown', 12));
    rule.addEventListener('click', function() { togglePop(); });
    shared.hud.appendChild(rule);

    if (s.firing || s.spent || s.paused) {
      var count = widgets.el('span', '__dtal-hud-count', chaos.hitsText(s.hits));
      count.setAttribute('data-role', 'hits');
      count.setAttribute('aria-live', 'off');
      if (s.hits !== prevHits && prevHits && widgets.motionOn()) count.setAttribute('data-bump', '');
      shared.hud.appendChild(count);
    }
    if (s.swallowed) {
      var sw = kit.chip({ label: s.swallowed + ' without error feedback', tone: 'warning', icon: 'eye' });
      sw.setAttribute('data-role', 'swallowed');
      shared.hud.appendChild(sw);
    }
    if (loopState.state.ctlError) {
      var note = widgets.el('span', '__dtal-hud-note', loopState.state.ctlError);
      note.setAttribute('role', 'alert');
      note.setAttribute('data-role', 'error');
      shared.hud.appendChild(note);
    }

    // The primary control keeps its slot: Start injection / Pause / Resume.
    // Spent rules leave the engine on: the control still pauses it.
    var on = s.firing || s.spent;
    var action = on ? 'disable' : 'enable';
    var label = loopState.state.ctl ? loopState.state.ctl.label : loopState.state.ctlError ? 'Retry' : on ? 'Pause' : s.paused ? 'Resume' : 'Start injection';
    var btn = kit.button({ label: label, icon: on ? 'stop' : 'play', variant: on ? 'secondary' : 'primary', size: 'sm',
      title: on ? 'Stop injecting (rules are kept)' : 'Start injecting these rules',
      onClick: function() { chaos.control(action); } });
    btn.setAttribute('data-role', 'primary');
    if (!on) btn.classList.add('__dtal-chaos-btn');
    if (loopState.state.ctl) btn.disabled = true;
    shared.hud.appendChild(btn);
    var end = kit.button({ icon: 'x', iconOnly: true, label: 'End chaos and remove rules', variant: 'ghost', size: 'sm', onClick: chaos.endChaos });
    end.setAttribute('data-role', 'end');
    if (loopState.state.ctl) end.disabled = true;
    shared.hud.appendChild(end);

    if (focusRole) {
      var again = shared.hud.querySelector('[data-role="' + focusRole + '"]');
      if (again && !again.disabled) again.focus();
    }
    hudPlace.placeHud();
    if (loopState.state.popOpen && shared.pop) { shared.hud.appendChild(shared.pop); renderPop(); }
  }

  function updateLine(s) {
    if (s && s.firing) {
      if (!loopState.state.firingSince) loopState.state.firingSince = Date.now();
      widgets.mount();
      if (!shared.line || !shared.line.isConnected) {
        shared.line = widgets.el('div');
        shared.line.id = '__devtool-chaos-line';
        shared.line.setAttribute('aria-hidden', 'true');
        shared.mountRoot.appendChild(shared.line);
      }
    } else {
      loopState.state.firingSince = 0;
      if (shared.line) shared.line.remove();
      shared.line = null;
    }
  }

  // --- popover: rules, presets, hit log

  function togglePop(open) {
    var show = open === undefined ? !loopState.state.popOpen : open;
    if (show) openPop(); else closePop();
  }

  function openPop() {
    if (!shared.hud) return;
    loopState.state.popOpen = true;
    widgets.mount();
    if (!shared.pop || !shared.pop.isConnected) {
      shared.pop = widgets.el('div');
      shared.pop.id = '__devtool-chaos-pop';
      shared.pop.setAttribute('role', 'dialog');
      shared.pop.setAttribute('aria-label', 'Chaos rules');
      shared.pop.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') { e.stopPropagation(); closePop(); var b = shared.hud && shared.hud.querySelector('[data-role="rules"]'); if (b) b.focus(); }
      });
    }
    shared.hud.appendChild(shared.pop);
    var b = shared.hud.querySelector('[data-role="rules"]');
    if (b) b.setAttribute('aria-expanded', 'true');
    renderPop();
    verify.armTick();
  }

  function closePop() {
    loopState.state.popOpen = false;
    if (shared.pop) shared.pop.remove();
    shared.pop = null;
    var b = shared.hud && shared.hud.querySelector('[data-role="rules"]');
    if (b) b.setAttribute('aria-expanded', 'false');
  }

  // The popover lives inside the HUD, opening away from the edge the HUD is
  // docked to, so it follows the HUD through zoom, resize and drags.
  function placePop() {
    if (!shared.pop || !shared.hud) return;
    var slot = hudPlace.currentSlot();
    var st = shared.pop.style;
    st.top = st.bottom = st.left = st.right = 'auto';
    st.translate = '';
    if (slot.indexOf('top') === 0) st.top = 'calc(100% + 8px)'; else st.bottom = 'calc(100% + 8px)';
    if (slot.indexOf('center') !== -1) { st.left = '50%'; st.translate = '-50% 0'; }
    else if (slot.indexOf('right') !== -1) st.right = '0';
    else st.left = '0';
  }

  function renderPop() {
    if (!shared.pop) return;
    var snap = loopState.state.chaos || { rules: [] };
    var rules = snap.rules || [];
    var s = chaos.hudState();
    var act = shared.mountRoot.activeElement || document.activeElement;
    var focusKey = act && shared.pop.contains(act) ? root.keyOf(act) : '';
    shared.pop.textContent = '';
    var hd = widgets.el('div', '__dtal-pop-h');
    hd.appendChild(widgets.el('span', '__dtal-pop-title', 'Chaos rules'));
    var sub = s ? (s.firing ? (loopState.state.firingSince ? 'firing for ' + widgets.span(Date.now() - loopState.state.firingSince) : 'firing') :
      s.paused ? 'paused' : 'not injecting yet') : '';
    hd.appendChild(widgets.el('span', '__dtal-pop-sub', sub + (s ? ' · ' + chaos.hitsText(s.hits).toLowerCase() + ' this run' : '')));
    shared.pop.appendChild(hd);

    if (!rules.length) shared.pop.appendChild(widgets.el('div', '__dtal-pop-empty', 'No rules. Pick a preset or ask your AI to add one.'));
    rules.forEach(function(r) {
      var row = widgets.el('div', '__dtal-rule');
      row.setAttribute('data-rule', r.id);
      if (r.enabled === false) row.setAttribute('data-off', '');
      var sw = widgets.el('button', '__dtal-switch');
      sw.type = 'button';
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-checked', r.enabled === false ? 'false' : 'true');
      sw.setAttribute('aria-label', (r.enabled === false ? 'Enable ' : 'Disable ') + chaos.describeRule(r));
      sw.addEventListener('click', function() {
        sw.disabled = true;
        chaos.chaosAction('toggle_rule', { rule_id: r.id, enabled: r.enabled === false }, function(err) {
          sw.disabled = false;
          if (err) loopState.state.ctlError = 'Couldn’t change the rule · ' + err;
          updateHud();
        });
      });
      row.appendChild(sw);
      var desc = widgets.el('div', '__dtal-rule-desc', chaos.describeRule(r));
      if (r.probability && r.probability < 1) desc.textContent += ' · ' + Math.round(r.probability * 100) + '%';
      row.appendChild(desc);
      row.appendChild(widgets.el('span', '__dtal-rule-hits', chaos.hitsText(r.applied || 0).replace('No matches yet', 'no hits')));
      row.appendChild(kit.button({ icon: 'trash', iconOnly: true, label: 'Remove rule ' + chaos.describeRule(r), variant: 'ghost', size: 'sm',
        onClick: function() { chaos.chaosAction('remove_rule', { rule_id: r.id }, function(err) { if (err) { loopState.state.ctlError = 'Couldn’t remove the rule · ' + err; updateHud(); } }); } }));
      shared.pop.appendChild(row);
    });

    shared.pop.appendChild(widgets.el('div', '__dtal-pop-sec', 'Presets'));
    var pr = widgets.el('div', '__dtal-pop-row');
    settings.PRESETS.forEach(function(p) {
      pr.appendChild(kit.button({ label: p[1], variant: 'secondary', size: 'sm', title: 'Replace the rules with the ' + p[0] + ' preset',
        onClick: function() { chaos.chaosAction('preset', { name: p[0] }, function(err) { if (err) { loopState.state.ctlError = 'Couldn’t apply ' + p[1] + ' · ' + err; updateHud(); } }); } }));
    });
    shared.pop.appendChild(pr);

    shared.pop.appendChild(widgets.el('div', '__dtal-pop-sec', 'Hit log'));
    var recent = (snap.recent || []).slice(0, settings.HIT_LOG_SHOWN);
    if (!recent.length) shared.pop.appendChild(widgets.el('div', '__dtal-pop-empty', s && s.firing ? 'No request has matched yet.' : 'Injected requests appear here.'));
    else {
      var ul = widgets.el('ul', '__dtal-hits');
      recent.forEach(function(hit) {
        var ruleObj = null;
        for (var i = 0; i < rules.length; i++) if (hit.rules && rules[i].id === hit.rules[0]) ruleObj = rules[i];
        var li = widgets.el('li', '__dtal-hit');
        li.appendChild(widgets.el('span', '__dtal-hit-path', (hit.method || 'GET') + ' ' + hit.path));
        li.appendChild(widgets.el('span', '__dtal-hit-out', chaos.outcomeOf(ruleObj)));
        li.appendChild(widgets.el('span', '__dtal-hit-age', widgets.rel(Date.now() - hit.at)));
        ul.appendChild(li);
      });
      shared.pop.appendChild(ul);
    }
    if (s && s.swallowed) shared.pop.appendChild(widgets.el('div', '__dtal-pop-empty', s.swallowed + ' of these drew no error from the page.'));

    var foot = widgets.el('div', '__dtal-pop-row');
    foot.style.marginTop = '12px';
    if (s) {
      foot.appendChild(kit.button({ label: s.firing ? 'Pause all' : s.paused ? 'Resume' : 'Start injection', variant: s.firing ? 'secondary' : 'primary', size: 'sm',
        onClick: function() { chaos.control(s.firing ? 'disable' : 'enable'); } }));
      foot.appendChild(kit.button({ label: 'Clear rules', variant: 'ghost', size: 'sm', onClick: function() { closePop(); chaos.endChaos(); } }));
    }
    shared.pop.appendChild(foot);
    if (focusKey) {
      var btns = shared.pop.querySelectorAll('button');
      for (var b = 0; b < btns.length; b++) if (root.keyOf(btns[b]) === focusKey) { btns[b].focus(); break; }
    }
    placePop();
  }

  return {
    renderEndPill: renderEndPill,
    updateHud: updateHud,
    togglePop: togglePop,
    placePop: placePop,
    renderPop: renderPop
  };
});
