window.__devtool_style_editor_ext_register('autorepeat', function(host) {
  'use strict';
  // Retain punctuation, whitespace and the untouched bound exactly. This
  // runs only after the parser and CSSOM round-trip checks have succeeded.
  var single = /^(repeat\(\s*)(auto-fill|auto-fit)(\s*,\s*minmax\(\s*)([^\s,()]+)(\s*,\s*)([^\s,()]+)(\s*\)\s*\))$/i;
  function emit(model, source) {
    var css = host.css.serialiseTrackList(model);
    var next = single.exec(css), raw = single.exec(source);
    if (!next || !raw) return css;
    var parsed = host.css.parseTrackList(source);
    var before = parsed && single.exec(host.css.serialiseTrackList(parsed));
    if (!before) return css;
    [2, 4, 6].forEach(function(i) {
      if (next[i] !== before[i]) raw[i] = next[i];
    });
    return raw.slice(1).join('');
  }

  function fixed(track) {
    if (track.type === 'minmax') return fixed(track.min) || fixed(track.max);
    return /^(length|percentage)$/.test(track.type);
  }

  function reason(model) {
    var seen = false;
    for (var i = 0; i < model.items.length; i++) {
      var item = model.items[i];
      if (item.kind !== 'repeat' || typeof item.count !== 'string') continue;
      if (seen) return 'Only one auto repeat is allowed per axis.';
      seen = true;
      if (item.tracks.length !== 1 || item.tracks[0].names.length || item.trailingNames.length ||
          item.tracks[0].track.type !== 'minmax')
        return 'Auto repeat requires one minmax() without internal line names or nested tracks. Edit the CSS as text.';
      var size = item.tracks[0].track;
      if (![size.min, size.max].some(function(s) { return /^(length|percentage)$/.test(s.type); }))
        return 'An auto repeat needs a fixed length or percentage for at least one minmax bound.';
    }
    if (seen && model.items.some(function(it) {
      if (it.kind === 'track') return !fixed(it.track);
      return it.tracks.some(function(t) { return !fixed(t.track); });
    })) return 'Tracks beside an auto repeat need fixed sizes. Use a length, percentage or minmax with a fixed bound.';
    return '';
  }

  function card(body, item, build, change, preview) {
    body.dataset.autoRepeat = '';
    body.appendChild(host.ui.segmented(['auto-fill', 'auto-fit'], item.count, function(mode) {
      change(mode, item.tracks[0].track);
    }));
    var size = item.tracks[0].track;
    ['min', 'max'].forEach(function(key) {
      function update(s, apply) {
        var next = { type: 'minmax', min: size.min, max: size.max };
        next[key] = s;
        apply(item.count, next);
      }
      var row = body.appendChild(document.createElement('div'));
      row.style.cssText = host.ui.row;
      row.appendChild(host.ui.caption(key));
      var field = row.appendChild(build(size[key], key === 'max', false, function(s) {
        update(s, change);
      }, 'data-grid-track-' + key));
      var input = field.querySelector('input');
      if (input) input.oninput = function() {
        var v = Number(input.value);
        if (input.value === '' || !isFinite(v) || v < 0) return preview();
        update({ type: size[key].type, unit: size[key].unit, value: v }, preview);
      };
    });
  }
  return { reason: reason, card: card, emit: emit, create: function(previous) {
    var item = host.css.parseTrackList('repeat(auto-fill, minmax(100px, 1fr))').items[0];
    if (previous) {
      item.names = previous.names;
      if (previous.off) item.off = true;
      if (previous.track.type === 'minmax') item.tracks[0].track = previous.track;
      else if (fixed(previous.track)) item.tracks[0].track.min = previous.track;
      else if (previous.track.type === 'fr') item.tracks[0].track.max = previous.track;
    }
    return item;
  } };
});
