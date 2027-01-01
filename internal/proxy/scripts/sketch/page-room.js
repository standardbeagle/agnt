// Making room in the page for a drawing, and the blank page.
window.__devtool_part('sketch/page-room', [
  'sketch/ink-colors', 'sketch/drawing-state', 'sketch/text-font', 'sketch/sketch-elements',
  'sketch/dock', 'sketch/hints', 'sketch/snapping', 'sketch/history', 'sketch/painting',
  'sketch/page-targets'
], function(
  inkColors, drawingState, textFont, sketchElements, dock, hints, snapping, history, painting,
  pageTargets
) {
  'use strict';

    //
  // Both change the live page while sketch is open, and only then. agnt sets
  // inline styles on the page's own elements, keeping what was there, and
  // puts them back when the room is undone, erased or cleared, when the
  // blank page is switched off, and when sketch closes. The page's source
  // never changes: the AI reads the intent in the sketch summary.

  var ROOM_MIN = 12, ROOM_MAX = 2400;
  var preview = { rooms: [], blank: null };

  function hasPreview() { return preview.rooms.length > 0 || !!preview.blank; }

  // sectionAt: the page section a Make room drag moves. From the element
  // under the pointer it walks up to the first section-like block (section,
  // article, aside, header, footer, form, figure, or a child of main or the
  // body). main and the body never move, and a pinned element (fixed,
  // sticky, absolute) is refused: moving it opens no space. Returns {el} or
  // {error} with the reason for the hint.
  function sectionAt(x, y) {
    var hits = pageTargets.pageElementsAt(x, y);
    for (var cur = hits[0]; cur && cur.nodeType === 1; cur = cur.parentElement) {
      var tag = cur.tagName.toLowerCase();
      if (tag === 'html' || tag === 'body' || tag === 'main' || cur.getAttribute('role') === 'main') break;
      var parent = cur.parentElement;
      var ptag = parent ? parent.tagName.toLowerCase() : '';
      var sectionLike = /^(section|article|aside|header|footer|form|figure)$/.test(tag) ||
        ptag === 'body' || ptag === 'main' || (parent && parent.getAttribute('role') === 'main');
      if (!sectionLike) continue;
      var position = '';
      try { position = getComputedStyle(cur).position; } catch (e) { position = ''; }
      if (position === 'fixed' || position === 'sticky' || position === 'absolute') {
        return { error: pageTargets.shortName(cur) + ' is pinned (position: ' + position + '), so moving it opens no space' };
      }
      return { el: cur };
    }
    return { error: 'No page section under the pointer to move' };
  }

  function roomEntry(el) {
    for (var i = 0; i < preview.rooms.length; i++) if (preview.rooms[i].el === el) return preview.rooms[i];
    var base = 0;
    try { base = parseFloat(getComputedStyle(el).marginTop) || 0; } catch (e) { base = 0; }
    var entry = { el: el, value: el.style.getPropertyValue('margin-top'), priority: el.style.getPropertyPriority('margin-top'), base: base, extra: 0 };
    preview.rooms.push(entry);
    return entry;
  }

  function setRoom(el, gap) {
    var entry = roomEntry(el);
    el.style.setProperty('margin-top', Math.round(entry.base + gap + entry.extra) + 'px', 'important');
    return entry;
  }

  function restoreRoom(entry) {
    if (entry.value) entry.el.style.setProperty('margin-top', entry.value, entry.priority);
    else entry.el.style.removeProperty('margin-top');
  }

  function roomTarget(r) {
    var el = null;
    try { el = r.selector ? document.querySelector(r.selector) : null; } catch (e) { el = null; }
    return el && !pageTargets.isOwnNode(el) ? el : null;
  }

  // applyRooms makes the page match the room shapes in the drawing: every
  // room's section is moved down by its gap, and a section whose room is
  // gone gets its own margin back. A section that is no longer on the page
  // is named in the hint, never skipped quietly.
  function applyRooms() {
    var want = [], missing = [];
    drawingState.sketchState.elements.forEach(function(r) {
      if (r.type !== 'room') return;
      var el = roomTarget(r);
      if (!el) { missing.push(r.name); return; }
      want.push(el);
      setRoom(el, r.gap);
    });
    preview.rooms = preview.rooms.filter(function(entry) {
      if (want.indexOf(entry.el) !== -1) return true;
      restoreRoom(entry);
      return false;
    });
    if (missing.length && drawingState.sketchState.isActive) {
      hints.flashHint([[null, 'Cannot find ' + missing.join(', ') + ' on the page now, so it is not moved']], 3600, 'warning');
    }
  }

  function beginRoomDrag(pos) {
    var found = sectionAt(pos.x, pos.y);
    if (!found.el) {
      drawingState.sketchState.isDrawing = false;
      hints.flashHint([[null, found.error]], 3200, 'warning');
      return;
    }
    var el = found.el;
    var selector = pageTargets.selectorFor(el);
    var existing = null;
    drawingState.sketchState.elements.forEach(function(r) { if (r.type === 'room' && roomTarget(r) === el) existing = r; });
    var base = existing ? existing.gap : 0;
    var rect = el.getBoundingClientRect();
    var top = existing ? existing.y : rect.top;
    var shape = sketchElements.createElement('room', { x: rect.left, y: top, width: rect.width, height: base, strokeColor: inkColors.chrome().accent });
    shape.gap = base;
    shape.selector = selector;
    shape.name = pageTargets.targetName(el);
    drawingState.sketchState.roomDrag = { el: el, existing: existing, base: base, startY: pos.y, top: top, shape: shape };
  }

  function dragRoom(pos) {
    var d = drawingState.sketchState.roomDrag;
    var gap = Math.max(0, Math.min(ROOM_MAX, Math.round(d.base + pos.y - d.startY)));
    d.shape.gap = gap;
    d.shape.height = gap;
    setRoom(d.el, gap);
    snapping.showReadout(pos, 'Move ' + pageTargets.shortName(d.el) + ' down ' + gap + 'px');
  }

  // endRoomDrag commits the room as one undoable step and returns it, or
  // puts the page back when the drag was too short to mean anything.
  function endRoomDrag() {
    var d = drawingState.sketchState.roomDrag;
    drawingState.sketchState.roomDrag = null;
    snapping.hideReadout();
    if (!d) return null;
    var gap = d.shape.gap;
    if (gap < ROOM_MIN) {
      if (d.existing) {
        history.saveHistory();
        drawingState.sketchState.elements = drawingState.sketchState.elements.filter(function(r) { return r !== d.existing; });
      }
      applyRooms();
      return null;
    }
    // Margins can collapse into a neighbour's: measure the space that really
    // opened, and make up the difference once.
    var entry = setRoom(d.el, gap);
    var opened = d.el.getBoundingClientRect().top - d.top;
    if (opened > 0 && opened < gap - 1) { entry.extra += gap - opened; setRoom(d.el, gap); }
    var room = d.existing;
    if (room) {
      history.saveHistory();
      room.gap = gap;
      room.height = gap;
    } else {
      room = d.shape;
      sketchElements.addElement(room);
    }
    applyRooms();
    hints.flashHint([[null, 'Room made: ' + gap + 'px above ' + pageTargets.shortName(d.el) + ' · draw what goes there']], 2400);
    return room;
  }

  // roomAround: the room whose gap holds the middle of bounds b, or null.
  function roomAround(b) {
    var cx = b.x + b.width / 2, cy = b.y + b.height / 2, hit = null;
    drawingState.sketchState.elements.forEach(function(r) {
      if (r.type !== 'room') return;
      if (cx >= r.x - pageTargets.CONTAIN_TOL && cx <= r.x + r.width + pageTargets.CONTAIN_TOL && cy >= r.y - pageTargets.CONTAIN_TOL && cy <= r.y + r.height + pageTargets.CONTAIN_TOL) hit = r;
    });
    return hit;
  }

  function drawRoom(ctx, el) {
    var ch = inkColors.chrome();
    var accent = el.strokeColor || ch.accent;
    ctx.save();
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = accent;
    ctx.fillRect(el.x, el.y, el.width, el.height);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(el.x + 1, el.y + 1, Math.max(0, el.width - 2), Math.max(0, el.height - 2));
    ctx.setLineDash([]);
    if (el.height >= 28) {
      ctx.font = '600 14px ' + textFont.SANS_FAMILY;
      ctx.fillStyle = accent;
      ctx.fillText('New space · ' + Math.round(el.gap) + 'px', el.x + 12, el.y + 22);
    }
    ctx.restore();
  }

  // contentRegion: the element that holds this page's content: <main> (or
  // role=main), else the largest block beside the page's header, navigation
  // or footer, looking through single wrappers such as div#root. With
  // neither, it says so instead of guessing.
  var FRAME_TAGS = /^(header|nav|footer)$/;
  var FRAME_ROLES = /^(banner|navigation|contentinfo)$/;
  var INERT_TAGS = /^(script|style|template|noscript|link|meta)$/;
  function isFrame(el) {
    return FRAME_TAGS.test(el.tagName.toLowerCase()) || FRAME_ROLES.test(el.getAttribute('role') || '');
  }
  function contentRegion() {
    var main = null;
    try { main = document.querySelector('main, [role="main"]'); } catch (e) { main = null; }
    if (main && !pageTargets.isOwnNode(main)) return { el: main };
    var scope = document.body;
    for (var depth = 0; scope && depth < 4; depth++) {
      var kids = [];
      for (var i = 0; i < scope.children.length; i++) {
        var k = scope.children[i];
        if (!pageTargets.isOwnNode(k) && !INERT_TAGS.test(k.tagName.toLowerCase())) kids.push(k);
      }
      var frame = kids.some(isFrame);
      var content = kids.filter(function(k) { return !isFrame(k); });
      if (frame && content.length) {
        var best = null, bestArea = -1;
        content.forEach(function(k) {
          var r = k.getBoundingClientRect();
          if (r.width * r.height > bestArea) { best = k; bestArea = r.width * r.height; }
        });
        return { el: best };
      }
      if (kids.length !== 1) break;
      scope = kids[0];
    }
    return { error: 'Cannot find this page\'s content area: no <main>, and no block beside a header, nav or footer' };
  }

  // setBlankPage(true) shows this app's layout as a blank page: the header,
  // navigation and footer stay, the content area's children are hidden and
  // it keeps at least the rest of the screen's height. Returns false (and
  // says why in the hint) when there is no content area to empty.
  function setBlankPage(on) {
    if (on && !drawingState.sketchState.isActive) return false;
    if (!on) {
      drawingState.sketchState.blankPage = null;
      clearBlank();
      dock.refreshStyleBar();
      return true;
    }
    if (preview.blank) return true;
    var found = contentRegion();
    if (!found.el) {
      hints.flashHint([[null, found.error]], 4000, 'warning');
      dock.refreshStyleBar();
      return false;
    }
    drawingState.sketchState.blankPage = {
      selector: pageTargets.selectorFor(found.el),
      name: pageTargets.targetName(found.el).replace(/ ".*"$/, ''),
      path: location.pathname || '/'
    };
    applyBlank(found.el);
    hints.flashHint([[null, 'New page in this layout · draw its content in the empty area']], 2400);
    dock.refreshStyleBar();
    painting.render();
    return true;
  }

  function applyBlank(el) {
    clearBlank();
    var r = el.getBoundingClientRect();
    var hidden = [];
    for (var i = 0; i < el.children.length; i++) {
      var c = el.children[i];
      if (pageTargets.isOwnNode(c) || isFrame(c) || INERT_TAGS.test(c.tagName.toLowerCase())) continue;
      hidden.push({ el: c, value: c.style.getPropertyValue('display'), priority: c.style.getPropertyPriority('display') });
      c.style.setProperty('display', 'none', 'important');
    }
    var minHeight = Math.max(400, Math.round((window.innerHeight || 0) - Math.max(0, r.top)));
    preview.blank = { el: el, hidden: hidden, value: el.style.getPropertyValue('min-height'), priority: el.style.getPropertyPriority('min-height') };
    el.style.setProperty('min-height', minHeight + 'px', 'important');
  }

  function clearBlank() {
    var b = preview.blank;
    if (!b) return;
    preview.blank = null;
    b.hidden.forEach(function(h) {
      if (h.value) h.el.style.setProperty('display', h.value, h.priority);
      else h.el.style.removeProperty('display');
    });
    if (b.value) b.el.style.setProperty('min-height', b.value, b.priority);
    else b.el.style.removeProperty('min-height');
  }

  // applyPreview: on open (or reopen to edit), put the drawing's page
  // changes back on the page.
  function applyPreview() {
    if (drawingState.sketchState.blankPage && !preview.blank) {
      var el = null;
      try { el = document.querySelector(drawingState.sketchState.blankPage.selector); } catch (e) { el = null; }
      if (el) applyBlank(el);
      else hints.flashHint([[null, 'Cannot find the content area for the new page any more']], 3600, 'warning');
    }
    applyRooms();
  }

  function revertPreview() {
    preview.rooms.forEach(restoreRoom);
    preview.rooms = [];
    clearBlank();
  }

  function blankPageSentence() {
    var b = drawingState.sketchState.blankPage;
    return 'New page in this app\'s layout (as on ' + b.path + '): keep its header, navigation and footer; ' +
      (b.name || b.selector) + ' is shown empty, and what is drawn in it is the new page\'s content.';
  }

  return {
    hasPreview: hasPreview,
    applyRooms: applyRooms,
    beginRoomDrag: beginRoomDrag,
    dragRoom: dragRoom,
    endRoomDrag: endRoomDrag,
    roomAround: roomAround,
    drawRoom: drawRoom,
    isFrame: isFrame,
    contentRegion: contentRegion,
    setBlankPage: setBlankPage,
    applyPreview: applyPreview,
    revertPreview: revertPreview,
    blankPageSentence: blankPageSentence
  };
});
