// The sketch in words, for the agent.
window.__devtool_part('sketch/description', [
  'sketch/drawing-state', 'sketch/sketch-elements', 'sketch/snapping', 'sketch/page-room',
  'sketch/page-targets'
], function(
  drawingState, sketchElements, snapping, pageRoom, pageTargets
) {
  'use strict';

  function endpointName(x, y, arrow) {
    var t = pageTargets.endpointTarget(x, y, arrow);
    if (!t) return 'empty space';
    if (t.el) return pageTargets.shortName(t.el);
    return t.name.replace(/"([^"]*)"/, '“$1”');
  }

  function withNote(s, el) {
    return el.note ? s + ' — note: ' + pageTargets.quote(el.note, 60) : s;
  }

  // describeElement records the page target(s) on a sketch element (so they
  // travel in toJSON) and returns one readable clause for the summary.
  function describeElement(el) {
    var b = sketchElements.elementBounds(el);
    var size = Math.round(b.width) + '×' + Math.round(b.height);
    if (el.type === 'room') {
      el.target = { relation: 'move-down', selector: el.selector, name: el.name };
      var gap = Math.round(el.gap) + 'px';
      return 'make room: move ' + el.name + ' down ' + gap + '; the new content drawn in the ' + gap + ' gap above it goes there';
    }
    if (el.type === 'arrow' || el.type === 'line') {
      var from = pageTargets.endpointTarget(el.x, el.y, el);
      var to = pageTargets.endpointTarget(el.x + el.width, el.y + el.height, el);
      el.from = from && from.el ? pageTargets.targetRef(from.el, 'tail') : (from ? { relation: 'tail', name: from.name } : null);
      el.to = to && to.el ? pageTargets.targetRef(to.el, 'head') : (to ? { relation: 'head', name: to.name } : null);
      var clause = el.type + ' from ' + (from ? from.name : 'empty space') + ' to ' + (to ? to.name : 'empty space');
      // A note the arrow starts from is already named as its tail.
      var tailNote = from && from.sketch && from.sketch.type === 'text' && from.sketch.noteOf === el.id;
      return tailNote ? clause : withNote(clause, el);
    }
    var room = el.type === 'arrow' || el.type === 'line' ? null : pageRoom.roomAround(b);
    if (room) {
      el.target = { relation: 'new-space', selector: room.selector, name: room.name };
      if (el.type === 'text') return 'note ' + pageTargets.quote(el.text, 60) + ' in the new space above ' + room.name;
      var rk = pageTargets.shapeKind(el);
      if (el.text && (el.type === 'note' || el.type === 'button' || el.type === 'input')) rk += ' ' + pageTargets.quote(el.text, 40);
      if (el.label) rk += ' ' + pageTargets.quote(el.label, 40);
      return withNote(rk + ' ' + size + ' in the new space above ' + room.name, el);
    }
    if (el.type === 'text') {
      var over = pageTargets.pointTarget(b.x + Math.min(b.width, 40) / 2, b.y + b.height / 2);
      if (over && pageTargets.isHuge(over)) over = null;
      el.target = pageTargets.targetRef(over, 'over');
      return 'note ' + pageTargets.quote(el.text, 60) + (over ? ' over ' + pageTargets.targetName(over) : '');
    }
    if (el.type === 'marker') {
      var pin = pageTargets.pointTarget(el.x, el.y + 2);
      el.target = pageTargets.targetRef(pin, 'on');
      return withNote('pin ' + el.text + (pin ? ' on ' + pageTargets.targetName(pin) : ''), el);
    }
    var kind = pageTargets.shapeKind(el);
    if (el.text && (el.type === 'note' || el.type === 'button' || el.type === 'input')) kind += ' ' + pageTargets.quote(el.text, 40);
    if (el.label) kind += ' ' + pageTargets.quote(el.label, 40);
    var t = pageTargets.boxTarget(b);
    if (t.around) {
      el.target = pageTargets.targetRef(t.around, 'around');
      return withNote(kind + ' around ' + pageTargets.targetName(t.around), el);
    }
    var parts = [kind + ' ' + size];
    // The element that holds the shape names it before any neighbour: a
    // shape drawn in an empty panel is "inside Goals", not "left of" the
    // panel beside it.
    var holder = pageTargets.containerOf([b]);
    var n = holder ? null : pageTargets.neighbourOf(b);
    if (holder) {
      el.container = pageTargets.containerRef(holder);
      el.target = el.container;
      parts.push('inside ' + el.container.name);
    } else if (n) {
      el.target = pageTargets.targetRef(n.el, n.relation);
      parts.push(n.relation + ' ' + pageTargets.targetName(n.el));
    } else if (t.inside && !pageTargets.isHuge(t.inside)) {
      el.target = pageTargets.targetRef(t.inside, 'inside');
      parts.push('inside ' + pageTargets.targetName(t.inside));
    } else if (t.above) {
      el.target = pageTargets.targetRef(t.above, 'below');
      parts.push('below ' + pageTargets.targetName(t.above));
    } else {
      el.target = null;
      parts.push('on empty page');
    }
    return withNote(parts.join(' '), el);
  }

  // rowGroups: sketch boxes in empty space that share a top (±10px) and a
  // height (±12px) — a row the user is wireframing.
  function rowGroups(boxes) {
    var sorted = boxes.slice().sort(function(a, b) { return sketchElements.elementBounds(a).x - sketchElements.elementBounds(b).x; });
    var groups = [];
    sorted.forEach(function(el) {
      var b = sketchElements.elementBounds(el);
      for (var i = 0; i < groups.length; i++) {
        var g = groups[i][0], gb = sketchElements.elementBounds(g);
        if (Math.abs(gb.y - b.y) <= 10 && Math.abs(gb.height - b.height) <= 12) { groups[i].push(el); return; }
      }
      groups.push([el]);
    });
    return groups.filter(function(g) { return g.length >= 2; });
  }

  // alignedColumns: a page element whose children line up with every box
  // in the row (left edges within 8px), e.g. "div.cards".
  function alignedColumns(row) {
    var rects = drawingState.sketchState.snapCache || snapping.collectPageRects();
    var parent = null;
    for (var i = 0; i < row.length; i++) {
      var b = sketchElements.elementBounds(row[i]);
      var match = null;
      for (var j = 0; j < rects.length; j++) {
        var r = rects[j];
        if (Math.abs(r.left - b.x) <= 8 && Math.abs(r.width - b.width) <= 16 && r.el.parentElement) { match = r; break; }
      }
      if (!match) return null;
      if (parent && parent !== match.el.parentElement) return null;
      parent = match.el.parentElement;
    }
    return parent && pageTargets.isNamed(parent) ? parent : null;
  }

  function describeRow(row) {
    var bs = row.map(sketchElements.elementBounds);
    var w0 = bs[0].width, h0 = bs[0].height;
    var equal = bs.every(function(b) { return Math.abs(b.width - w0) <= 6 && Math.abs(b.height - h0) <= 6; });
    var gaps = [];
    for (var i = 1; i < bs.length; i++) gaps.push(Math.round(bs[i].x - (bs[i - 1].x + bs[i - 1].width)));
    var gapText = gaps.every(function(g) { return Math.abs(g - gaps[0]) <= 3; }) ? gaps[0] + 'px gaps' : 'gaps ' + gaps.join('/') + 'px';
    var all = { x: bs[0].x, y: Math.min.apply(null, bs.map(function(b) { return b.y; })), width: 0, height: h0 };
    all.width = bs[bs.length - 1].x + bs[bs.length - 1].width - all.x;
    var g = pageTargets.groupNoun(row);
    var s = 'row of ' + row.length + (equal ? ' equal ' : ' ') + g.noun + ' (' + (g.mix ? g.mix + ', ' : '') +
      (equal ? Math.round(w0) + '×' + Math.round(h0) + ', ' : '') + gapText + ')';
    // A row that sits wholly inside one page element is "inside" it; only a
    // row with no holder smaller than the page frame is placed by neighbour.
    var room = pageRoom.roomAround(all);
    var holder = room ? null : pageTargets.containerOf(bs);
    var cref = holder ? pageTargets.containerRef(holder) : null;
    var n = holder || room ? null : pageTargets.neighbourOf(all);
    if (room) {
      cref = { relation: 'new-space', selector: room.selector, name: room.name };
      s += ' in the new space above ' + room.name;
    } else if (cref) s += ' inside ' + cref.name;
    else if (n) s += ' ' + n.relation + ' ' + pageTargets.targetName(n.el);
    var cols = alignedColumns(row);
    if (cols) s += ', aligned to ' + pageTargets.targetName(cols).replace(/ ".*"$/, '') + ' columns';
    var labels = row.map(function(el) { return el.label; }).filter(Boolean);
    if (labels.length) s += ' — labels: ' + labels.map(function(l) { return pageTargets.cleanText(l, 24); }).join(', ');
    var notes = row.map(function(el) { return el.note; }).filter(Boolean);
    if (notes.length) s += ' — note: ' + pageTargets.quote(notes.join(' '), 60);
    row.forEach(function(el) {
      el.row = { size: row.length, index: row.indexOf(el) };
      if (cref) { el.container = cref; el.target = cref; } else if (n) el.target = pageTargets.targetRef(n.el, n.relation);
    });
    return s;
  }

  // describeSketch annotates every element with its page target and returns
  // {items, summary, labels}: the ordered clauses and the digest the agent
  // reads beside the image ("4 shapes: 1) row of 3 equal boxes … — labels:
  // Paid, Pending, Invoiced; 2) …"). Labels are folded into their boxes, a
  // row of empty-space boxes is one clause, and page text keeps its case.
  function describeSketch() {
    var own = !drawingState.sketchState.snapCache;
    if (own) drawingState.sketchState.snapCache = snapping.collectPageRects();
    var items = [];
    try {
      pageTargets.bindLabels();
      // A moved section comes first: the shapes drawn in its gap refer to it.
      var els = drawingState.sketchState.elements.filter(function(el) { return el.type === 'room'; })
        .concat(drawingState.sketchState.elements.filter(function(el) { return el.type !== 'room'; }));
      els.forEach(function(el) { delete el.container; });
      var free = els.filter(function(el) {
        if (el.type !== 'rectangle' && el.type !== 'ellipse') return false;
        try { return !pageTargets.boxTarget(sketchElements.elementBounds(el)).around; } catch (e) { return false; }
      });
      var rows = rowGroups(free);
      var inRow = {};
      rows.forEach(function(r, i) { r.forEach(function(el) { inRow[el.id] = i; }); });
      var rowDone = {};
      els.forEach(function(el) {
        if (el.labelOf || el.noteOf) return; // folded into its shape
        if (inRow[el.id] !== undefined) {
          var ri = inRow[el.id];
          if (rowDone[ri]) return;
          rowDone[ri] = true;
          try { items.push(describeRow(rows[ri])); } catch (e) { items.push('row of ' + rows[ri].length + ' ' + pageTargets.groupNoun(rows[ri]).noun); }
          return;
        }
        try { items.push(describeElement(el)); } catch (e) { items.push(pageTargets.shapeKind(el)); }
      });
    } finally {
      if (own) drawingState.sketchState.snapCache = null;
    }
    var n = drawingState.sketchState.elements.length;
    var head = n + (n === 1 ? ' shape' : ' shapes');
    var out = (drawingState.sketchState.blankPage ? pageRoom.blankPageSentence() + ' ' : '') + head + ': ';
    var shown = 0;
    for (var i = 0; i < items.length; i++) {
      var clause = (i + 1) + ') ' + items[i];
      if (shown > 0 && out.length + clause.length > 900) break;
      out += (shown > 0 ? '; ' : '') + clause;
      shown++;
    }
    if (shown < items.length) out += '; +' + (items.length - shown) + ' more';
    var labels = [];
    drawingState.sketchState.elements.forEach(function(el) {
      if (el.type === 'text' && el.text) labels.push(pageTargets.cleanText(el.text, 32));
    });
    return { items: items, summary: out, labels: labels };
  }

  return {
    endpointName: endpointName,
    describeSketch: describeSketch
  };
});
