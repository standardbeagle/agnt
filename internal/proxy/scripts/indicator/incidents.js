// Incidents in the panel, and their badge on the indicator button.
window.__devtool_part('indicator/incidents', ['indicator/tabs', 'indicator/panel'], function(tabs, panel) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var getInMount = I.getInMount;
  var state = I.state;

    // Read only through window.__devtool_agentloop's public API: incidents()
  // (newest first), onChange(fn) and the devtool:incidents /
  // devtool:incident-open events. Nothing here invents a count or a stage:
  // the badge is a filter of incidents(), the stepper shows the card's own
  // stage. "Open" means the page has not verified it fixed, has not seen it
  // reported to the user, and it is not an expected (chaos-injected,
  // page-reported) failure.
  var incidentView = { list: [], selected: '', bound: false, steppers: [] };
  var OPEN_KINDS = { error: 1, critical: 1, warning: 1, swallowed: 1 };

  function agentLoop() {
    var al = window.__devtool_agentloop;
    return al && typeof al.incidents === 'function' ? al : null;
  }

  function readIncidents() {
    var al = agentLoop();
    if (!al) return [];
    try {
      var list = al.incidents();
      return Array.isArray(list) ? list : [];
    } catch (e) {
      console.error('[DevTool] incidents() failed', e);
      return [];
    }
  }

  function isOpenIncident(i) {
    return !!i && !i.fixed && !i.reported && OPEN_KINDS[i.kind] === 1;
  }

  // Badge tone: agent when the agent has read every open one, chaos when
  // every unread one is an injected failure the page swallowed, else danger.
  function incidentTone(open) {
    if (!open.length) return '';
    var unread = open.filter(function(i) { return !i.pulled; });
    if (!unread.length) return 'agent';
    if (unread.every(function(i) { return i.kind === 'swallowed'; })) return 'chaos';
    return 'danger';
  }

  // Human state for one incident: what the page itself established.
  function incidentState(i) {
    if (i.fixed) return { key: 'verified', label: 'Verified fixed' + (i.fixedStatus ? ' · ' + i.fixedStatus : ''), tone: 'success' };
    if (i.reported) return { key: 'reported', label: 'Reported to the user', tone: 'success' };
    if (i.kind === 'expected') return { key: 'expected', label: 'Expected · injected', tone: 'chaos' };
    if (i.kind === 'swallowed') return { key: 'open', label: 'Swallowed', tone: 'chaos' };
    return { key: 'open', label: i.pulled ? 'Your AI has it' : 'Open', tone: i.pulled ? 'agent' : (i.kind === 'warning' ? 'warning' : 'danger') };
  }

  function incidentClock(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    try { return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(d); }
    catch (e) { return d.toLocaleTimeString(); }
  }

  function paintIncidentBadge(open) {
    var badge = state.incidentBadge;
    if (!badge) return;
    var n = open.length;
    if (!n) {
      badge.hidden = true;
      badge.textContent = '';
      badge.removeAttribute('data-tone');
      badge.removeAttribute('data-count');
      if (state.bug) state.bug.removeAttribute('data-incidents');
      return;
    }
    badge.hidden = false;
    badge.textContent = n > 9 ? '9+' : String(n);
    badge.setAttribute('data-count', String(n));
    badge.setAttribute('data-tone', incidentTone(open));
    var label = n + (n === 1 ? ' open incident' : ' open incidents');
    badge.title = label + ' · open the Errors tab';
    badge.setAttribute('aria-label', label);
    if (state.bug) state.bug.setAttribute('data-incidents', String(n));
  }

  function refreshIncidents() {
    incidentView.list = readIncidents();
    var open = incidentView.list.filter(isOpenIncident);
    paintIncidentBadge(open);
    var errorsTab = getInMount('__devtool-tab-errors');
    if (errorsTab) errorsTab.setAttribute('data-incidents', String(open.length));
    var section = getInMount('__devtool-incidents');
    if (section) renderIncidents(section);
  }

  function bindAgentLoop() {
    if (incidentView.bound) return;
    var al = agentLoop();
    if (!al || typeof al.onChange !== 'function') return;
    incidentView.bound = true;
    al.onChange(function() { refreshIncidents(); });
  }

  // Ring what the incident is about: its element when it names one, else a
  // form or link on this page that targets its path. Says so when neither.
  function ringIncident(i, row) {
    var kit = window.__devtoolKit;
    var note = row && row.querySelector('.__devtool-incident-ring');
    var tone = i.fixed || i.reported ? 'success' : (i.kind === 'warning' ? 'warning' : 'danger');
    var selector = typeof i.selector === 'string' ? i.selector : '';
    if (!selector && i.path) {
      var doc = null;
      try { doc = I.targetWindow ? I.targetWindow().document : document; } catch (e) { doc = null; }
      var esc = (window.CSS && CSS.escape) ? CSS.escape(i.path) : i.path.replace(/["\\]/g, '\\$&');
      var cands = ['form[action$="' + esc + '"]', 'a[href$="' + esc + '"]'];
      for (var c = 0; c < cands.length && doc; c++) {
        try { if (doc.querySelector(cands[c])) { selector = cands[c]; break; } } catch (e2) { /* bad selector */ }
      }
    }
    var shown = false;
    if (selector && kit && kit.spotlight) {
      try { shown = kit.spotlight.show({ selector: selector, label: i.title || i.path || '', tone: tone, ttl: 6000 }) !== false; }
      catch (e3) { shown = false; }
    }
    if (note) {
      note.hidden = shown;
      note.textContent = shown ? '' : (i.path ? 'Nothing on this page targets ' + i.path : 'No element to show on this page');
    }
    return shown;
  }

  function renderIncidents(section) {
    incidentView.steppers.forEach(function(s) { try { s.destroy(); } catch (e) { /* gone */ } });
    incidentView.steppers = [];
    section.textContent = '';
    var list = incidentView.list;
    var kit = window.__devtoolKit;
    var open = list.filter(isOpenIncident).length;
    section.hidden = !list.length && !agentLoop();
    if (section.hidden) return;

    var head = document.createElement('div');
    head.className = '__devtool-incidents-head';
    var h = document.createElement('span');
    h.className = '__devtool-incidents-title';
    h.textContent = 'Incidents';
    var n = document.createElement('span');
    n.className = '__devtool-incidents-count';
    n.textContent = list.length ? open + ' open · ' + list.length + ' on this page' : 'none on this page';
    head.appendChild(h);
    head.appendChild(n);
    section.appendChild(head);
    if (!list.length) return;

    var ol = document.createElement('ol');
    ol.className = '__devtool-incident-list';
    list.forEach(function(i) {
      var st = incidentState(i);
      var li = document.createElement('li');
      li.className = '__devtool-incident';
      li.setAttribute('data-fp', i.fp);
      li.setAttribute('data-kind', i.kind || '');
      li.setAttribute('data-state', st.key);
      li.setAttribute('data-tone', st.tone);
      li.setAttribute('role', 'button');
      li.tabIndex = 0;
      if (incidentView.selected === i.fp) li.setAttribute('data-selected', 'true');

      var top = document.createElement('div');
      top.className = '__devtool-incident-top';
      var badge = kit && kit.chip ? kit.chip({ label: st.label, tone: st.tone }) : document.createElement('span');
      if (!(kit && kit.chip)) badge.textContent = st.label;
      badge.classList.add('__devtool-incident-state');
      var time = document.createElement('time');
      time.className = '__devtool-incident-time';
      var ts = i.lastSeen || i.firstSeen;
      if (ts) time.dateTime = new Date(ts).toISOString();
      time.textContent = incidentClock(ts);
      top.appendChild(badge);
      top.appendChild(time);

      var title = document.createElement('div');
      title.className = '__devtool-incident-title';
      title.textContent = (i.count > 1 ? '\u00d7' + i.count + ' ' : '') + (i.title || i.summary || i.fp);

      li.appendChild(top);
      li.appendChild(title);
      if (i.detail) {
        var det = document.createElement('div');
        det.className = '__devtool-incident-detail';
        det.textContent = i.detail;
        li.appendChild(det);
      }
      if (kit && kit.stepper && i.stage) {
        var ctl = kit.stepper({ flow: 'incident', compact: true });
        ctl.set(i.stage);
        ctl.el.classList.add('__devtool-incident-stepper');
        incidentView.steppers.push(ctl);
        li.appendChild(ctl.el);
      }
      var ring = document.createElement('div');
      ring.className = '__devtool-incident-ring';
      ring.hidden = true;
      li.appendChild(ring);

      var pick = function() {
        incidentView.selected = i.fp;
        ol.querySelectorAll('.__devtool-incident[data-selected]').forEach(function(x) { x.removeAttribute('data-selected'); });
        li.setAttribute('data-selected', 'true');
        ringIncident(i, li);
      };
      li.addEventListener('click', pick);
      li.addEventListener('keydown', function(e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
      });
      ol.appendChild(li);
    });
    section.appendChild(ol);
  }

  function incidentsSection() {
    var section = document.createElement('section');
    section.id = '__devtool-incidents';
    section.className = '__devtool-incidents';
    section.setAttribute('aria-label', 'Incidents');
    incidentView.list = readIncidents();
    renderIncidents(section);
    return section;
  }

  // Card's "Open in Errors": open the panel on Errors and select that item.
  function onIncidentOpen(e) {
    var fp = e && e.detail && e.detail.fp;
    if (!fp || !state.panel) return;
    incidentView.selected = fp;
    if (!state.isExpanded) panel.togglePanel(true);
    if (state.activeTab !== 'errors') tabs.switchTab('errors');
    refreshIncidents();
    var row = null;
    var section = getInMount('__devtool-incidents');
    if (section) {
      var rows = section.querySelectorAll('.__devtool-incident');
      for (var r = 0; r < rows.length; r++) if (rows[r].getAttribute('data-fp') === fp) row = rows[r];
    }
    if (row) {
      try { row.scrollIntoView({ block: 'nearest' }); } catch (e2) { /* jsdom */ }
      try { row.focus({ preventScroll: true }); } catch (e3) { row.focus(); }
    }
  }

  document.addEventListener('devtool:incidents', function() { bindAgentLoop(); refreshIncidents(); });
  document.addEventListener('devtool:incident-open', onIncidentOpen);

  return {
    refreshIncidents: refreshIncidents,
    bindAgentLoop: bindAgentLoop,
    incidentsSection: incidentsSection
  };
});
