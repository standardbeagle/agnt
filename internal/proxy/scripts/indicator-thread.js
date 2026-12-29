// Floating Indicator — conversation thread.
//
// The Message tab shows the back and forth between the person at the browser
// and the agent, as one turn per request:
//
//   the sentence they sent (a bubble, with its attachments and the page it was
//   sent from), then under it
//   the receipt  — the kit's ONE activity stepper (Sent · Received · Working ·
//                  Verified) with a sentence for the current state,
//   the agent's steps — each thing the agent did on the page, in words
//                  ("Measured .layout", "Opened /invoices/INV-1042"), never raw
//                  JS; hovering a step rings that element on the page,
//   the result   — when the agent re-ran the same check on the page and its
//                  answer changed, the before → after values, and "Verified"
//                  only when a problem count went to zero,
//   and the agent's replies (channel_reply / proxy toast frames).
//
// Every stage advances on an observed frame only (indicator.js feeds them):
//   panel_ack  delivered — the agent's terminal session (agnt run) took it
//              logged    — no terminal session; the message is in the proxy
//                          log, where a channel-mode or watching agent reads it
//              failed    — refused, or the session did not accept it
//   panel_read — a proxylog read returned the message: the agent picked it up
//   execute / tool_event — an agent action on this page: "Working"
//   exec_done  — the page's answer to one of those execs reached the agent:
//                its duration, and its value for the re-check comparison
//   toast      — the agent replied
// No ack within ACK_TIMEOUT_MS leaves the message unconfirmed. Nothing is
// inferred from time passing.
//
// The thread is kept in sessionStorage (per tab, survives reloads), capped at
// MAX_ENTRIES. Loads after indicator-data and before indicator, which calls
// I.thread at runtime. See moduleOrder in embed.go.

