// Turning the proxy's frames into activity.
window.__devtool_part('ui-kit/activity-frames', [
  'ui-kit/icons', 'ui-kit/activity', 'ui-kit/spotlight'
], function(
  icons, activity, spotlight
) {
  'use strict';

    var VERBS = [
    [/^(inspect|inspectElement|getElementInfo|describe|explain|getAttributes|getText)$/, 'inspecting'],
    [/^(highlight|outline|flash|showHighlight)$/, 'highlighting'],
    [/^(getBox|getBoxModel|getPosition|getLayout|getRect|getBounds|measure\w*|getBoundingClientRect|checkOverflow|findOverflow\w*|getOverflow\w*|getContainer|getStacking\w*|getDimensions|getSize)$/, 'measuring'],
    [/^(getStyles?|getComputedStyles?|getComputed|getCSS|readStyles?)$/, 'reading styles of'],
    [/^(diagnose\w*|debugLayout\w*|explainLayout\w*)$/, 'diagnosing'],
    [/^(screenshot|capture\w*|snapshot)$/, 'capturing'],
    [/^(click|tap|press)$/, 'clicking'],
    [/^(type|fill|setValue|typeText|input)$/, 'typing into'],
    [/^(scrollTo|scrollIntoView|scroll)$/, 'scrolling to'],
    [/^(hover)$/, 'hovering'],
    [/^(audit\w*|check\w*)$/, 'auditing'],
    [/^(querySelector|querySelectorAll|closest|matches)$/, 'looking at']
  ];

  function verbFor(fn) {
    for (var i = 0; i < VERBS.length; i++) if (VERBS[i][0].test(fn)) return VERBS[i][1];
    return '';
  }

  function cleanSelector(raw) {
    if (typeof raw !== 'string') return '';
    var s = raw.trim();
    if (!s || s.length > 160 || /[\n\r{};]|\$\{/.test(s)) return '';
    // A CSS selector, not a URL, a sentence or a file name.
    if (/^(https?:|\/|\.\/)/.test(s) || /\s{2,}/.test(s)) return '';
    if (!/^[#.\[\w*:>~+\-\s"'=^$|(),@\]]+$/.test(s)) return '';
    return s;
  }

  function shortSelector(s) {
    return s.length > 48 ? s.slice(0, 47) + '…' : s;
  }

  // describeExec(code) -> { verb, fn, selector, phrase }. phrase is the human
  // sentence shown to the user ("AI is measuring .layout"), built from a
  // fixed verb table and the selector string the agent passed. Raw JS never
  // reaches it.
  function describeExec(code) {
    var src = typeof code === 'string' ? code.slice(0, 4000) : '';
    var out = { verb: '', fn: '', selector: '', phrase: '' };
    var m = /__devtool\.(?:[\w$]+\.)*([\w$]+)\s*\(\s*(?:(['"`])((?:(?!\2)[^\\]|\\.){1,200})\2)?/.exec(src);
    if (m) {
      out.fn = m[1];
      out.verb = verbFor(m[1]);
      out.selector = cleanSelector(m[3] && m[2] !== '`' ? m[3] : (m[3] && m[3].indexOf('${') === -1 ? m[3] : ''));
      // screenshot(name, selector): the selector is the second argument.
      if (/^(screenshot|capture\w*)$/.test(m[1])) {
        var two = /__devtool\.(?:[\w$]+\.)*[\w$]+\s*\(\s*(['"`])[^'"`]*\1\s*,\s*(['"])((?:(?!\2)[^\\]|\\.){1,200})\2/.exec(src);
        out.selector = two ? cleanSelector(two[3]) : '';
      }
    }
    if (!out.selector) {
      var q = /\.(querySelector(?:All)?|closest)\s*\(\s*(['"])((?:(?!\2)[^\\]|\\.){1,200})\2/.exec(src);
      if (q) {
        out.selector = cleanSelector(q[3]);
        if (!out.verb) { out.verb = 'looking at'; out.fn = out.fn || q[1]; }
      }
    }
    if (out.selector) {
      out.phrase = 'AI is ' + (out.verb || 'looking at') + ' ' + shortSelector(out.selector);
    } else if (out.verb === 'diagnosing') {
      out.phrase = 'AI is diagnosing the layout';
    } else if (out.verb === 'auditing') {
      out.phrase = 'AI is auditing the page';
    } else if (out.verb === 'capturing') {
      out.phrase = 'AI is capturing the page';
    } else {
      out.phrase = 'AI is checking the page';
    }
    return out;
  }

  function baseName(p) {
    var s = String(p || '');
    var i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    return (i >= 0 ? s.slice(i + 1) : s).slice(0, 60);
  }

  // describeTool(name, detail) -> phrase for an agent tool call.
  function describeTool(name, detail) {
    var n = String(name || '');
    var short = n.replace(/^mcp__[^_]+(?:_[^_]+)*__/, '');
    if (/^(Edit|MultiEdit|Write|NotebookEdit|apply_patch|str_replace\w*)$/i.test(n)) {
      return 'AI is editing' + (detail ? ' ' + baseName(detail) : ' a file');
    }
    if (/^(Read|View|cat)$/i.test(n)) return 'AI is reading' + (detail ? ' ' + baseName(detail) : ' a file');
    if (/^(Grep|Glob|Search|LS|find)$/i.test(n)) return 'AI is searching the code';
    if (/^(Bash|Shell|run|exec_command)$/i.test(n)) return 'AI is running a command';
    if (/^(WebFetch|WebSearch)$/i.test(n)) return 'AI is looking something up';
    if (/^(Task|Agent)$/i.test(n)) return 'AI started a sub-task';
    if (/proxy|currentpage|snapshot|screenshot|diagnose|responsive_audit|verify/i.test(short)) return 'AI is inspecting the page';
    if (/proxylog|get_incidents|incident/i.test(short)) return 'AI is reading the page log';
    if (/^proc|process|run$/i.test(short)) return 'AI is managing a process';
    return 'AI is using ' + (short || 'a tool').slice(0, 40);
  }

  function checkIcon(size) {
    var i = icons.icon('check', size || 16);
    if (i.setAttribute) i.setAttribute('class', 'agnt-icon agnt-check');
    return i;
  }

  // ---------------------------------------------------------------------------
  // Deriving bus events from the page's proxy frames
  // ---------------------------------------------------------------------------
  function onFrame(message) {
    if (!message || typeof message !== 'object') return;
    var p = message.payload || message;
    switch (message.type) {
      case 'execute': {
        if (typeof message.code !== 'string') return;
        var d = describeExec(message.code);
        var here = spotlight.execRunsHere(message.frame_id);
        var found = false;
        if (here && d.selector) found = spotlight.spotlightShow({ selector: d.selector, label: d.phrase, tone: 'agent' });
        activity.emit('agent.exec', { id: message.id || '', target: message.frame_id || '', runsHere: here, fn: d.fn,
          verb: d.verb, selector: d.selector, phrase: d.phrase, found: found });
        return;
      }
      case 'tool_event':
        activity.emit('agent.tool', { name: String(p.name || 'tool'), action: p.action || 'call', detail: String(p.detail || '').slice(0, 200),
          phrase: describeTool(p.name, p.detail) });
        return;
      case 'panel_read':
        if (!Array.isArray(message.client_ids)) return;
        activity.emit('message.read', { refs: message.client_ids.filter(function(id) { return typeof id === 'string'; }).slice(0, 50) });
        return;
      case 'exec_done':
        if (typeof message.id !== 'string') return;
        activity.emit('agent.exec.done', { id: message.id, ok: message.ok === true, ms: typeof message.ms === 'number' ? message.ms : null,
          size: typeof message.size === 'number' ? message.size : null, error: String(message.error || ''),
          result: typeof message.result === 'string' ? message.result : '', truncated: message.truncated === true });
        return;
      case 'panel_ack':
        if (typeof message.client_id !== 'string') return;
        activity.emit('message.ack', { ref: message.client_id, status: message.status || 'failed', error: message.error || '' });
        return;
      case 'toast':
        activity.emit('agent.reply', { title: String(p.title || ''), text: String(p.message || ''), severity: p.type || 'info' });
        return;
      case 'activity':
        activity.emit('agent.presence', { active: p.active === true });
        return;
      case 'agent_loop':
        if (p.kind === 'pulled') {
          activity.emit('incident.pulled', { refs: Array.isArray(p.fingerprints) ? p.fingerprints.slice(0, 50) : [] });
        } else if (p.kind === 'incident') {
          var items = Array.isArray(p.items) ? p.items : [];
          activity.emit('incident.sent', { delivery: p.delivery || '', via: p.via || '',
            refs: items.map(function(i) { return i && i.fp; }).filter(Boolean), items: items.slice(0, 20) });
        }
        return;
      default:
        return;
    }
  }

  var subscribed = false;
  function subscribe() {
    if (subscribed) return true;
    var core = window.__devtool_core;
    if (!core || typeof core.onMessage !== 'function') return false;
    subscribed = core.onMessage(onFrame) !== false;
    return subscribed;
  }

  return {
    describeExec: describeExec,
    describeTool: describeTool,
    checkIcon: checkIcon,
    subscribe: subscribe
  };
});
