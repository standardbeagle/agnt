// Style edits as the text the agent reads. internal/agentmsg/format.go writes the same text.
window.__devtool_part('indicator/style-edit-text', [], function() {
  'use strict';

  function quoteStyleText(text) {
    return '"' + String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }

  function truncateStyleElementText(text, maxRunes) {
    var s = String(text || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    var chars = Array.from ? Array.from(s) : s.split('');
    if (chars.length <= maxRunes) return s;
    return chars.slice(0, maxRunes).join('') + '\u2026';
  }

  function describeStyleElementTag(el) {
    var tag = '<' + (el.tag || '');
    if (el.id) tag += ' id="' + el.id + '"';
    if (el.classes && el.classes.length) tag += ' class="' + el.classes.join(' ') + '"';
    tag += '>';
    if (el.text) tag += ' ' + quoteStyleText(el.text);
    return tag;
  }

  function describeGroupedStyleElementJS(el) {
    var copy = {
      selector: el.selector || '',
      tag: el.tag || '',
      id: el.id || '',
      classes: el.classes || [],
      text: el.text ? truncateStyleElementText(el.text, 40) : ''
    };
    var tag = describeStyleElementTag(copy);
    if (copy.selector) return copy.selector + ' ' + tag;
    return tag;
  }

  function narrowOnlyNoteJS(changes) {
    var list = changes || [];
    var seenAt = 0;
    for (var i = 0; i < list.length; i++) {
      var sc = list[i] || {};
      var scope = String(sc.scope || '');
      var m = /max-width\s*:\s*(\d+(?:\.\d+)?)\s*px/i.exec(scope);
      if (m) return 'only on the page below ' + (Math.floor(parseFloat(m[1])) + 1) + 'px';
      m = /\(\s*width\s*<=\s*(\d+(?:\.\d+)?)\s*px\s*\)/i.exec(scope);
      if (m) return 'only on the page below ' + (Math.floor(parseFloat(m[1])) + 1) + 'px';
      m = /\(\s*width\s*<\s*(\d+(?:\.\d+)?)\s*px\s*\)/i.exec(scope);
      if (m) return 'only on the page below ' + Math.round(parseFloat(m[1])) + 'px';
      if (!seenAt && typeof sc.seenAt === 'number' && sc.seenAt > 0) seenAt = Math.round(sc.seenAt);
    }
    if (seenAt > 0) return 'only on the page at ' + seenAt + 'px';
    return 'only on the page at narrow width';
  }

  var styleRuleLocation = window.__devtool_style_descriptions.location;

  function classSelector(name) {
    if (window.CSS && CSS.escape) return '.' + CSS.escape(name);
    return '.' + name.replace(/[\0-\x1f\x7f]|^-?[0-9]|^-$|[^\w\u0080-\uffff-]/g, function(c) {
      if (c === '\0') return '\ufffd';
      if (/[\x01-\x1f\x7f0-9]/.test(c)) return c.slice(0, -1) + '\\' + c.charCodeAt(c.length - 1).toString(16) + ' ';
      return '\\' + c;
    });
  }

  function sourceLine(ch, count) {
    var m = ch.sourceMap;
    var prefix = '    source: ';
    if (m.kind === 'unmapped') return prefix + 'unmapped: ' + m.reason;
    if (m.kind === 'class-swap' || m.kind === 'class-add') {
      var swap = m.kind === 'class-swap';
      var target = swap ? m.to : m.add;
      var on = count > 1 ? 'these ' + count + ' elements' : 'this element';
      var action = swap ? 'swap class ' + m.from + ' → ' + target : 'add class ' + target;
      if (swap && (m.classes || []).indexOf(target) >= 0) action = 'remove class ' + m.from + ' and keep ' + target;
      return prefix + action +
        ' on ' + on + ' (' + (m.framework === 'tailwind' ? 'Tailwind ' : '') + 'utility; ' + classSelector(target) +
        ' sets ' + ch.property + ': ' + m.value + '). Edit the class in the markup, not the stylesheet';
    }
    if (m.nestedLine) return prefix + m.file + ':' + m.line +
      ' — nested rule written as `' + m.nestedLine.trim() + '` inside its parent';
    return prefix + (m.selector || 'selector not in the map') + ' in ' + m.file + ':' + m.line + ':' + m.column +
      (m.kind === 'module' ? ' (CSS module; generated class ' + m.generated + ')' : '') +
      ", from the stylesheet's source map";
  }

  function winningDeclaration(loss) {
    return loss.selector === 'inline style' ? loss.selector : 'the rule with selector ' + loss.selector + ' in ' + loss.sheet;
  }

  function appendChangeNotes(lines, sc) {
    var losses = sc.overriddenBy || [];
    losses.forEach(function(loss) {
      if (loss.selector === 'unknown rule') {
        lines.push('    unverified on: ' + loss.element + ' (could not confirm which declaration wins)');
        return;
      }
      lines.push('    not applied on: ' + loss.element + ' (' + winningDeclaration(loss) + ' wins)');
    });
    if (sc.overriddenCount > losses.length) lines.push('    not applied on: ' + (sc.overriddenCount - losses.length) + ' more');
    appendToken(lines, sc.token);
    appendGridAreas(lines, sc);
    if (sc.property === 'mask-image' && sc.current !== 'none') lines.push('    mask: pointer hits are unchanged');
    if (sc.threeDNote) lines.push('    3d: ' + sc.threeDNote.replace('; added perspective:', '. Also add perspective:'));
    if (sc.tracksNote) {
      lines.push((/^grid-(column|row|area)$/.test(sc.property) ? '    parent grid: ' : '    tracks: ') + sc.tracksNote);
    }
    if (sc.layersOff && sc.layersOff.length) {
      for (var loi = 0; loi < sc.layersOff.length; loi++) {
        if (sc.layersOff[loi] && sc.layersOff[loi].css) {
          lines.push('    layers: off: ' + sc.layersOff[loi].css + ' (the user turned it off; remove it from the rule)');
        }
      }
    }
    if (sc.fontNote) {
      lines.push('    font: ' + sc.fontNote);
    }
  }

  function appendToken(lines, token) {
    if (!token) return;
    var prefix = '    token: the new value equals ';
    if (typeof token === 'string') {
      lines.push(prefix + 'var(' + token + '). Prefer the token if that link is intended.');
    } else if (token.names && token.names.length > 1) {
      var vars = token.names.map(function(name, i) {
        var site = token.definitions && token.definitions[i];
        return 'var(' + name + ')' + (site ? ' (' + site.value + ', ' + site.selector +
          (site.sheet ? ' in ' + site.sheet : '') + (site.evidence ? ', ' + site.evidence : '') + ')' : '');
      });
      var total = token.count > vars.length ? ' (' + token.count + ' tokens with this value)' : '';
      var last = vars.pop();
      lines.push(prefix + vars.join(', ') + ' and ' + last + total + '. No unique token is supported by the evidence. Keep the edited value.');
    }
  }

  function appendGridAreas(lines, change) {
    if (change.property !== 'grid-template-areas') return;
    var css = change.current || '';
    var rows = css.match(/"[^"]*"|'[^']*'/g);
    if (!rows || css.replace(/"[^"]*"|'[^']*'/g, '').trim()) return;
    var cells = rows[0].slice(1, -1).match(/\.+|[^.\s]+/g);
    if (cells) lines.push('    areas: ' + rows.join(' / ') + ' (' + rows.length + ' rows × ' + cells.length + ' columns)');
  }

  function widthLines(lines) {
    var seen = Object.create(null);
    return function(ch) {
      var condition = (ch.scope || '').split(' · ')[0];
      if (ch.widths && !seen[condition]) {
        seen[condition] = true;
        lines.push('    widths: ' + ch.widths);
      }
      if (ch.overriddenAt) {
        var prefix = ch.hiddenBase ? '    hidden: base value overridden ' : '    overridden at: ';
        lines.push(prefix + ch.overriddenAt);
      }
      if (ch.seenAt > 0) lines.push('    seen at: ' + Math.round(ch.seenAt) + 'px in responsive mode');
    };
  }

  function appendProvenance(lines, data, includeTokens) {
    var api = window.__devtool_provenance;
    if (!api) return;
    var markup = api.formatMarkupLine(data.markup);
    if (markup) lines.push('  ' + markup);
    else if (data.markup && data.markup.file && data.markup.file.reason === 'proxy has no project directory') {
      lines.push('  markup: ' + data.markup.file.reason);
    }
    if (includeTokens) {
      if (data.tokenLookupError) lines.push('  tokens: not checked — ' + data.tokenLookupError);
      api.formatTokenLines(data.tokens).forEach(function(line) { lines.push('  ' + line); });
    }
  }

  // formatStyleEditBlock formats a style-edit attachment identically to
  // internal/agentmsg/format.go's formatStyleEditAttachment (invariant I4).
  function formatStyleEditBlock(data) {
    var d = data || {};
    var lines = [];
    lines.push('style-edit: ' + (d.selector || ''));
    if (d.elementGone && d.elements && d.elements.length > 1) {
      lines.push('  note: at least one element left the page after these edits. Use the selectors and elements below.');
    } else if (d.elementGone) {
      lines.push('  note: the element left the page after these edits (a navigation or re-render); find it by the selector and element below');
    }
    if (d.narrowOnly) {
      lines.push('  note: ' + narrowOnlyNoteJS(d.changes));
    }
    if (d.elements && d.elements.length > 0) {
      var selCount = d.selection && typeof d.selection.selected === 'number' ? d.selection.selected : 0;
      if (selCount > d.elements.length) {
        lines.push('  elements (' + d.elements.length + ' of ' + selCount + ' selected):');
      } else {
        lines.push('  elements (' + d.elements.length + '):');
      }
      for (var ei = 0; ei < d.elements.length; ei++) {
        lines.push('    ' + describeGroupedStyleElementJS(d.elements[ei]));
      }
    } else if (d.element && d.element.tag) {
      lines.push('  element: ' + describeStyleElementTag(d.element));
    }
    appendProvenance(lines, d);
    var widths = widthLines(lines);
    var n = d.elements && d.elements.length || 1;
    var subject = n > 1 ? 'these ' + n + ' elements' : 'this element';
    var seChanges = d.changes || [];
    var baseChanges = Object.create(null);
    seChanges.forEach(function(ch, i) {
      if (ch.kind !== 'revert' && (!ch.scope || ch.scope === 'inline')) baseChanges[ch.property] = i;
    });
    for (var sci = 0; sci < seChanges.length; sci++) {
      var sc = seChanges[sci];
      var scope = sc.scope || 'inline';
      var how = sc.resize === 'move' ? ', moved with the drag handle' : (sc.resize ? ', resized with the handles' : '');
      var suffix = ' (' + (scope === 'inline' ? 'base style' : scope) + ')';
      if (sc.kind === 'revert') suffix += ' — revert the earlier change';
      var src = sc.source;
      var parts = scope.split(' · ');
      var authored = sc.kind !== 'revert' && src && !src.base && !src.via &&
        (!src.media || src.media === parts[0]) && (!src.container || src.container === parts[0]) && src.value;
      var old = authored || sc.original;
      var label = !authored && sc.kind !== 'revert' && old && !sc.matchesSource ? ' (computed)' : '';
      var revert = sc.kind === 'revert' ? window.__devtool_style_descriptions.revert(sc, subject) : null;
      var current = revert ? revert.current : sc.current;
      lines.push('  ' + sc.property + ': ' + old + label + ' \u2192 ' + current + suffix + how);
      var rendered = sc.rendered || sc.original;
      if (!sc.matchesSource && rendered && rendered !== old) lines.push('    now: ' + rendered + ' (computed)' + (sc.renderedAt ? ' at ' + sc.renderedAt : ''));
      if (sc.resize === 'resize' && sc.box) lines.push('    box: ' + sc.box);
      if (sc.fixedNote) {
        lines.push('    ' + sc.fixedNote);
      }
      if (sc.resize === 'move' && sc.property === 'transform' && n > 1) {
        lines.push('    move: the offset is how far the user dragged each element. Place them in the layout (margin, inset, grid or flex placement) unless this design positions with transforms');
      } else if (sc.resize === 'move' && sc.property === 'transform') {
        lines.push('    move: the offset is how far the user dragged the element from where it started. Place it in the layout (margin, inset, grid or flex placement) unless this design positions with transforms');
      }
      var mapping = sc.sourceMap;
      var classEdit = mapping && (mapping.kind === 'class-swap' || mapping.kind === 'class-add');
      if (sc.kind === 'revert') {
        var guidance = revert.guidance;
        if (guidance) {
          lines.push('    rule: ' + guidance);
          continue;
        }
      } else if (classEdit && scope !== 'inline') {
        var target = mapping.kind === 'class-add' ? mapping.add : mapping.to;
        var variant = target.slice(0, target.lastIndexOf(':') + 1);
        lines.push('    applies: only ' + scope + ' — the ' + (variant ? variant + ' ' : '') + 'variant class covers it');
      } else if (parts[1] && parts[0].charAt(0) === '@' && parts[1].charAt(0) === ':') {
        lines.push('    applies: write it in a ' + parts[1] + ' rule inside ' + parts[0] + ' for ' + subject);
      } else if (/::(?:before|after)$/.test(scope)) {
        lines.push('    applies: only the ' + scope + ' pseudo-element; write it in a ' + scope + ' rule for ' + subject);
      } else if (scope.indexOf('@container ') === 0) {
        lines.push('    applies: only inside ' + scope + '; write it in a @container rule for ' + subject);
      } else if (scope !== 'inline' && String(sc.property || '').indexOf('--') !== 0) {
        var baseIndex = baseChanges[sc.property];
        var instruction = baseIndex == null ? 'leaving the base rule alone' :
          'in addition to the base change ' + (baseIndex < sci ? 'above' : 'below');
        lines.push('    applies: only ' + scope + '; write it in a ' + scope + ' rule for ' + subject + ', ' + instruction);
      }
      appendChangeNotes(lines, sc);
      widths(sc);
      if (sc.overridesRuleSelector) {
        lines.push('    note: ' + subject + (n > 1 ? ' also override' : ' also overrides') + ' the rule edit for ' + sc.overridesRuleSelector + ' below');
      }
      var sourceAction = classEdit || (typeof sc.token === 'string' && sc.token);
      if (src && src.selector) {
        if (src.base && !sourceAction) lines.push('    rule: no declaration identified for this exact scope; add one for ' + subject);
        lines.push((src.base ? '    base: ' : '    rule: ') + styleRuleLocation(src) +
          ' sets ' + (src.via || sc.property) + ': ' + src.value +
          (src.important ? ' !important' : '') +
          (src.via ? ' (' + sc.property + ' is set through the ' + src.via + ' shorthand)' : ''));
      } else if (src && src.unreadable > 0) {
        var hrefs = src.unreadableHrefs || [];
        hrefs.forEach(function(href) { lines.push('    rule: ' + href + ' — unverified (sheet not readable)'); });
        if (!hrefs.length) lines.push('    rule: unverified (unreadable stylesheets: ' + src.unreadable + ')');
        if (revert) lines.push('    Restore the previous value where you made the change, or remove the declaration if you added it.');
      } else if (!sourceAction) {
        lines.push('    rule: no declaration identified for this exact scope; add one for ' + subject);
      }
      if (mapping && !(src && src.none && !src.selector && !src.unreadable &&
          mapping.kind === 'unmapped' && mapping.reason === 'no generated utility sets ' + sc.property + ': ' + sc.current)) {
        lines.push(sourceLine(sc, n));
      }
      if (!classEdit && sc.source && sc.source.selector) {
        var others = sc.source.shared + 1 - n;
        if (others > 0) {
          lines.push('    shared: that rule also matches ' + others + (others === 1 ? ' other element' : ' other elements') +
            (sc.hiddenBase ? '. Keep the base change limited to ' + subject + '. It will stay hidden while the breakpoint rules win.' :
              '. Give only ' + subject + ' a separate class or rule.'));
        }
      }
    }
    if (d.reactProps && d.reactProps.component) {
      lines.push('  component: ' + d.reactProps.component + (d.reactProps.source ? ' (' + d.reactProps.source + ')' : ''));
    }
    if (d.screenshots) {
      if (d.screenshots.before && !/^ctx_/.test(d.screenshots.before)) lines.push('  before: ' + d.screenshots.before);
      if (d.screenshots.after && !/^ctx_/.test(d.screenshots.after)) lines.push('  after: ' + d.screenshots.after);
    }
    return lines.join('\n');
  }

  // formatStyleRuleEditBlock formats a style-rule-edit attachment identically
  // to internal/agentmsg/format.go's formatStyleRuleEditAttachment (invariant I4).
  function formatStyleRuleEditBlock(data) {
    var d = data || {};
    var lines = [];
    var selector = d.selector || '';
    var matches = typeof d.matches === 'number' ? Math.round(d.matches) : 0;
    var elemWord = matches === 1 ? 'element' : 'elements';
    var widths = widthLines(lines);
    if (d.type === 'style-new-rule') {
      lines.push('style-new-rule: ' + selector + ' (matches ' + matches + ' ' + elemWord + '; the user chose this selector)');
    } else {
      var reach = (d.changes || []).some(function(ch) { return typeof ch.verifiedCount === 'number'; }) ?
        '' : 'matches ' + matches + ' ' + elemWord + '; ';
      lines.push('style-rule-edit: ' + selector + ' (' + reach + 'the user chose to change the rule)');
    }
    appendProvenance(lines, d);
    if (d.unreadable > 0) {
      lines.push('  note: ' + d.unreadable + ' cross-origin stylesheet' + (d.unreadable === 1 ? '' : 's') +
        ' could not be read. Their declarations are unverified.');
    }
    if (d.type === 'style-new-rule') {
      if (d.scope) lines.push('  scope: ' + d.scope);
      (d.declarations || []).forEach(function(ch) { lines.push('  add: ' + ch.property + ': ' + ch.current); appendChangeNotes(lines, ch); widths(ch); });
      lines.push('  place: ' + d.placement);
    } else {
      if (d.scope) {
        var kind = d.scope.indexOf(' · :') >= 0 ? 'combination' : d.scope.indexOf('::') === 0 ? 'pseudo-element' : d.scope.charAt(0) === ':' ? 'state' : 'condition';
        lines.push('  scope: ' + d.scope + '; this edits the rule for that ' + kind + ' only, not the base rule');
      }
      if (d.source && d.source.selector) {
        var topWhere = styleRuleLocation(d.source);
        lines.push('  rule: ' + topWhere);
      }
    }
    if (d.members && d.members.length > 0) {
      lines.push('  ' + (d.type === 'style-new-rule' ? 'matches' : 'selected') + ' (' + d.members.length + '):');
      for (var mi = 0; mi < d.members.length; mi++) {
        lines.push('    ' + describeGroupedStyleElementJS(d.members[mi]));
      }
    }
    var changes = d.changes || [];
    for (var ci = 0; ci < changes.length; ci++) {
      var sc = changes[ci];
      lines.push('  ' + sc.property + ': ' + sc.original + ' \u2192 ' + sc.current);
      if (typeof sc.verifiedCount === 'number') {
        var losses = sc.overriddenBy || [], checked = sc.verifiedCount + (sc.overriddenCount || 0);
        lines.push('    reach: ' + matches + ' ' + elemWord, '    checked: ' + checked, '    confirmed: ' + sc.verifiedCount);
        losses.forEach(function(loss) {
          lines.push(loss.selector === 'unknown rule' ?
            '    unverified on: ' + loss.element + ' (could not confirm which declaration wins)' :
            '    overridden on: ' + loss.element + ' (' + winningDeclaration(loss) + ' wins)');
        });
        if (sc.overriddenCount > losses.length) lines.push('    more unconfirmed: ' + (sc.overriddenCount - losses.length));
        if (matches > checked) lines.push('    unchecked: ' + (matches - checked));
        sc = Object.assign({}, sc, { overriddenBy: [], overriddenCount: 0 });
      }
      widths(sc);
      appendChangeNotes(lines, sc);
      if (sc.source && sc.source.selector) {
        var where = styleRuleLocation(sc.source);
        if (sc.source.value) {
          lines.push('    rule: ' + where +
            ' sets ' + (sc.source.via || sc.property) + ': ' + sc.source.value +
            (sc.source.important ? ' !important' : '') +
            (sc.source.via ? ' (' + sc.property + ' is set through the ' + sc.source.via + ' shorthand)' : ''));
        } else {
          lines.push('    rule: ' + where + ' (added ' + sc.property + ')');
        }
      }
      if (sc.sourceMap) lines.push(sourceLine(sc));
    }
    return lines.join('\n');
  }

  return {
    appendProvenance: appendProvenance,
    formatStyleEditBlock: formatStyleEditBlock,
    formatStyleRuleEditBlock: formatStyleRuleEditBlock
  };
});
