window.__devtool_style_editor_ext_register('keyframes', function(host) {
  'use strict';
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
  function lookup(name) {
    var matches = [];
    function visit(rules) {
      Array.prototype.forEach.call(rules, function(rule) {
        if (rule.media && rule.media.mediaText && window.matchMedia && !matchMedia(rule.media.mediaText).matches) return;
        if (rule.type === 12 && window.CSS && !CSS.supports(rule.conditionText)) return;
        if (rule.type === 7) {
          if (rule.name === name) matches.push(rule);
        } else if (rule.styleSheet) {
          visit(rule.styleSheet.cssRules);
        } else if (rule.cssRules && rule.cssRules.length) {
          visit(rule.cssRules);
        }
      });
    }
    host.sheets().forEach(function(sheet) {
      if (sheet.disabled || (sheet.media && sheet.media.mediaText && window.matchMedia && !matchMedia(sheet.media.mediaText).matches)) return;
      try { visit(sheet.cssRules); }
      catch (err) { throw Error('A stylesheet is unreadable or cross-origin. Cannot verify the winning rule.'); }
    });
    if (!matches.length) throw Error('No readable @keyframes ' + name + ' rule.');
    if (matches.length !== 1) throw Error('multiple matching keyframe definitions');
    return matches[0];
  }
  function animation(el, name) {
    var list = el.getAnimations ? el.getAnimations().filter(function(a) {
      return a.animationName === name && a.effect && !a.effect.pseudoElement;
    }) : [];
    if (list.length !== 1) throw Error('Cannot identify a single live animation for ' + name + '.');
    return list[0];
  }
  // Snapshot only an unambiguous, document-timeline animation. A board
  // owns a copy and never acquires the live playback or rule writer.
  function snapshot(el, name) {
    var rule = lookup(name);
    if (!document.timeline || animation(el, name).timeline !== document.timeline) throw Error('non-document animation timeline');
    return { name:name, stops:parse(rule).map(function(stop) {
      var style = {};
      Object.keys(stop.props).forEach(function(prop) {
        var key = prop.replace(/-([a-z])/g, function(_, c) { return c.toUpperCase(); });
        if (prop.indexOf('--') === 0) throw Error('custom properties in animation stops');
        style[key] = stop.props[prop];
      });
      return { offset:stop.at, style:style };
    }) };
  }
  return { snapshot: snapshot };
});
