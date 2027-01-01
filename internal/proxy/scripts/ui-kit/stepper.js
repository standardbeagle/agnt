// The steps of a message, an incident or a check: sent, received, working, verified.
window.__devtool_part('ui-kit/stepper', [
  'ui-kit/activity', 'ui-kit/activity-frames'
], function(
  activity, activityFrames
) {
  'use strict';

    // Main stages, in order. Side stages: saved (rank of sent, no live agent
  // took it), held (rank of sent, forwarding paused), failed (terminal).
  var RANK = { sending: 0, sent: 1, saved: 1, held: 1, received: 2, working: 3, replied: 4, verified: 5, failed: 9 };
  var SENTENCE = {
    sending: 'Sending…',
    sent: 'Sent to your AI',
    saved: 'Saved for your AI',
    held: 'Held · forwarding paused',
    received: 'Your AI has it',
    working: 'AI working',
    replied: 'AI replied',
    verified: 'Verified',
    failed: 'Not sent'
  };
  var followers = [];

  // stepper({ flow: 'message' | 'incident' | 'check', compact, stage, detail })
  //   -> { el, set(stage, detail), stage(), verify({ measure, detail }),
  //        follow(ref), destroy() }
  function stepper(o) {
    o = o || {};
    var flow = o.flow === 'incident' || o.flow === 'check' ? o.flow : 'message';
    var last = flow === 'message' ? 'replied' : 'verified';
    var el = document.createElement('div');
    el.className = 'agnt-stepper';
    el.setAttribute('data-flow', flow);
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    if (o.compact) el.setAttribute('data-compact', '');
    var st = { stage: '', detail: '', measure: '', sentAt: 0, reached: {}, unobserved: null };
    var api;

    function railState(slot) {
      var cur = st.stage;
      var r = RANK[cur];
      var slotRank = RANK[slot];
      if (cur === 'failed') return slot === 'sent' ? 'bad' : 'pending';
      if (slot === 'sent') {
        if (cur === 'sending') return 'current';
        if (cur === 'held') return 'held';
        return 'done';
      }
      if (slot === last && (cur === 'verified' || cur === 'replied')) return cur === 'verified' ? 'verified' : 'done';
      if (slot === cur) return cur === 'working' ? 'live' : 'current';
      if (r > slotRank && st.unobserved && st.unobserved[slot]) return 'pending';
      return r > slotRank ? 'done' : 'pending';
    }

    function slotLabel(slot) {
      if (slot === 'sent') {
        if (st.stage === 'sending') return 'Sending';
        if (st.stage === 'saved') return 'Saved';
        if (st.stage === 'held') return 'Held';
        if (st.stage === 'failed') return 'Not sent';
        return 'Sent';
      }
      return { received: 'Received', working: 'Working', replied: 'Replied', verified: 'Verified' }[slot];
    }

    function sentence() {
      var s = SENTENCE[st.stage] || '';
      return st.detail ? s + ' · ' + st.detail : s;
    }

    function render() {
      el.textContent = '';
      el.setAttribute('data-stage', st.stage);
      var slots = ['sent', 'received', 'working', last];
      if (o.compact) {
        var one = document.createElement('div');
        one.className = 'agnt-step';
        var slot = st.stage === 'saved' || st.stage === 'held' || st.stage === 'sending' || st.stage === 'failed' ? 'sent' :
          (st.stage === 'verified' || st.stage === 'replied' ? last : st.stage);
        one.setAttribute('data-state', railState(slot));
        if (st.stage === 'verified') one.appendChild(activityFrames.checkIcon(14));
        else one.appendChild(dot());
        one.appendChild(document.createTextNode(sentence()));
        el.appendChild(one);
      } else {
        var rail = document.createElement('ol');
        rail.className = 'agnt-rail';
        slots.forEach(function(sl, i) {
          var state = railState(sl);
          if (i) {
            var link = document.createElement('li');
            link.className = 'agnt-step-link';
            link.setAttribute('aria-hidden', 'true');
            link.setAttribute('data-state', state === 'pending' ? 'pending' : 'done');
            rail.appendChild(link);
          }
          var li = document.createElement('li');
          li.className = 'agnt-step';
          li.setAttribute('data-slot', sl);
          li.setAttribute('data-state', state);
          if (st.unobserved && st.unobserved[sl] && state === 'pending' && RANK[st.stage] > RANK[sl]) li.setAttribute('data-unobserved', '');
          if (state === 'verified') li.appendChild(activityFrames.checkIcon(14));
          else li.appendChild(dot());
          li.appendChild(document.createTextNode(slotLabel(sl)));
          rail.appendChild(li);
        });
        el.appendChild(rail);
        var line = document.createElement('div');
        line.className = 'agnt-step-detail';
        line.textContent = sentence();
        el.appendChild(line);
      }
      if (st.stage === 'verified' && st.measure) {
        var m = document.createElement('div');
        m.className = 'agnt-measure';
        m.textContent = st.measure;
        el.appendChild(m);
      }
    }

    function dot() {
      var d = document.createElement('span');
      d.className = 'agnt-step-dot';
      d.setAttribute('aria-hidden', 'true');
      return d;
    }

    // set(stage, detail): advances only forward (failed always wins; a
    // same-rank set updates the detail). Returns whether it changed.
    function set(stage, detail) {
      if (!(stage in RANK)) {
        console.warn('[DevTool] ui-kit stepper: unknown stage "' + stage + '"');
        return false;
      }
      var cur = st.stage;
      if (cur === 'failed' || cur === 'verified') return false;
      if (cur && stage !== 'failed' && RANK[stage] < RANK[cur]) return false;
      if (cur === 'replied' && stage === 'working') return false;
      if (stage === cur && (detail || '') === st.detail) return false;
      st.stage = stage;
      st.detail = detail ? String(detail).slice(0, 140) : '';
      st.reached[RANK[stage] === 1 || stage === 'failed' ? 'sent' : stage] = true;
      if (RANK[stage] === 1 && !st.sentAt) st.sentAt = Date.now();
      render();
      return true;
    }

    var offs = [];
    api = {
      el: el,
      set: set,
      stage: function() { return st.stage; },
      // verify({ measure: '582px → 0px', detail: 'No horizontal overflow at 375px',
      //          observed })
      // Call only after a fresh measurement on the page passed. By default
      // every earlier step reads as done. observed: true keeps the steps this
      // stepper never actually reached hollow (data-unobserved); an array
      // (['sent', 'received']) names the observed steps explicitly. A fix
      // that lands before the agent read the incident stays truthful.
      verify: function(v) {
        v = v || {};
        st.measure = v.measure ? String(v.measure) : '';
        if (st.stage === 'verified') return false;
        if (v.observed) {
          var seen = {};
          if (Array.isArray(v.observed)) v.observed.forEach(function(k) { seen[k] = true; });
          else Object.keys(st.reached).forEach(function(k) { seen[k] = true; });
          st.unobserved = {};
          ['sent', 'received', 'working', 'replied'].forEach(function(k) { if (!seen[k]) st.unobserved[k] = true; });
        }
        st.stage = '';
        return set('verified', v.detail || '');
      },
      // follow(ref): advance from the activity bus. ref is the client_id of
      // a panel message or an incident fingerprint.
      follow: function(ref) {
        var r = String(ref || '');
        offs.push(activity.activity.on('*', function(ev) {
          var k = ev.kind;
          if (k === 'message.ack' && ev.ref === r) {
            if (ev.status === 'delivered') set('sent');
            else if (ev.status === 'logged') set('saved');
            else set('failed', ev.error || '');
          } else if (k === 'incident.sent' && ev.refs && ev.refs.indexOf(r) !== -1) {
            if (ev.delivery === 'sent') set('sent');
            else if (ev.delivery === 'paused') set('held');
            else set('saved');
          } else if (k === 'message.read' && ev.refs && ev.refs.indexOf(r) !== -1) {
            set('received');
          } else if (k === 'incident.pulled' && ev.refs && ev.refs.indexOf(r) !== -1) {
            set('received');
          } else if ((k === 'check.verified' || k === 'incident.verified') && ev.ref === r) {
            api.verify({ measure: ev.measure, detail: ev.detail, observed: ev.observed });
          } else if (k === 'check.failed' && ev.ref === r) {
            set('working', ev.detail || 'Still failing');
          } else if ((k === 'agent.exec' || (k === 'agent.tool' && ev.action === 'call')) && newestFollower() === api) {
            if (RANK[st.stage] >= 1 && st.stage !== 'held') set('working', ev.phrase ? ev.phrase.replace(/^AI is /, '') : '');
          } else if (k === 'agent.reply' && flow === 'message' && newestFollower() === api) {
            if (RANK[st.stage] >= 1) set('replied');
          }
        }));
        if (followers.indexOf(api) === -1) followers.push(api);
        return api;
      },
      destroy: function() {
        offs.forEach(function(f) { f(); });
        offs = [];
        var i = followers.indexOf(api);
        if (i !== -1) followers.splice(i, 1);
        if (el.parentNode) el.parentNode.removeChild(el);
      },
      _sentAt: function() { return st.sentAt; }
    };
    if (o.stage) set(o.stage, o.detail);
    else render();
    return api;
  }

  // An agent action is attributed to ONE receipt: the most recently sent
  // one still open (same rule as the panel thread).
  function newestFollower() {
    var best = null;
    for (var i = 0; i < followers.length; i++) {
      var f = followers[i];
      var s = f.stage();
      if (!f._sentAt() || s === 'verified' || s === 'failed' || !f.el.isConnected) continue;
      if (!best || f._sentAt() >= best._sentAt()) best = f;
    }
    return best;
  }

  return {
    stepper: stepper
  };
});