(function() {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var TOKENS = I.TOKENS;

  var STORAGE_KEY = '__devtool_thread';
  var MAX_ENTRIES = 50;
  var MAX_STEPS = 24;
  var VISIBLE_STEPS = 4;
  var ACK_TIMEOUT_MS = 10000;
  // A logged message no agent has read this long after its ack gets a hint
  // on how to connect one. A hint only: the receipt itself never moves on time.
  var NO_PICKUP_HINT_MS = 8000;

  var STATUS_TEXT = {
    sending: 'Sending…',
    delivered: 'Delivered to your AI',
    logged: 'Saved for your AI',
    failed: 'Not delivered',
    unconfirmed: 'No confirmation from the proxy'
  };
  // An agent action this long after a message is not attributed to it.
  var ACTION_WINDOW_MS = 15 * 60 * 1000;

  var entries = loadEntries();
  var agentActive = false;
  var listEl = null;
  var ackTimers = {};
  var hintTimer = 0;
  var steppers = {};       // entry id -> kit stepper controller
  var expanded = {};       // entry id -> earlier steps unfolded
  var execs = {};          // exec id -> { entryId, hash, stepIndex }
  var lastRenderedIds = {};
  var undo = null;         // { entries, until } after Clear

  function kit() { return window.__devtoolKit || null; }

  function loadEntries() {
    try {
      var saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY));
      if (!Array.isArray(saved)) return [];
      // A message still 'sending' when the page unloaded never got its ack.
      return saved.filter(isEntry).map(function(e) {
        return e.status === 'sending' ? Object.assign({}, e, { status: 'unconfirmed' }) : e;
      });
    } catch (e) {
      return [];
    }
  }

  function isEntry(e) {
    return e && typeof e.id === 'string' && (e.role === 'user' || e.role === 'agent') && typeof e.text === 'string';
  }

  function saveEntries() {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch (e) {}
  }

  function newClientId() {
    return 'm-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function pagePath() {
    try {
      var w = typeof I.targetWindow === 'function' ? I.targetWindow() : window;
      // agnt's own frame markers (?__devtool_frame=…) are not the app's.
      var q = (w.location.search || '').replace(/^\?/, '').split('&').filter(function(kv) {
        return kv && kv.indexOf('__devtool') !== 0;
      }).join('&');
      return (w.location.pathname || '/') + (q ? '?' + q : '');
    } catch (e) {
      return '';
    }
  }

  function push(entry) {
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
    saveEntries();
    render();
  }

  function indexOf(id) {
    for (var i = 0; i < entries.length; i++) if (entries[i].id === id) return i;
    return -1;
  }

  function update(i, patch) {
    entries[i] = Object.assign({}, entries[i], patch);
    saveEntries();
    render();
    notifyReceipt(entries[i]);
    return entries[i];
  }

  // addUserMessage records an outgoing message and returns the client_id the
  // caller puts on the panel_message so the proxy's ack can find it.
  // attachmentLabels (optional) names each attachment, for the chips shown
  // on the sent message.
  function addUserMessage(text, attachmentCount, attachmentLabels) {
    var id = newClientId();
    var entry = { id: id, role: 'user', text: text, attachments: attachmentCount || 0, status: 'sending', ts: Date.now(), path: pagePath() };
    if (Array.isArray(attachmentLabels) && attachmentLabels.length) {
      entry.attachmentLabels = attachmentLabels.slice(0, 8).map(function(l) { return String(l).slice(0, 80); });
    }
    push(entry);
    ackTimers[id] = setTimeout(function() {
      delete ackTimers[id];
      setStatus(id, 'unconfirmed', '');
    }, ACK_TIMEOUT_MS);
    return id;
  }

  function setStatus(id, status, detail) {
    var i = indexOf(id);
    if (i < 0) return;
    // An ack that lands after the timeout still wins; a timeout never
    // overwrites an ack.
    if (status === 'unconfirmed' && entries[i].status !== 'sending') return;
    var patch = { status: status, detail: detail || '' };
    if (status === 'logged') patch.ackTs = Date.now();
    update(i, patch);
    if (status === 'logged') armHint();
  }

  function handleAck(ack) {
    if (!ack || typeof ack.client_id !== 'string') return;
    var status = STATUS_TEXT[ack.status] && ack.status !== 'sending' ? ack.status : 'failed';
    if (ackTimers[ack.client_id]) {
      clearTimeout(ackTimers[ack.client_id]);
      delete ackTimers[ack.client_id];
    }
    setStatus(ack.client_id, status, typeof ack.error === 'string' ? ack.error : '');
  }

  // handleRead: a proxylog read returned these messages (panel_read frame).
  function handleRead(frame) {
    var ids = frame && Array.isArray(frame.client_ids) ? frame.client_ids : [];
    ids.forEach(function(id) {
      var i = indexOf(String(id));
      if (i < 0 || entries[i].role !== 'user' || entries[i].read) return;
      if (entries[i].status !== 'logged' && entries[i].status !== 'delivered') return;
      update(i, { read: Date.now() });
    });
  }

  // lastReceivable returns the index of the newest user message that reached
  // the proxy (delivered or logged) recently enough for an agent action to
  // belong to it, or -1.
  function lastReceivable(now) {
    for (var i = entries.length - 1; i >= 0; i--) {
      var e = entries[i];
      if (e.role !== 'user') continue;
      if (e.status !== 'delivered' && e.status !== 'logged') return -1;
      return (now - (e.ts || 0) <= ACTION_WINDOW_MS) ? i : -1;
    }
    return -1;
  }

  // ---------------------------------------------------------------------
  // Describing an agent action in words. Navigation is named from the exec
  // itself (the daemon's navigate helper defers location.assign / reload in
  // a setTimeout, which used to surface as "ran setTimeout()"); everything
  // else goes through the kit's verb table. Raw code never reaches the text.
  // ---------------------------------------------------------------------
  var PAST = {
    'inspecting': 'Inspected', 'highlighting': 'Highlighted', 'measuring': 'Measured',
    'reading styles of': 'Read styles of', 'diagnosing': 'Diagnosed', 'capturing': 'Captured',
    'clicking': 'Clicked', 'typing into': 'Typed into', 'scrolling to': 'Scrolled to',
    'hovering': 'Hovered', 'auditing': 'Audited', 'looking at': 'Looked at', 'checking': 'Checked',
    'opening': 'Opened', 'reloading': 'Reloaded', 'going back': 'Went back', 'going forward': 'Went forward'
  };
  var VERB_ICON = {
    'inspecting': 'eye', 'highlighting': 'target', 'measuring': 'ruler', 'reading styles of': 'palette',
    'diagnosing': 'layers', 'capturing': 'camera', 'clicking': 'pointer', 'typing into': 'type',
    'scrolling to': 'arrowRight', 'hovering': 'pointer', 'auditing': 'checkCircle', 'looking at': 'eye',
    'checking': 'eye', 'opening': 'arrowRight', 'reloading': 'refresh', 'going back': 'undo', 'going forward': 'redo'
  };

  function urlPath(u) {
    var s = String(u || '');
    try {
      var p = new URL(s, 'http://x');
      return (p.pathname + p.search).slice(0, 80);
    } catch (e) {
      return s.slice(0, 80);
    }
  }

  // describeAction(code) -> { verb, target, selector, phrase } | null.
  // null: the exec does nothing a person would call an action (a bare timer).
  function describeAction(code) {
    var src = typeof code === 'string' ? code.slice(0, 4000) : '';
    var m = /location\.(?:assign|replace)\s*\(\s*(['"`])((?:(?!\1)[^\\]|\\.){1,300})\1/.exec(src) ||
      /location\.href\s*=\s*(['"`])((?:(?!\1)[^\\]|\\.){1,300})\1/.exec(src);
    if (m) {
      var path = urlPath(m[2]);
      return { verb: 'opening', target: path, selector: '', phrase: 'AI is opening ' + path };
    }
    if (/location\.reload\s*\(/.test(src)) return { verb: 'reloading', target: 'the page', selector: '', phrase: 'AI is reloading the page' };
    if (/history\.back\s*\(/.test(src)) return { verb: 'going back', target: '', selector: '', phrase: 'AI is going back' };
    if (/history\.forward\s*\(/.test(src)) return { verb: 'going forward', target: '', selector: '', phrase: 'AI is going forward' };
    var k = kit();
    var d = k && typeof k.describeExec === 'function' ? k.describeExec(src) : { verb: '', selector: '', phrase: 'AI is checking the page' };
    if (!d.verb && !d.selector) {
      // Only timers and promise plumbing: nothing to name.
      var stripped = src.replace(/\b(setTimeout|setInterval|requestAnimationFrame|queueMicrotask|clearTimeout|Promise|resolve|then|function|return)\b/g, '')
        .replace(/[\s(){};,0-9'"`.=>]/g, '');
      if (!stripped) return null;
      return { verb: 'checking', target: 'the page', selector: '', phrase: 'AI is checking the page' };
    }
    var target = d.selector || (d.verb === 'diagnosing' ? 'the layout' : 'the page');
    return { verb: d.verb || 'looking at', target: target, selector: d.selector || '', phrase: d.phrase };
  }

  // Step text: "Measuring" while the exec is out, "Measured" once the page
  // answered. Tool steps keep the kit's own sentence.
  function stepVerb(st) {
    if (!st.verb) return st.text || '';
    var v = st.done ? (PAST[st.verb] || st.verb) : st.verb.charAt(0).toUpperCase() + st.verb.slice(1);
    return v;
  }

  function stripAgent(phrase) {
    var s = String(phrase || '').replace(/^AI is /, '');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  // noteAgentAction records an observed agent action on the newest delivered
  // message. what is a step object ({ verb, target, selector, phrase, id,
  // kind }) or, from older callers, a plain description.
  function noteAgentAction(what) {
    var now = Date.now();
    var i = lastReceivable(now);
    if (i < 0) return false;
    var e = entries[i];
    var st = typeof what === 'object' && what ? what : { text: stripAgent(String(what || 'tool call')), phrase: 'AI is ' + String(what || 'using a tool') };
    var step = {
      id: st.id || '', kind: st.kind || (st.verb ? 'exec' : 'tool'), verb: st.verb || '', target: st.target || '',
      selector: st.selector || '', text: st.text || '', phrase: String(st.phrase || '').slice(0, 120), ts: now
    };
    var steps = (e.steps || []).concat([step]);
    if (steps.length > MAX_STEPS) steps = steps.slice(steps.length - MAX_STEPS);
    var acted = { what: String(step.phrase || step.text).replace(/^AI is /, '').slice(0, 80), ts: now, count: ((e.acted && e.acted.count) || 0) + 1 };
    if (step.id) execs[step.id] = { entryId: e.id, hash: st.hash || '', path: pagePath() };
    update(i, { acted: acted, steps: steps });
    return true;
  }

  // noteExec: an execute frame reached this page (the agent's proxy exec).
  function noteExec(message) {
    if (!message || typeof message.code !== 'string') return false;
    var d = describeAction(message.code);
    if (!d) return false;
    return noteAgentAction({ id: String(message.id || ''), kind: 'exec', verb: d.verb, target: d.target,
      selector: d.selector, phrase: d.phrase, hash: hashCode(message.code) });
  }

  // noteTool: an agent tool call (tool_event, action call).
  function noteTool(name, detail) {
    var k = kit();
    var phrase = k && typeof k.describeTool === 'function' ? k.describeTool(name, detail) : 'AI is using ' + String(name || 'a tool');
    return noteAgentAction({ kind: 'tool', text: stripAgent(phrase), phrase: phrase });
  }

  function hashCode(s) {
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return 'h' + (h >>> 0).toString(36) + '-' + s.length;
  }

  // ---------------------------------------------------------------------
  // Results: the page's answer to an agent exec (exec_done). When the agent
  // runs the same code again and both answers are small JSON objects, the
  // change is shown on the message. "Verified" only when a problem count
  // (count, issues, errors, diff, …) went from non-zero to zero or a pass flag
  // (ok, pass, match, …) turned true, and the new answer has every count and
  // flag of the old one with no problem left in any. "Still failing" only when
  // the new answer itself holds a problem count or a failed flag. A change
  // under names this cannot read is "could not compare", never either.
  // ---------------------------------------------------------------------
  var PROBLEM_KEY = /^(count|issues?|errors?|failures?|failed|failing|diff|delta|violations?|problems?|mismatch(es)?|overflows?|broken|missing)$/i;
  // Longer names read by their words: overflowCount, totalIssues,
  // contrast_failures, brokenImages. A bare "…Count" counts anything, and a
  // limit or a number of fixes is no problem count.
  var PROBLEM_WORD = /^(issues?|errors?|failures?|failed|failing|diffs?|deltas?|violations?|problems?|mismatch(es)?|overflows?|broken|missing)$/i;
  var NOT_A_PROBLEM = /^(no|non|not|without|max|min|limit|threshold|allowed|expected|ignored|fixed|resolved|passed|ok|checked|rate|index|id)$/i;
  var PASS_KEY = /^(ok|pass|passed|passes|match|matches|fixed|valid)$/i;

  // tells: the name says whether something is wrong (a problem count or flag).
  function tells(key) { return isProblem(key) || PASS_KEY.test(key); }

  function isProblem(key) {
    if (PROBLEM_KEY.test(key)) return true;
    var words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/);
    return words.some(function(w) { return PROBLEM_WORD.test(w); }) && !words.some(function(w) { return NOT_A_PROBLEM.test(w); });
  }

  function scalars(text) {
    if (typeof text !== 'string' || !text || text.length > 4096) return null;
    var v;
    try { v = JSON.parse(text); } catch (e) { return null; }
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e2) { return null; } }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    var out = {};
    var n = 0;
    // Every problem count and flag is kept: one dropped here would let the
    // rest read as Verified. The limits are for the other values.
    var keys = Object.keys(v);
    var telling = keys.filter(tells);
    telling.concat(keys.filter(function(k) { return !tells(k); })).forEach(function(k) {
      if (!tells(k) && (n >= 12 || k.length > 32)) return;
      var x = v[k];
      // A small count must not round to zero.
      if (typeof x === 'number' && isFinite(x)) { out[k] = Math.round(x * 100) / 100 || x; n++; }
      else if (typeof x === 'boolean') { out[k] = x; n++; }
      else if (Array.isArray(x) && isProblem(k)) { out[k] = x.length; n++; }
    });
    return n ? out : null;
  }

  function fmt(v) {
    if (typeof v === 'number') return v.toLocaleString('en-US', v && Math.abs(v) < 0.01 ? { maximumSignificantDigits: 2 } : undefined);
    return String(v);
  }

  function compare(before, after) {
    var changes = [];
    var fixed = false;
    var better = false;
    var worse = false;
    Object.keys(after).forEach(function(k) {
      if (!(k in before) || before[k] === after[k]) return;
      var b = before[k];
      var a = after[k];
      var problem = isProblem(k) && typeof a === 'number';
      var pass = PASS_KEY.test(k) && typeof a === 'boolean';
      if (problem && b !== 0 && a === 0) fixed = true;
      if (problem && Math.abs(a) < Math.abs(b)) better = true;
      if (problem && a !== 0 && Math.abs(a) >= Math.abs(b)) worse = true;
      if (pass && a === true) fixed = better = true;
      if (pass && a === false) worse = true;
      changes.push({ key: k, from: b, to: a, rank: problem || pass ? 0 : 1 });
    });
    changes.sort(function(x, y) { return x.rank - y.rank; });
    var sameKeys = Object.keys(before).length === Object.keys(after).length &&
      Object.keys(before).every(function(k) { return k in after; });
    var left = problemsLeft(after);
    // A count or flag the new answer no longer has was not measured again.
    var unmeasured = Object.keys(before).some(function(k) { return tells(k) && !(k in after); });
    var verdict = fixed && !left.length && !unmeasured ? 'verified' :
      !changes.length && sameKeys ? 'unchanged' : (left.length ? 'changed' : 'unknown');
    var shown = changes.slice(0, 3).map(function(c) { return { key: c.key, from: c.from, to: c.to }; });
    return { verdict: verdict, changes: shown, better: better && !worse, failing: left.length > 0,
      // The problems the before → after values do not already show.
      left: left.filter(function(k) { return !shown.some(function(c) { return c.key === k; }); })
        .map(function(k) { return { key: k, value: after[k] }; }) };
  }

  function problemsLeft(sc) {
    return Object.keys(sc).filter(function(k) {
      return (isProblem(k) && typeof sc[k] === 'number' && sc[k] !== 0) || (PASS_KEY.test(k) && sc[k] === false);
    });
  }

  // leftText names up to three remaining problems: "errors 2, ok false".
  function leftText(r) {
    var left = r.left || [];
    return left.slice(0, 3).map(function(p) { return p.key + ' ' + fmt(p.value); }).join(', ') +
      (left.length > 3 ? ' and ' + (left.length - 3) + ' more' : '');
  }

  function handleExecDone(frame) {
    if (!frame || typeof frame.id !== 'string') return;
    var info = execs[frame.id];
    if (!info) return;
    delete execs[frame.id];
    var i = indexOf(info.entryId);
    if (i < 0) return;
    var e = entries[i];
    var steps = (e.steps || []).map(function(st) {
      if (st.id !== frame.id) return st;
      var done = Object.assign({}, st, { done: true, ok: frame.ok !== false, ms: typeof frame.ms === 'number' ? frame.ms : null });
      var sc = frame.truncated ? null : scalars(frame.result);
      if (sc && typeof sc.count === 'number') done.found = sc.count;
      return done;
    });
    var patch = { steps: steps };
    var sc = frame.ok === false || frame.truncated ? null : scalars(frame.result);
    var step = null;
    steps.forEach(function(st) { if (st.id === frame.id) step = st; });
    if (sc && info.hash) {
      var checks = Object.assign({}, e.checks || {});
      var prev = checks[info.hash];
      // A later run of the same check replaces what it said before: the fix
      // may have come after a first failed re-check. Verified stays.
      var old = e.result;
      if (prev && (!old || old.verdict === 'unknown' || (old.verdict !== 'verified' && old.check === info.hash))) {
        var cmp = compare(prev.values, sc);
        patch.result = { check: info.hash, verdict: cmp.verdict, failing: cmp.failing, better: cmp.better, left: cmp.left, changes: cmp.changes, path: info.path, selector: (step && step.selector) || prev.selector || '',
          what: step ? (PAST[step.verb] || 'Checked') + ' ' + step.target : 'Re-checked', ts: Date.now() };
      }
      checks[info.hash] = { values: sc, selector: (step && step.selector) || '' };
      // Keep the newest few checks only.
      var keys = Object.keys(checks);
      if (keys.length > 6) delete checks[keys[0]];
      patch.checks = checks;
    }
    var updated = update(i, patch);
    if (patch.result) announceResult(updated);
  }

  function measureOf(r) {
    var c = r.changes && r.changes[0];
    return c ? c.key + ' ' + fmt(c.from) + ' → ' + fmt(c.to) : '';
  }

  function announceResult(e) {
    var r = e.result;
    var k = kit();
    var bus = window.__devtool_activity;
    if (r.verdict === 'verified') {
      if (bus) bus.publish('check.verified', { ref: e.id, measure: measureOf(r), detail: 'Re-checked on ' + (r.path || 'the page') });
      if (k && r.selector) k.spotlight.show({ selector: r.selector, label: 'Verified · ' + measureOf(r), tone: 'success', ttl: 6000 });
    } else if (bus && r.failing) {
      bus.publish('check.failed', { ref: e.id, measure: measureOf(r), detail: r.verdict === 'unchanged' ? 'No change on re-check' : 'Still failing' + (leftText(r) ? ' · ' + leftText(r) : '') });
    }
  }

  // addAgentMessage records a reply from the agent (a toast frame).
  function addAgentMessage(payload) {
    var text = typeof payload.message === 'string' ? payload.message : '';
    if (!text) return;
    var r = lastReceivable(Date.now());
    var repliedTo = null;
    if (r >= 0 && !entries[r].replied) {
      entries[r] = Object.assign({}, entries[r], { replied: true });
      repliedTo = entries[r];
    }
    var entry = { id: newClientId(), role: 'agent', text: text, severity: payload.type || 'info', ts: Date.now() };
    if (payload.title) entry.title = String(payload.title);
    // The secret itself is entered in the toast's masked field, never here.
    if (payload.input === 'secret' && payload.name) entry.secretName = String(payload.name);
    push(entry);
    if (repliedTo) notifyReceipt(repliedTo);
  }

  function setAgentActive(active) {
    agentActive = active === true;
    render();
  }

  // clear empties the panel's history (not the agent's: what was delivered
  // stays delivered). Undo restores it for a few seconds.
  function clear() {
    if (entries.length) undo = { entries: entries.slice(), until: Date.now() + 6000 };
    entries = [];
    saveEntries();
    render();
    if (undo) setTimeout(function() { if (undo && Date.now() >= undo.until) { undo = null; render(); } }, 6050);
  }

  function undoClear() {
    if (!undo) return;
    entries = undo.entries.concat(entries).slice(-MAX_ENTRIES);
    undo = null;
    saveEntries();
    render();
  }

  // Receipt stage for an entry, in the kit stepper's terms.
  function stageOf(e) {
    if (e.status === 'sending') return { stage: 'sending' };
    if (e.status === 'unconfirmed') return { stage: 'sending', detail: 'no confirmation from the proxy yet' };
    if (e.status === 'failed') return { stage: 'failed', detail: e.detail || '' };
    if (e.result && e.result.verdict === 'verified') return { stage: 'verified', measure: measureOf(e.result), detail: 'Re-checked on ' + (e.result.path || 'the page') };
    if (e.replied) return { stage: 'replied' };
    if (e.acted) return { stage: 'working', detail: e.acted.what };
    if (e.status === 'delivered') return { stage: 'received', detail: 'in your AI session' };
    if (e.read) return { stage: 'received', detail: 'read from the proxy log' };
    return { stage: 'saved', detail: '' };
  }

  // Thread-level stage name kept on data-stage (sending, delivered, logged,
  // read, working, replied, verified, failed, unconfirmed).
  function threadStage(e) {
    if (e.status === 'sending' || e.status === 'failed' || e.status === 'unconfirmed') return e.status;
    if (e.result && e.result.verdict === 'verified') return 'verified';
    if (e.replied) return 'replied';
    if (e.acted) return 'working';
    if (e.read) return 'read';
    return e.status;
  }

  // syncStepper moves a kit stepper to an entry's stage. The stepper only
  // moves forward, so this is idempotent.
  function syncStepper(ctl, e) {
    if (!ctl) return;
    var s = stageOf(e);
    var path = ['sending', 'saved', 'received', 'working', 'replied'];
    if (e.status === 'delivered') path = ['sending', 'sent', 'received', 'working', 'replied'];
    if (s.stage === 'failed') { ctl.set('failed', s.detail); return; }
    var stop = s.stage === 'verified' ? 'replied' : s.stage;
    for (var i = 0; i < path.length; i++) {
      var st = path[i];
      if (st === 'received' && !(e.status === 'delivered' || e.read)) continue;
      if (st === 'working' && !e.acted) continue;
      if (st === 'replied' && !e.replied) continue;
      var recv = e.status === 'delivered' ? 'in your AI session' : 'read from the proxy log';
      ctl.set(st, st === stop ? s.detail : (st === 'received' ? recv : ''));
      if (st === stop) break;
    }
    // The before → after lives in the result card; the stepper's sentence
    // carries the headline measure so the compact capsule stays one line.
    if (s.stage === 'verified') ctl.verify({ detail: s.measure });
  }

  function stepperFor(e) {
    var k = kit();
    if (!k || typeof k.stepper !== 'function') return null;
    var ctl = steppers[e.id];
    if (!ctl) {
      ctl = k.stepper({ flow: 'check' });
      steppers[e.id] = ctl;
    }
    syncStepper(ctl, e);
    return ctl;
  }

  // mount renders the thread into container; the compose tab calls it on
  // every render, so the previous list is simply replaced.
  function mount(container) {
    listEl = document.createElement('div');
    listEl.className = '__devtool-thread';
    listEl.setAttribute('role', 'log');
    listEl.setAttribute('aria-live', 'polite');
    listEl.setAttribute('aria-label', 'Conversation with your AI');
    container.appendChild(listEl);
    lastRenderedIds = {};
    entries.forEach(function(e) { lastRenderedIds[e.id] = true; });
    render();
  }

  function render() {
    if (!listEl) return;
    listEl.textContent = '';
    listEl.hidden = entries.length === 0 && !agentActive && !undo;
    var k = kit();
    if (entries.length) {
      var tools = document.createElement('div');
      tools.className = '__devtool-thread-tools';
      var clearBtn = k ? k.button({ icon: 'trash', iconOnly: true, label: 'Clear panel history', variant: 'ghost', size: 'sm', onClick: clear }) : document.createElement('button');
      if (!k) { clearBtn.type = 'button'; clearBtn.textContent = 'Clear'; clearBtn.onclick = clear; }
      clearBtn.classList.add('__devtool-thread-clear');
      tools.appendChild(clearBtn);
      listEl.appendChild(tools);
    }
    var seen = {};
    entries.forEach(function(e) {
      var row = renderEntry(e);
      if (!lastRenderedIds[e.id]) row.setAttribute('data-new', '');
      seen[e.id] = true;
      listEl.appendChild(row);
    });
    lastRenderedIds = seen;
    // Steppers of entries no longer in the thread.
    Object.keys(steppers).forEach(function(id) {
      if (!seen[id]) { try { steppers[id].destroy(); } catch (e) { /* gone */ } delete steppers[id]; }
    });
    if (undo) {
      var u = k ? k.statusRow({ tone: 'info', text: 'Panel history cleared', detail: 'Messages already delivered stay with your AI.',
        action: { label: 'Undo', onClick: undoClear } }) : null;
      if (u) { u.el.classList.add('__devtool-thread-undo'); listEl.appendChild(u.el); }
    }
    if (agentActive) {
      var working = document.createElement('div');
      working.className = '__devtool-thread-working';
      working.textContent = 'Your AI is busy…';
      listEl.appendChild(working);
    }
    listEl.scrollTop = listEl.scrollHeight;
    // Again after layout: a thread rendered while the panel was opening has
    // no height yet.
    var el = listEl;
    requestAnimationFrame(function() { el.scrollTop = el.scrollHeight; });
  }

  function renderEntry(e) {
    var row = document.createElement('div');
    row.className = '__devtool-thread-msg';
    row.setAttribute('data-role', e.role);
    if (e.role === 'agent') row.setAttribute('data-severity', e.severity || 'info');

    var bubble = document.createElement('div');
    bubble.className = '__devtool-bubble';
    row.appendChild(bubble);

    var head = document.createElement('div');
    head.className = '__devtool-thread-head';
    head.textContent = (e.role === 'user' ? 'You' : 'AI' + (e.title ? ' · ' + e.title : '')) + ' · ' + clock(e.ts);
    bubble.appendChild(head);

    var body = document.createElement('div');
    body.className = '__devtool-thread-body';
    body.textContent = e.text;
    bubble.appendChild(body);

    if (e.attachmentLabels && e.attachmentLabels.length) {
      var chips = document.createElement('div');
      chips.className = '__devtool-thread-atts';
      e.attachmentLabels.forEach(function(l) {
        var chip = document.createElement('span');
        chip.className = '__devtool-thread-att';
        chip.textContent = l;
        chips.appendChild(chip);
      });
      bubble.appendChild(chips);
    }

    var meta = [];
    if (e.attachments && !(e.attachmentLabels && e.attachmentLabels.length)) {
      meta.push('+' + e.attachments + ' attachment' + (e.attachments === 1 ? '' : 's'));
    }
    if (e.secretName) meta.push('Asked for secret ' + e.secretName + ' — enter it in the notification');
    if (meta.length) {
      var foot = document.createElement('div');
      foot.className = '__devtool-thread-meta';
      foot.textContent = meta.join(' · ');
      bubble.appendChild(foot);
    }
    if (e.role === 'user' && e.path) {
      var where = document.createElement('div');
      where.className = '__devtool-thread-where';
      where.title = 'The page this was sent from';
      where.textContent = e.path;
      bubble.appendChild(where);
    }
    if (e.role === 'user' && e.status) {
      row.setAttribute('data-status', e.status);
      row.appendChild(renderReceipt(e));
      var hint = renderHint(e);
      if (hint) row.appendChild(hint);
      if (e.steps && e.steps.length) row.appendChild(renderSteps(e));
      if (e.result) row.appendChild(renderResult(e));
    }
    return row;
  }

  function renderReceipt(e) {
    var wrap = document.createElement('div');
    wrap.className = '__devtool-receipt';
    wrap.setAttribute('data-stage', threadStage(e));
    var ctl = stepperFor(e);
    if (ctl) {
      wrap.appendChild(ctl.el);
    } else {
      var s = stageOf(e);
      wrap.textContent = s.stage + (s.detail ? ' · ' + s.detail : '');
    }
    return wrap;
  }

  // The no-pickup hint: only on the newest message, only while it sits in
  // the proxy log unread with no agent action, and only after a while.
  function renderHint(e) {
    var k = kit();
    if (!k || e.status !== 'logged' || e.read || e.acted || e.replied) return null;
    if (entries[entries.length - 1] !== e && lastUser() !== e) return null;
    if (!e.ackTs || Date.now() - e.ackTs < NO_PICKUP_HINT_MS) return null;
    var cmd = 'agnt run claude';
    var row = k.statusRow({
      tone: 'warning',
      text: 'Your AI has not read this yet',
      detail: 'It is saved in agnt\u2019s proxy log. Start your AI with “' + cmd + '”, or ask your AI to read the panel messages.',
      action: { label: 'Copy command', icon: 'copy', onClick: function() {
        try { navigator.clipboard.writeText(cmd); } catch (err) { /* clipboard blocked: the command is in the text */ }
      } }
    });
    row.el.classList.add('__devtool-thread-hint');
    return row.el;
  }

  function lastUser() {
    for (var i = entries.length - 1; i >= 0; i--) if (entries[i].role === 'user') return entries[i];
    return null;
  }

  function armHint() {
    if (hintTimer) clearTimeout(hintTimer);
    hintTimer = setTimeout(function() { hintTimer = 0; render(); }, NO_PICKUP_HINT_MS + 50);
  }

  function renderSteps(e) {
    var k = kit();
    var box = document.createElement('div');
    box.className = '__devtool-steps';
    box.setAttribute('aria-label', 'What your AI did');
    var steps = e.steps;
    var hiddenCount = expanded[e.id] ? 0 : Math.max(0, steps.length - VISIBLE_STEPS);
    if (hiddenCount) {
      var more = document.createElement('button');
      more.type = 'button';
      more.className = '__devtool-steps-more';
      more.textContent = '+' + hiddenCount + ' earlier step' + (hiddenCount === 1 ? '' : 's');
      more.onclick = function(ev) { ev.stopPropagation(); expanded[e.id] = true; render(); };
      box.appendChild(more);
    }
    steps.slice(hiddenCount).forEach(function(st, idx) {
      var live = !st.done && st.kind === 'exec' && idx + hiddenCount === steps.length - 1;
      var r = document.createElement('div');
      r.className = '__devtool-step';
      r.setAttribute('data-kind', st.kind || 'exec');
      r.setAttribute('data-state', st.done ? (st.ok === false ? 'bad' : 'done') : (live ? 'live' : 'sent'));
      if (k) {
        var ic = k.icon(st.kind === 'tool' ? 'bolt' : (VERB_ICON[st.verb] || 'eye'), 14);
        r.appendChild(ic);
      }
      var text = document.createElement('span');
      text.className = '__devtool-step-text';
      if (st.kind === 'tool' || !st.verb) {
        text.textContent = st.text || stripAgent(st.phrase);
      } else {
        text.appendChild(document.createTextNode(stepVerb(st) + (st.target ? ' ' : '')));
        if (st.target) {
          var tgt = document.createElement('span');
          tgt.className = st.selector || st.verb === 'opening' ? '__devtool-step-target' : '__devtool-step-plain';
          tgt.textContent = st.target;
          text.appendChild(tgt);
        }
        if (typeof st.found === 'number') text.appendChild(document.createTextNode(' · ' + fmt(st.found) + ' found'));
        if (st.ok === false) text.appendChild(document.createTextNode(' · threw an error'));
      }
      r.appendChild(text);
      var t = document.createElement('span');
      t.className = '__devtool-step-time';
      // A duration only where it says something (a sub-100ms exec is noise).
      t.textContent = typeof st.ms === 'number' && st.ms >= 100 ? (st.ms < 1000 ? st.ms + ' ms' : (st.ms / 1000).toFixed(1) + ' s') : '';
      r.appendChild(t);
      if (st.selector) {
        r.setAttribute('data-selector', st.selector);
        r.tabIndex = 0;
        r.title = 'Show ' + st.selector + ' on the page';
        var show = function() { if (k) k.spotlight.show({ selector: st.selector, label: st.phrase, tone: 'agent', ttl: 8000 }); };
        r.addEventListener('mouseenter', show);
        r.addEventListener('focus', show);
        r.addEventListener('mouseleave', function() { if (k) k.spotlight.clear(); });
        r.addEventListener('blur', function() { if (k) k.spotlight.clear(); });
        r.addEventListener('click', function(ev) { ev.stopPropagation(); revealOnPage(st.selector, st.phrase, 'agent'); });
      }
      box.appendChild(r);
    });
    return box;
  }

  // revealOnPage scrolls the page only if the element is out of view, then
  // rings it. Nothing is drawn when the element is gone.
  function revealOnPage(selector, label, tone) {
    var k = kit();
    var el = null;
    try {
      var w = typeof I.targetWindow === 'function' ? I.targetWindow() : window;
      el = w.document.querySelector(selector);
      if (el) {
        var r = el.getBoundingClientRect();
        if (r.bottom < 0 || r.top > w.innerHeight) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    } catch (e) { el = null; }
    if (k) return k.spotlight.show({ selector: selector, label: label, tone: tone || 'agent', ttl: 6000 });
    return !!el;
  }

  function renderResult(e) {
    var k = kit();
    var r = e.result;
    var card = document.createElement('div');
    card.className = '__devtool-result';
    card.setAttribute('data-verdict', r.verdict);
    var head = document.createElement('div');
    head.className = '__devtool-result-head';
    if (k) head.appendChild(k.icon(r.verdict === 'verified' ? 'checkCircle' : 'alertCircle', 16));
    var title = document.createElement('span');
    title.textContent = r.verdict === 'verified' ? 'Verified on the page' :
      r.verdict === 'unchanged' ? 'Re-checked · no change' :
      r.verdict === 'unknown' ? 'Re-checked · could not compare' : 'Re-checked · still failing';
    head.appendChild(title);
    card.appendChild(head);
    var how = document.createElement('div');
    how.className = '__devtool-result-how';
    how.appendChild(document.createTextNode('agnt ran the same check again on '));
    var where = document.createElement('span');
    where.className = '__devtool-result-path';
    where.textContent = r.path || 'this page';
    how.appendChild(where);
    how.appendChild(document.createTextNode(r.verdict === 'verified' ? '; it reports no problem now.' :
      r.verdict === 'unknown' ? '. The answer changed, but agnt cannot tell from it whether the problem is gone.' :
      '.' + (r.better ? ' Better than before.' : '') + (leftText(r) ? ' Left to fix: ' + leftText(r) + '.' : '')));
    card.appendChild(how);
    if (r.changes && r.changes.length) {
      var list = document.createElement('dl');
      list.className = '__devtool-result-changes';
      r.changes.forEach(function(c) {
        var dt = document.createElement('dt');
        dt.textContent = c.key;
        var dd = document.createElement('dd');
        dd.textContent = fmt(c.from) + ' → ' + fmt(c.to);
        list.appendChild(dt);
        list.appendChild(dd);
      });
      card.appendChild(list);
    }
    if (r.selector && k) {
      var btn = k.button({ label: 'Show on page', icon: 'target', variant: 'ghost', size: 'sm', onClick: function(ev) {
        if (ev) ev.stopPropagation();
        var found = revealOnPage(r.selector, (r.verdict === 'verified' ? 'Verified · ' : '') + measureOf(r), r.verdict === 'verified' ? 'success' : r.verdict === 'unknown' ? 'agent' : 'warning');
        if (!found) btn.querySelector('.agnt-btn-label').textContent = 'Not on this page now';
      } });
      btn.classList.add('__devtool-result-show');
      card.appendChild(btn);
    }
    return card;
  }

  // The indicator shows the newest receipt beside the bug while the panel is
  // closed (I.onReceipt, set by indicator.js).
  function notifyReceipt(e) {
    if (!e || e.role !== 'user' || typeof I.onReceipt !== 'function') return;
    var s = stageOf(e);
    var text = s.stage === 'verified' ? 'Verified · ' + s.measure :
      ({ sending: 'Sending…', saved: 'Saved for your AI', received: 'Your AI has it', working: 'AI working',
        replied: 'AI replied', failed: 'Not sent' })[s.stage] + (s.detail && s.stage !== 'verified' ? ' · ' + s.detail : '');
    var state = s.stage === 'failed' ? 'bad' : (s.stage === 'working' ? 'live' : (s.stage === 'sending' ? 'pending' : 'done'));
    try {
      I.onReceipt({ id: e.id, stage: threadStage(e), step: { state: state, text: text }, entry: Object.assign({}, e) });
    } catch (err) { /* display only */ }
  }

  function clock(ts) {
    try {
      return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(ts));
    } catch (e) {
      var d = new Date(ts);
      return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    }
  }

  // Stylesheet rules, added by injectPanelStyles (stateful styles must live in
  // the stylesheet, not inline). Type, colour and motion from the kit tokens.
  function cssRules() {
    var c = TOKENS.colors;
    var T = window.__devtoolTokens;
    var v = (T && T.vars) || {};
    var type = function(role, fallback) { return T ? T.typeCss(role) : fallback; };
    var mono = T ? T.font.mono : 'ui-monospace, monospace';
    var ease = T ? T.ease.emphasized : 'cubic-bezier(0.16, 1, 0.3, 1)';
    var agentFg = v.agentFg || c.primary;
    var agentBg = v.agentBg || 'transparent';
    var hair = v.hairline || c.border;
    return [
      '.__devtool-thread { display: flex; flex-direction: column; gap: 12px; max-height: min(48vh, 420px); overflow-y: auto; margin-bottom: 12px; padding: 2px 2px 2px 0; position: relative; }',
      '.__devtool-thread[hidden] { display: none; }',
      // Clear sits in the empty left of the first turn (user bubbles are on
      // the right), shown on hover or focus only: it is not on the reply path.
      '.__devtool-thread-tools { position: sticky; top: 0; align-self: flex-start; height: 0; z-index: 1; overflow: visible; }',
      '.__devtool-thread-tools .__devtool-thread-clear { opacity: 0; transition: opacity 120ms ease; }',
      '.__devtool-thread:hover .__devtool-thread-clear, .__devtool-thread-clear:focus-visible { opacity: 1; }',
      '.__devtool-thread-msg { display: flex; flex-direction: column; gap: 6px; ' + type('body', 'font-size: 14px; line-height: 20px;') + ' }',
      '.__devtool-thread-msg[data-new] .__devtool-bubble { animation: __devtool-bubble-in 240ms ' + ease + ' both; }',
      '@keyframes __devtool-bubble-in { from { opacity: 0; transform: translateY(10px) scale(0.98); } to { opacity: 1; transform: none; } }',
      '.__devtool-bubble { max-width: 88%; padding: 9px 12px; box-sizing: border-box; }',
      '.__devtool-thread-msg[data-role="user"] { align-items: stretch; }',
      '.__devtool-thread-msg[data-role="user"] .__devtool-bubble { align-self: flex-end; border-radius: 14px 14px 4px 14px;',
      '  background: ' + (v.accentBg || 'color-mix(in srgb, ' + c.primary + ' 16%, transparent)') + '; border: 1px solid ' + (v.accentBorder || c.border) + '; color: ' + (v.textStrong || c.text) + '; }',
      '.__devtool-thread-msg[data-role="agent"] .__devtool-bubble { align-self: flex-start; border-radius: 14px 14px 14px 4px; background: ' + (v.surfaceInset || c.surfaceAlt) + ';',
      '  border: 1px solid ' + hair + '; box-shadow: inset 2px 0 0 ' + agentFg + '; color: ' + c.text + '; }',
      '.__devtool-thread-msg[data-severity="success"] .__devtool-bubble { box-shadow: inset 2px 0 0 ' + (v.success || c.success) + '; }',
      '.__devtool-thread-msg[data-severity="warning"] .__devtool-bubble { box-shadow: inset 2px 0 0 ' + (v.warning || c.active) + '; }',
      '.__devtool-thread-msg[data-severity="error"] .__devtool-bubble { box-shadow: inset 2px 0 0 ' + (v.danger || c.error) + '; }',
      '.__devtool-thread-head { ' + type('meta', 'font-size: 13px;') + ' font-variant-numeric: tabular-nums; color: ' + (v.textSecondary || c.textMuted) + '; margin-bottom: 2px; }',
      '.__devtool-thread-msg[data-role="agent"] .__devtool-thread-head { color: ' + agentFg + '; font-weight: 600; }',
      '.__devtool-thread-body { white-space: pre-wrap; overflow-wrap: anywhere; }',
      '.__devtool-thread-meta { ' + type('meta', 'font-size: 13px;') + ' color: ' + c.textMuted + '; margin-top: 4px; }',
      '.__devtool-thread-where { ' + type('caption', 'font-size: 12px;') + ' font-family: ' + mono + '; color: ' + (v.textSecondary || c.textMuted) + '; margin-top: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.__devtool-thread-atts { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }',
      '.__devtool-thread-att { font: 450 12px/16px ' + mono + '; padding: 2px 6px; border-radius: 6px;',
      '  background: ' + (v.chipBg || 'rgba(127,127,127,0.12)') + '; color: ' + c.text + '; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      // The receipt, steps and result share the turn's left edge.
      '.__devtool-receipt { padding: 0 2px; }',
      '.__devtool-receipt .agnt-stepper { width: 100%; }',
      '.__devtool-thread-hint { margin: 0 2px; }',
      '.__devtool-steps { display: flex; flex-direction: column; gap: 1px; margin: 0 2px; padding: 4px 0 4px 10px; border-left: 2px solid ' + (v.agentBorder || hair) + '; }',
      '.__devtool-step { display: flex; align-items: center; gap: 8px; min-height: 26px; padding: 2px 6px; border-radius: 6px; ' + type('meta', 'font-size: 13px;') + ' color: ' + (v.textSecondary || c.text) + '; }',
      '.__devtool-step > svg { flex: 0 0 auto; color: ' + agentFg + '; }',
      '.__devtool-step[data-selector] { cursor: pointer; }',
      '.__devtool-step[data-selector]:hover, .__devtool-step[data-selector]:focus-visible { background: ' + agentBg + '; color: ' + (v.textStrong || c.text) + '; outline: none; }',
      '.__devtool-step[data-state="live"] { color: ' + (v.textStrong || c.text) + '; }',
      '.__devtool-step[data-state="live"] > svg { animation: __devtool-step-live 1.2s ease-in-out infinite; }',
      '@keyframes __devtool-step-live { 50% { opacity: 0.35; } }',
      '.__devtool-step[data-state="bad"] > svg { color: ' + (v.dangerFg || c.error) + '; }',
      '.__devtool-step-text { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.__devtool-step-target { font-family: ' + mono + '; font-size: 12.5px; padding: 1px 5px; border-radius: 5px; background: ' + (v.chipBg || 'rgba(127,127,127,0.12)') + '; color: ' + (v.textStrong || c.text) + '; }',
      '.__devtool-step-time { flex: 0 0 auto; font-variant-numeric: tabular-nums; color: ' + c.textMuted + '; }',
      '.__devtool-steps-more { align-self: flex-start; background: none; border: none; padding: 2px 6px; cursor: pointer; ' + type('meta', 'font-size: 13px;') + ' color: ' + c.textMuted + '; }',
      '.__devtool-steps-more:hover { color: ' + c.text + '; text-decoration: underline; }',
      '.__devtool-result { margin: 0 2px; padding: 10px 12px; border-radius: 10px; display: flex; flex-direction: column; gap: 6px;',
      '  background: ' + (v.warningBg || 'transparent') + '; border: 1px solid ' + (v.warningBorder || hair) + '; animation: __devtool-bubble-in 360ms ' + ease + ' both; }',
      '.__devtool-result[data-verdict="verified"] { background: ' + (v.successBg || 'transparent') + '; border-color: ' + (v.successBorder || hair) + '; }',
      '.__devtool-result[data-verdict="unknown"] { background: ' + (v.surfaceInset || c.surfaceAlt) + '; border-color: ' + hair + '; }',
      '.__devtool-result-head { display: flex; align-items: center; gap: 8px; ' + type('bodyStrong', 'font-size: 14px; font-weight: 600;') + ' color: ' + (v.warningFg || c.text) + '; }',
      '.__devtool-result[data-verdict="unknown"] .__devtool-result-head { color: ' + (v.textStrong || c.text) + '; }',
      '.__devtool-result[data-verdict="verified"] .__devtool-result-head { color: ' + (v.successFg || c.success) + '; }',
      '.__devtool-result-how { overflow-wrap: anywhere; ' + type('meta', 'font-size: 13px;') + ' color: ' + (v.textSecondary || c.textMuted) + '; }',
      '.__devtool-result-path { font-family: ' + mono + '; color: ' + (v.textStrong || c.text) + '; }',
      '.__devtool-result-changes { display: grid; grid-template-columns: minmax(0, auto) 1fr; gap: 2px 12px; margin: 0; }',
      '.__devtool-result-changes dt { overflow-wrap: anywhere; font-family: ' + mono + '; font-size: 13px; color: ' + (v.textSecondary || c.textMuted) + '; }',
      '.__devtool-result-changes dd { margin: 0; ' + type('display', 'font-size: 16px; font-weight: 600;') + ' color: ' + (v.textStrong || c.text) + '; }',
      '.__devtool-result-show { align-self: flex-start; }',
      '.__devtool-thread-working { align-self: flex-start; ' + type('meta', 'font-size: 13px;') + ' color: ' + c.textMuted + '; }',
      '@media (prefers-reduced-motion: reduce) { .__devtool-thread-msg[data-new] .__devtool-bubble, .__devtool-result, .__devtool-step[data-state="live"] > svg { animation: none; } }'
    ];
  }

  I.thread = {
    mount: mount,
    addUserMessage: addUserMessage,
    addAgentMessage: addAgentMessage,
    handleAck: handleAck,
    handleRead: handleRead,
    handleExecDone: handleExecDone,
    noteAgentAction: noteAgentAction,
    noteExec: noteExec,
    noteTool: noteTool,
    describeAction: describeAction,
    pagePath: pagePath,
    syncStepper: syncStepper,
    setAgentActive: setAgentActive,
    clear: clear,
    cssRules: cssRules,
    // Read-only copy for the public export and tests.
    entries: function() { return entries.map(function(e) { return Object.assign({}, e); }); }
  };
})();
