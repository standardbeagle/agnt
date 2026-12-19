// The document rule, requested block and temporary playback copy have distinct
// lifetimes. Only an explicit Apply writes the document rule.
window.__devtool_style_editor_ext_register('keyframes', function(host) {
  'use strict';
  var ui = host.ui, easing = 'animation-timing-function';
  var records = [], active, preview = '', sequence = 0;
  function copy(value) { return JSON.parse(JSON.stringify(value)); }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function sort(stops) { return stops.sort(function(a, b) { return a.at - b.at; }); }
  function find(stops, at) { return stops.filter(function(s) { return s.at === at; })[0]; }
  function parse(rule) {
    var stops = [];
    Array.prototype.forEach.call(rule.cssRules, function(frame) {
      frame.keyText.split(',').forEach(function(key) {
        key = key.trim().toLowerCase();
        var at = key === 'from' ? 0 : key === 'to' ? 100 : /^\d*\.?\d+%$/.test(key) ? parseFloat(key) : NaN;
        if (!(at >= 0 && at <= 100)) throw Error('Cannot edit timeline range ' + key);
        var stop = find(stops, at);
        if (!stop) stops.push(stop = { at: at, props: {} });
        for (var i = 0; i < frame.style.length; i++) {
          var p = frame.style[i];
          if (frame.style.getPropertyPriority(p)) throw Error('Cannot preview !important keyframes');
          stop.props[p] = frame.style.getPropertyValue(p);
        }
      });
    });
    return sort(stops);
  }
  function frames(stops) {
    return stops.map(function(s) {
      return s.at + '% { ' + Object.keys(s.props).map(function(p) {
        return p + ': ' + s.props[p] + ';';
      }).join(' ') + ' }';
    });
  }
  function serialise(name, stops) {
    return '@keyframes ' + host.escapeIdent(name) + ' {\n  ' + frames(stops).join('\n  ') + '\n}';
  }
  function verify(name, stops) {
    var sheet = new CSSStyleSheet();
    sheet.insertRule(serialise(name, stops), 0);
    var rule = sheet.cssRules[0];
    if (rule.name !== name || !same(parse(rule), stops)) throw Error('The browser could not preserve these declarations.');
  }
  function names(el) {
    return (getComputedStyle(el).animationName || 'none').split(',').map(function(n) { return n.trim(); });
  }
  function lookup(name) {
    var matches = [], selectors = [], used = Object.create(null);
    function visit(sheet, rules, chain, label) {
      Array.prototype.forEach.call(rules, function(rule) {
        if (rule.media && rule.media.mediaText && window.matchMedia && !matchMedia(rule.media.mediaText).matches) return;
        if (rule.type === 12 && window.CSS && !CSS.supports(rule.conditionText)) return;
        if (rule.type === 7) {
          used[rule.name] = true;
          if (rule.name === name) matches.push({ rule: rule, label: label, sheet: sheet,
            writtenSelector: rule.cssText.split('{')[0].trim(), conditions: chain });
        } else if (rule.styleSheet) {
          visit(rule.styleSheet, rule.styleSheet.cssRules, chain, rule.styleSheet.href || label);
        } else {
          if (rule.selectorText && rule.style) {
            var value = rule.style.getPropertyValue('animation-name');
            if (value.split(',').some(function(v) { return v.trim() === name; })) selectors.push(rule.selectorText);
          }
          if (rule.cssRules && rule.cssRules.length) {
            visit(sheet, rule.cssRules, chain.concat({ label: rule.cssText.split('{')[0].trim() }), label);
          }
        }
      });
    }
    host.sheets().forEach(function(sheet, i) {
      if (sheet.disabled || (sheet.media && sheet.media.mediaText && window.matchMedia && !matchMedia(sheet.media.mediaText).matches)) return;
      try { visit(sheet, sheet.cssRules, [], host.sheetLabel(sheet)); }
      catch (err) { throw Error('A stylesheet is unreadable or cross-origin. Cannot verify the winning rule.'); }
    });
    if (!matches.length) throw Error('No readable @keyframes ' + name + ' rule.');
    var last = matches[matches.length - 1];
    last.count = matches.length;
    last.selectors = selectors;
    last.used = used;
    return last;
  }
  function users(el, name) {
    var list = [];
    Array.prototype.forEach.call(document.querySelectorAll('*'), function(other) {
      if (other !== el && names(other).indexOf(name) >= 0) list.push(host.safeGenerateSelector(other));
    });
    return list;
  }
  function diff(before, after) {
    var lines = [];
    sort(before.concat(after.filter(function(s) { return !find(before, s.at); }))).forEach(function(s) {
      var a = find(before, s.at), b = find(after, s.at);
      var left = a ? a.props : {}, right = b ? b.props : {};
      var keys = Object.keys(left).concat(Object.keys(right).filter(function(p) { return !(p in left); }));
      if (!keys.length && (!a || !b)) lines.push(s.at + '%: stop ' + (a ? 'removed' : 'added'));
      keys.forEach(function(p) {
        if (left[p] !== right[p]) lines.push(s.at + '%: ' + p + ' ' +
          (left[p] || '(absent)') + ' → ' + (right[p] || '(absent)'));
      });
    });
    return lines;
  }
  function notes(stops) {
    var lists = [];
    stops.forEach(function(s) {
      var value = s.props.transform;
      if (!value) return;
      var parts = host.groups(host.css.tokenize(value));
      var list = parts && parts.map(function(part) { return value.slice(part.start, part.end).split('(')[0]; });
      lists.push(list);
    });
    return lists.some(function(list) { return !same(list, lists[0]); }) ?
      ['Transform function lists differ across stops. Check interpolation. No automatic normalization was applied.'] : [];
  }
  function block(r) {
    var v = r.value, ctx = r.keyframeContext, warnings = notes(v.stops);
    try {
      ctx = lookup(r.name);
      check(r, ctx);
      if (!r.el.isConnected) warnings.push('The selected element left the page.');
      if (v.fork && ctx.used[r.forkName]) warnings.push('The proposed name is now taken. Choose an unused name.');
      r.others = users(r.el, r.name);
      if (r.el.isConnected && (!active || active.record !== r) && names(r.el).indexOf(r.name) < 0)
        warnings.push('The selected element no longer uses this animation.');
    } catch (err) { warnings.push(err.message + ' Recheck the target before editing.'); }
    return { type: 'style-keyframes-edit', name: r.name, selector: r.selector, sheet: ctx.label,
      ruleCount: ctx.count, sourceMap: r.sourceMap || { kind: 'unmapped', reason: 'the source extension is unavailable' }, choice: v.fork ? 'fork' : 'in place',
      forkName: v.fork ? r.forkName : '', users: [r.selector].concat(r.others), selectors: ctx.selectors,
      css: serialise(v.fork ? r.forkName : r.name, v.stops), diff: diff(r.base.stops, v.stops), notes: warnings };
  }
  function check(r, current) {
    current = current || lookup(r.name);
    if (current.rule !== r.keyframeContext.rule || current.rule.cssText !== r.expected)
      throw Error('The page changed the keyframes rule.');
    return current.rule;
  }
  function replace(rule, lines) {
    while (rule.cssRules.length) {
      var n = rule.cssRules.length;
      rule.deleteRule(rule.cssRules[n - 1].keyText);
      if (rule.cssRules.length >= n) throw Error('Cannot update this rule.');
    }
    lines.forEach(function(line) { rule.appendRule(line); });
  }
  function write(r, value) {
    var rule = check(r);
    var prior = Array.prototype.map.call(rule.cssRules, function(f) { return f.cssText; });
    try {
      replace(rule, value.applied ? frames(value.stops) : r.originalFrames);
      if (!same(parse(rule), value.applied ? value.stops : r.initial)) throw Error('The page rejected this rule.');
      r.expected = rule.cssText;
    } catch (err) {
      replace(rule, prior);
      r.expected = rule.cssText;
      throw err;
    }
  }
  function pending() { return records.filter(function(r) { return r.dirty; }); }
  function reset(r) {
    if (!r.restore(r.base, false)) return;
    host.resetKeyframes(r);
  }
  function create(el, name, context) {
    var initial = parse(context.rule), others = users(el, name);
    var forkName = name + '-copy', i = 2;
    while (context.used[forkName]) forkName = name + '-copy-' + i++;
    var r = { el: el, name: name, selector: host.safeGenerateSelector(el), keyframeContext: context,
      expected: context.rule.cssText, original: context.rule.cssText, initial: initial, others: others, forkName: forkName,
      originalFrames: Array.prototype.map.call(context.rule.cssRules, function(f) { return f.cssText; }),
      value: { stops: initial, fork: !!others.length, applied: false } };
    r.base = r.value;
    r.attach = function() { r.dirty = false; r.base = r.value; r.original = serialise(name, r.base.stops); };
    r.restore = function(value, dirty) {
      try {
        if (active && active.record === r) active.show(value.stops);
        if (value.applied || r.value.applied) write(r, value);
      } catch (err) {
        if (active && active.record === r) active.rollback();
        host.keyframeNotice(err.message);
        return false;
      }
      r.value = value;
      r.dirty = dirty;
      if (active && active.record === r) active.render();
      return true;
    };
    r.commit = function(next) {
      var prev = r.value, wasDirty = r.dirty;
      if (same(prev, next)) {
        if (active && active.record === r) active.render();
        return;
      }
      var dirty = !same(r.base.stops, next.stops) || next.applied !== r.base.applied;
      if (!r.restore(next, dirty)) return;
      var step = { record: r, restore: function(redo) {
        return r.restore(redo ? next : prev, !step.attached && (redo ? dirty : wasDirty));
      } };
      host.recordKeyframes(step);
    };
    records.push(r);
    return r;
  }

  function animation(el, name) {
    var list = el.getAnimations ? el.getAnimations().filter(function(a) {
      return a.animationName === name && a.effect && !a.effect.pseudoElement;
    }) : [];
    if (list.length !== 1) throw Error('Cannot identify a single live animation for ' + name + '.');
    return list[0];
  }

  // A CSS name change can cause the browser to replace its CSSAnimation.
  // Always reacquire it after flushing the sheet, including during teardown.
  function playback(r) {
    var el = r.el, list = names(el), index = list.indexOf(r.name);
    if (index < 0 || index !== list.lastIndexOf(r.name) || list.some(function(n) { return !/^[\w-]+$/.test(n); }))
      throw Error('Choose a unique, unquoted animation name on this element.');
    var original = animation(el, r.name), saved = {
      time: original.currentTime, state: original.playState, rate: original.playbackRate
    };
    var duration = original.effect.getComputedTiming().duration;
    if (!(duration > 0 && isFinite(duration)) || typeof saved.time !== 'number')
      throw Error('A time-based animation with a positive duration is required.');
    var expectedFrames = original.effect.getKeyframes();
    var timing = original.effect.getTiming && original.effect.getTiming();
    var temp;
    var attr = host.oidAttribute, oldId = el.getAttribute(attr), id = host.scopedOid(el);
    var target = '[' + attr + '="' + host.escapeIdent(id) + '"]';
    var current, head = 0, speed = 1, loop = false, raf;
    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = null;
      if (current) current.pause();
    }
    function seek(pct) {
      stop();
      head = Math.min(100, Math.max(0, pct));
      current.currentTime = duration * head / 100;
    }
    function show(stops, probe) {
      check(r);
      if (!el.isConnected || !el.getClientRects().length || document.querySelectorAll(target).length !== 1)
        throw Error('Cannot preview on this element. Select one rendered element.');
      // A fresh name doubles as the cascade sentinel. The old animation
      // cannot satisfy the computed-name and WAAPI checks on a failed write.
      do { temp = 'agnt-frames-' + (++sequence); } while (r.keyframeContext.used[temp]);
      list[index] = temp;
      verify(temp, stops);
      preview = serialise(temp, stops) + '\n' + target + ' { animation-name: ' + list.join(', ') + ' !important; }';
      host.flushScoped();
      var rules = document.getElementById('__devtool_scoped_edits').sheet.cssRules;
      if (!same(names(el), list) || !same(parse(rules[rules.length - 2]), stops))
        throw Error('The scoped animation cannot be previewed on this element.');
      current = animation(el, temp);
      if (probe && !same(current.effect.getKeyframes(), expectedFrames))
        throw Error('The copied rule differs from the live animation.');
      // Show one forward cycle, including both endpoints, independent of delay,
      // direction, fill and iteration count on the production animation.
      current.effect.updateTiming({ delay: 0, endDelay: 0, duration: duration, direction: 'normal',
        fill: 'both', iterationStart: 0, iterations: 1 });
      current.playbackRate = speed;
      seek(head);
    }
    function close() {
      stop();
      preview = '';
      host.flushScoped();
      if (oldId === null && el.getAttribute(attr) === id) el.removeAttribute(attr);
      if (!el.isConnected) return;
      var restored = animation(el, r.name);
      if (timing && !same(restored.effect.getTiming(), timing)) restored.effect.updateTiming(timing);
      restored.playbackRate = saved.rate;
      restored.currentTime = saved.time;
      if (saved.state === 'paused' && restored.playState !== 'paused') restored.pause();
      else if (saved.state === 'running' && restored.playState !== 'running') restored.play();
    }
    return { show: show, close: close, seek: seek, duration: duration,
      head: function() { return head; },
      speed: function(v) { if (v) current.playbackRate = speed = v; return speed; },
      loop: function(toggle) { if (toggle) loop = !loop; return loop; },
      play: function(paint) {
        if (raf) { seek(current.currentTime * 100 / duration); paint(false); return; }
        if (head >= 100) seek(0);
        current.play();
        function tick() {
          head = Math.min(100, current.currentTime * 100 / duration);
          if (head >= 100) {
            if (!loop) { stop(); paint(false); return; }
            current.currentTime = head = 0;
            current.play();
          }
          paint(true);
          raf = requestAnimationFrame(tick);
        }
        tick();
      }
    };
  }

  function open(anchor, name, effects) {
    if (active) active.close();
    var el = host.selectedElement(), panel = host.panel(), list = names(el);
    name = name || list.filter(function(n) { return n !== 'none'; })[0];
    var r, player, release, cancelDrag, selected, closed = false;
    var observer;
    var stack = window.__devtoolOverlayStack, stackId = 'style-editor-keyframes';
    function close() {
      if (closed) return;
      closed = true;
      if (observer) observer.disconnect();
      if (cancelDrag) cancelDrag();
      if (restoreHandles) restoreHandles();
      if (release) release();
      if (stack && active) stack.pop(stackId);
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('keydown', escape, true);
      if (pop) pop.remove();
      anchor.setAttribute('aria-expanded', 'false');
      active = null;
      try { if (player) player.close(); } catch (err) { host.keyframeNotice(err.message); }
    }
    function outside(e) {
      var path = e.composedPath ? e.composedPath() : [e.target];
      if (path.indexOf(pop) < 0 && path.indexOf(anchor) < 0) close();
    }
    function escape(e) {
      if (e && e.key && e.key !== 'Escape') return;
      if (cancelDrag) { cancelDrag(); rollback(); render(); }
      else close();
      return true;
    }
    function rollback() {
      try { player.show(r.value.stops); }
      catch (err) { close(); host.keyframeNotice(err.message); }
    }
    try {
      if (!host.keyframeAllowed()) throw Error('Select one element in the base style to edit keyframes.');
      if (!el.getClientRects().length) throw Error('This element is not rendered. Edit it where it is visible.');
      if (!name || name === 'none') throw Error('Choose a named animation first.');
      var context = lookup(name), source = parse(context.rule);
      r = records.filter(function(rec) { return rec.el === el && rec.name === name; })[0];
      if (!r) r = create(el, name, context);
      else {
        check(r, context);
        r.others = users(el, name);
        r.keyframeContext = context;
      }
      player = playback(r);
      player.show(source, true);
      if (!same(r.value.stops, source)) player.show(r.value.stops);
    } catch (err) {
      close();
      return host.keyframeNotice('Read only. ' + err.message);
    }
    var pop = document.createElement('div');
    pop.setAttribute('data-keyframes-editor', name);
    pop.setAttribute('role', 'dialog');
    var tools = ui.popover(pop, '@keyframes ' + name, close);
    var body = ui.body(pop);
    var notice = pop.insertBefore(ui.caption(''), pop.lastChild);
    notice.style.whiteSpace = 'normal';
    notice.setAttribute('role', 'status');
    function invalid(message) {
      notice.textContent = message || 'Invalid value. Nothing changed.';
      render();
    }
    function row(parent) {
      var line = parent.appendChild(document.createElement('div'));
      line.style.cssText = ui.row + 'flex-wrap:wrap';
      return line;
    }
    function button(parent, title, fn) {
      var b = parent.appendChild(ui.button(title, fn));
      if (parent === tools) b.style.height = '24px';
      return b;
    }
    function field(parent, label, value, change) {
      var f = parent.appendChild(ui.field({ label: label, text: true, value: value })).input;
      f.placeholder = label;
      if (change) {
        f.onchange = function() { if (f.value !== value) change(f.value.trim()); };
        f.onkeydown = function(e) { if (e.key === 'Enter') f.blur(); };
      }
      return f;
    }
    function select(parent, label, choices, value, fn) {
      var menu = parent.appendChild(document.createElement('select'));
      menu.style.cssText = ui.control + 'max-width:100%';
      menu.setAttribute('aria-label', label);
      choices.forEach(function(v) { menu.appendChild(new Option(v, v)); });
      menu.value = value;
      menu.onchange = function() { fn(menu.value); };
    }
    function edit(fn) {
      notice.textContent = '';
      var next = copy(r.value);
      fn(next, find(next.stops, selected));
      sort(next.stops);
      r.commit(next);
    }
    function setProp(key, value, live) {
      if (key !== easing && host.keyframeBlocked(el, key))
        return invalid(key + ' is overridden by !important and cannot be previewed.');
      if (value !== null) {
        if (!/^(?:--[\w-]+|-?[a-zA-Z][\w-]*)$/.test(key) || !value ||
            (window.CSS && !CSS.supports(key, value))) return invalid();
        var style = document.createElement('div').style;
        style.setProperty(key, value);
        value = style.getPropertyValue(key);
        if (!value) return invalid();
      }
      function apply(next, stop) {
        if (value === null) delete stop.props[key];
        else stop.props[key] = value;
      }
      if (!live) return edit(apply);
      var draft = copy(r.value);
      apply(draft, find(draft.stops, selected));
      try { player.show(draft.stops); } catch (err) { rollback(); invalid(err.message); }
    }
    function move(from, to, duplicate) {
      if (from === to && !duplicate) return render();
      if (!(to >= 0 && to <= 100) || find(r.value.stops, to)) return invalid('Choose a free position from 0 to 100%.');
      selected = to;
      player.seek(to);
      edit(function(v) {
        var s = find(v.stops, from);
        if (duplicate || !s) v.stops.push({ at: to, props: s ? copy(s.props) : {} });
        else s.at = to;
      });
    }
    function add(duplicate) {
      var at = player.head();
      if (find(r.value.stops, at)) {
        var bounds = [0].concat(r.value.stops.map(function(s) { return s.at; }), [100]);
        var i = bounds.indexOf(duplicate ? selected : at);
        while (bounds[i + 1] === bounds[i]) i++;
        if (i >= bounds.length - 1) i = 0;
        while (bounds[i + 1] === bounds[i]) i++;
        at = (bounds[i] + bounds[i + 1]) / 2;
      }
      move(duplicate ? selected : null, at, duplicate);
    }
    function timeline(stops) {
      var scale = row(body);
      scale.style.cssText += ';display:grid;grid-template-columns:1fr auto 1fr';
      scale.appendChild(ui.caption('0%'));
      var time = scale.appendChild(ui.caption(''));
      scale.appendChild(ui.caption('100%')).style.textAlign = 'right';
      var rail = row(body);
      rail.style.cssText += ';position:relative;margin:0 12px;height:28px;flex:none;background:linear-gradient(transparent 13px,#8795a8 13px 15px,transparent 15px)';
      function pct(e) {
        var box = rail.getBoundingClientRect();
        return Math.max(0, Math.min(100, Math.round((e.clientX - box.left) * 1000 / box.width) / 10));
      }
      rail.onclick = function(e) { if (e.target === rail) move(null, pct(e)); };
      stops.forEach(function(s) {
        var marker = button(rail, selected === s.at ? '◆' : '◇', function() {
          selected = s.at;
          player.seek(selected);
          render();
        });
        marker.style.cssText += ';position:absolute;left:' + s.at + '%;margin-left:-12px;width:24px;padding:0;color:' + host.TOKENS.colors.primary;
        marker.setAttribute('data-stop', s.at);
        marker.title = s.at + '%';
        marker.onmousedown = function(e) {
          e.preventDefault();
          var to;
          function drag(event) { to = pct(event); marker.style.left = to + '%'; marker.title = to + '%'; }
          function stop() {
            document.removeEventListener('mousemove', drag);
            document.removeEventListener('mouseup', end);
            cancelDrag = null;
          }
          function end() { stop(); if (to !== undefined) move(s.at, to); }
          cancelDrag = stop;
          document.addEventListener('mousemove', drag);
          document.addEventListener('mouseup', end);
        };
      });
      var slider = body.appendChild(ui.sliderField({ min: 0, max: 100, step: 0.01, unit: '%',
        value: player.head(), label: 'Playhead', onInput: seek }));
      function seek(v) { if (v !== '' && isFinite(+v)) player.seek(+v); paint(false); }
      slider.field.remove();
      slider.field.input.onchange = function() { seek(this.value); };
      slider.slider.onchange = slider.field.input.onchange;
      function paint(playing) {
        var pct = player.head();
        play.textContent = playing ? 'Pause' : 'Play';
        time.textContent = Math.round(player.duration * pct / 100) + ' / ' + player.duration + ' ms';
        slider.slider.value = slider.field.input.value = +pct.toFixed(2);
        slider.paint();
      }
      var play = button(tools, 'Play', function() { player.play(paint); });
      function mark(b, on) {
        b.setAttribute('aria-pressed', String(on));
        b.style.background = on ? host.TOKENS.colors.primary : host.TOKENS.colors.surface;
        b.style.color = on ? host.TOKENS.colors.textInverse : host.TOKENS.colors.text;
      }
      var loop = button(tools, 'Loop', function() { mark(loop, player.loop(true)); });
      mark(loop, player.loop());
      tools.appendChild(ui.segmented(['0.25×', '0.5×', '1×'], player.speed() + '×', function(v) {
        player.speed(parseFloat(v));
        Array.prototype.forEach.call(tools.querySelectorAll('[aria-pressed]'), function(b) {
          if (b !== loop) mark(b, b.textContent === v);
        });
      }));
      paint(false);
    }
    function inspector(stop) {
      var card = body.appendChild(ui.layerCard({ title: selected + '% · ' + selected * player.duration / 100 + ' ms',
        remove: function() { edit(function(v, s) { v.stops.splice(v.stops.indexOf(s), 1); }); } }));
      var line = row(card.body);
      line.appendChild(ui.caption('Offset %'));
      field(line, 'Offset', String(selected), function(v) { move(selected, v ? +v : NaN); });
      button(line, 'Duplicate', function() { add(true); });
      Object.keys(stop.props).forEach(function(key) {
        if (key === easing && selected < 100) return;
        var line = row(card.body);
        line.appendChild(ui.caption(key));
        var input = field(line, key, stop.props[key], function(v) { setProp(key, v); });
        var token = /^var\(\s*(--[\w-]+)\s*\)$/.exec(stop.props[key]);
        if (token) {
          input.readOnly = true;
          var resolved = getComputedStyle(el).getPropertyValue(token[1]).trim();
          input.title = resolved;
          button(line, 'Unlink token', function() {
            var source = host.authoredSourceFor(el, token[1], '');
            var authored = source && source.value;
            if (!authored && !resolved) return invalid('Cannot read this token.');
            setProp(key, authored || resolved);
            if (!authored) notice.textContent = 'Used the computed token value.';
          });
        }
        line.appendChild(ui.iconButton('Remove ' + key, 'close', function() { setProp(key, null); }));
      });
      var addLine = row(card.body);
      var prop = field(addLine, 'Property', ''), value = field(addLine, 'Value', '');
      var suggestions = card.body.appendChild(document.createElement('datalist'));
      suggestions.id = 'keyframe-properties-' + sequence;
      ['opacity', 'transform', 'filter', 'color', 'background-color', 'clip-path'].forEach(function(p) {
        suggestions.appendChild(new Option(p, p));
      });
      prop.setAttribute('list', suggestions.id);
      button(addLine, 'Add', function() {
        var p = prop.value.trim();
        if (p.indexOf('--') !== 0) p = p.toLowerCase();
        if (p === easing && selected === 100) return invalid('The final stop has no outgoing segment.');
        if (p in stop.props) return invalid('Edit the existing property above.');
        setProp(p, value.value.trim());
      });
      if (selected === 100) return;
      card.body.appendChild(ui.caption('Outgoing easing'));
      var timing = stop.props[easing] || 'Inherit';
      var options = ['Inherit', 'ease', 'ease-in', 'ease-out', 'ease-in-out', 'linear', 'step-start', 'step-end'];
      var defaults = { 'cubic-bezier': 'cubic-bezier(0.25, 0.1, 0.25, 1)', steps: 'steps(2, end)', 'linear()': 'linear(0, 0.5 50%, 1)' };
      var match = /^cubic-bezier\((.+)\)$/i.exec(timing);
      var points = match && match[1].split(',');
      var curve = points && points.length === 4 && points.every(function(v) { return v.trim() && isFinite(+v); });
      var mode = curve ? 'cubic-bezier' : /^steps\(/.test(timing) ? 'steps' :
        /^linear\(/.test(timing) ? 'linear()' : options.indexOf(timing) >= 0 ? timing : 'Custom';
      function setTiming(v, live) { setProp(easing, v === 'Inherit' ? null : v, live); }
      var raw;
      function showRaw() {
        if (!raw) raw = field(row(card.body), easing, timing === 'Inherit' ? '' : timing, setTiming);
        return raw;
      }
      select(card.body, 'Easing', options.concat(Object.keys(defaults), 'Custom'), mode, function(v) {
        if (v === 'Custom') return showRaw().focus();
        setTiming(defaults[v] || v);
      });
      if (curve) effects.drawCurve(card.body, points.map(Number), setTiming, function(fn) { cancelDrag = fn; }, invalid);
      else if (mode !== 'Inherit') showRaw();
    }
    function render() {
      if (closed) return;
      if (host.selectedElement() !== el || !host.keyframeAllowed()) return close();
      var scroll = body.scrollTop;
      tools.textContent = body.textContent = '';
      var stops = r.value.stops, ctx = r.keyframeContext;
      if (!find(stops, selected)) selected = stops.length ? stops[0].at : null;
      if (list.length > 1) select(body, 'Animation', list, name, function(n) { open(anchor, n, effects); });
      var sharing = body.appendChild(ui.layerCard({ title: 'Used by ' + (1 + r.others.length) + (r.others.length ? ' elements' : ' element') })).body;
      sharing.appendChild(ui.caption('Ask AI to'));
      sharing.appendChild(ui.segmented(['Edit in place', 'Fork'], r.value.fork ? 'Fork' : 'Edit in place', function(v) {
        edit(function(next) { next.fork = v === 'Fork'; if (next.fork) next.applied = false; });
      }));
      if (r.value.fork) sharing.appendChild(ui.caption('New name · ' + r.forkName));
      else {
        var apply = button(sharing, 'Apply to the rule', function() { edit(function(v) { v.applied = true; }); });
        sharing.appendChild(ui.caption('Changes the live stylesheet for all matching elements.'));
        apply.disabled = !r.dirty || r.value.applied;
        if (r.value.applied) sharing.appendChild(ui.caption('Editing the shared page rule live.'));
      }
      sharing.appendChild(ui.caption([r.selector].concat(r.others).join(', '))).style.whiteSpace = 'normal';
      if (ctx.selectors.length) sharing.appendChild(ui.caption('Selectors · ' + ctx.selectors.join(', '))).style.whiteSpace = 'normal';
      var location = body.appendChild(ui.caption((ctx.count > 1 ? 'Last of ' + ctx.count + ' rules · ' : '') + ctx.label));
      location.style.whiteSpace = 'normal';
      timeline(stops);
      var line = row(body);
      button(line, '+ Add stop', function() { add(false); });
      if (stops.length) line.appendChild(ui.caption('Stop'));
      if (stops.length) select(line, 'Stop', stops.map(function(s) { return s.at + '%'; }), selected + '%', function(v) {
        selected = parseFloat(v);
        player.seek(selected);
        render();
      });
      button(line, 'Reset', function() { reset(r); }).setAttribute('data-keyframes-reset', '');
      notes(stops).forEach(function(n) { body.appendChild(ui.caption(n)).style.whiteSpace = 'normal'; });
      if (stops.length) inspector(find(stops, selected));
      body.scrollTop = scroll;
    }
    observer = new MutationObserver(function() {
      if (window.document && !el.isConnected) {
        close();
        host.keyframeNotice('The element left the page. Check queued keyframes before sending.');
      }
    });
    observer.observe(document, { childList: true, subtree: true });
    release = host.watchMenu(close, render);
    var restoreHandles = host.claimHandles(el);
    active = { close: close, record: r, render: render, show: player.show, rollback: rollback };
    pop._closeMenu = close;
    anchor.setAttribute('aria-expanded', 'true');
    render();
    panel.appendChild(pop);
    host.placeMenu(anchor, pop, panel);
    document.addEventListener('mousedown', outside, true);
    if (stack) stack.push(stackId, escape);
    else document.addEventListener('keydown', escape, true);
  }
  // Snapshot only an unambiguous, document-timeline animation. A board
  // owns a copy and never acquires the live playback or rule writer.
  function snapshot(el, name) {
    var context = lookup(name);
    if (context.count !== 1) throw Error('multiple matching keyframe definitions');
    if (!document.timeline || animation(el, name).timeline !== document.timeline) throw Error('non-document animation timeline');
    return { name:name, stops:parse(context.rule).map(function(stop) {
      var style = {};
      Object.keys(stop.props).forEach(function(prop) {
        var key = prop.replace(/-([a-z])/g, function(_, c) { return c.toUpperCase(); });
        if (prop.indexOf('--') === 0) throw Error('custom properties in animation stops');
        style[key] = stop.props[prop];
      });
      return { offset:stop.at, style:style };
    }) };
  }
  return { snapshot:snapshot, open: open, pending: pending, block: block, parse: parse, serialise: serialise,
    previewCSS: function() { return preview; },
    resetAll: function() { pending().forEach(reset); },
    dispose: function() { if (active) active.close(); records = []; } };
});
