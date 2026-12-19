// Loaded only on the first Areas click. Draft cells stay local until a
// complete rectangle edit passes both validation and the browser preview.
window.__devtool_style_editor_ext_register('grid-areas', function(host) {
  'use strict';
  var ui = host.ui;
  var grid = host.grid;
  var property = 'grid-template-areas';
  var colors = host.TOKENS.colors;

  function parse(css) {
    var rest = String(css || '').trim(), rows = [];
    if (!rest || /^none$/i.test(rest)) return { raw: css || 'none', rows: rows };
    while (rest) {
      var match = /^(?:"([^"]*)"|'([^']*)')/.exec(rest);
      if (!match) return null;
      var row = (match[1] || match[2] || '').match(/\.+|[-_a-zA-Z0-9\u0080-\uffff]+|[^\s]/g);
      if (!row) return null;
      for (var i = 0; i < row.length; i++) {
        if (row[i][0] === '.') row[i] = '.';
        else if (!/^[-_a-zA-Z0-9\u0080-\uffff]+$/.test(row[i])) return null;
      }
      rows.push(row);
      rest = rest.slice(match[0].length).trim();
    }
    return { raw: css, rows: rows };
  }

  function serialise(model) {
    if (model.raw != null && guard.equals(model, parse(model.raw))) return model.raw;
    var widths = [];
    model.rows.forEach(function(row) {
      row.forEach(function(name, x) { widths[x] = Math.max(widths[x] || 0, name.length); });
    });
    return model.rows.map(function(row) {
      return '"' + row.map(function(name, x) {
        return x === row.length - 1 ? name : name + new Array(widths[x] - name.length + 1).join(' ');
      }).join(' ') + '"';
    }).join(' ') || 'none';
  }

  function validName(name) {
    return /^(?:--|-?[_a-zA-Z\u0080-\uffff])[-_a-zA-Z0-9\u0080-\uffff]*$/.test(name) &&
      !/^(auto|span|default|initial|inherit|unset|revert|revert-layer)$/i.test(name);
  }

  function analyse(rows) {
    var boxes = Object.create(null), errors = [];
    rows.forEach(function(row, y) {
      if (row.length !== rows[0].length && !errors.length) errors.push('Rows must have the same number of cells');
      row.forEach(function(name, x) {
        if (name === '.') return;
        var b = boxes[name] || (boxes[name] = { left: x, right: x, top: y, count: 0 });
        b.left = Math.min(x, b.left);
        b.right = Math.max(x, b.right);
        b.bottom = y;
        b.count++;
      });
    });
    Object.keys(boxes).forEach(function(name) {
      var b = boxes[name];
      b.invalid = b.count !== (b.right - b.left + 1) * (b.bottom - b.top + 1);
      if (b.invalid) errors.push(name + ' is not a rectangle');
    });
    return { boxes: boxes, errors: errors };
  }

  var guard = {
    parse: parse, serialise: serialise,
    equals: function(a, b) { return JSON.stringify(a.rows) === JSON.stringify(b.rows); },
    pickSentinel: function(c) { return c === '"probe"' ? '"other"' : '"probe"'; },
    rejectNotice: 'The browser rejected these grid areas.'
  };

  function node(parent, tag, text, css) {
    var el = document.createElement(tag);
    if (text) el.textContent = text;
    if (css) el.style.cssText = css;
    parent.appendChild(el);
    return el;
  }

  function button(parent, text, action) {
    var el = parent.appendChild(ui.button(text));
    if (action) el.addEventListener('click', action);
    return el;
  }

  function blank(n) {
    var cells = [];
    while (cells.length < n) cells.push('.');
    return cells;
  }

  function hue(name, names) {
    return (210 + names.indexOf(name) * 137) % 360;
  }

  function rectangle(parent, name, box, maxRows, maxCols, names) {
    if (box.invalid || box.left >= maxCols || box.top >= maxRows) return;
    var h = hue(name, names);
    var area = node(parent, 'div', name, 'grid-column:' + (box.left + 1) + '/' + (Math.min(maxCols, box.right + 1) + 1) +
      ';grid-row:' + (box.top + 1) + '/' + (Math.min(maxRows, box.bottom + 1) + 1) +
      ';pointer-events:none;z-index:1;overflow:hidden;text-align:center;align-content:center;' +
      'font:600 12px system-ui;color:#162039;text-shadow:0 0 3px white;background:hsla(' + h +
      ',85%,75%,.6);box-shadow:inset 0 0 0 2px hsl(' + h + ',60%,43%);border-radius:4px');
    if (parent.hasAttribute('data-grid-areas-overlay')) {
      area.style.overflow = 'visible';
      area.textContent = '';
      node(area, 'span', name, 'display:inline-block').setAttribute('data-grid-area-label', '');
    }
  }

  function trackCount(model) {
    if (!model || model.kind !== 'tracks') return null;
    var n = 0;
    for (var i = 0; i < model.items.length; i++) {
      var item = model.items[i];
      if (item.kind === 'track') n++;
      else if (typeof item.count === 'number') n += item.count * item.tracks.length;
      else return null;
    }
    return n;
  }

  // A partial inline placement (e.g. just grid-column-start) has an empty
  // shorthand. Preserve its individual declarations across probes and undo.
  var placements = new WeakMap();
  function rememberPlacement(el) {
    if (host.scope() !== 'base' || el.style.getPropertyValue('grid-area')) return;
    var saved = [];
    ['grid-row-start', 'grid-row-end', 'grid-column-start', 'grid-column-end'].forEach(function(prop) {
      var value = el.style.getPropertyValue(prop);
      if (value) saved.push([prop, value, el.style.getPropertyPriority(prop)]);
    });
    placements.set(el, saved);
  }

  function restorePlacement(el) {
    var saved = placements.get(el);
    if (saved) saved.forEach(function(item) { el.style.setProperty(item[0], item[1], item[2]); });
  }

  function open(anchor) {
    var target = host.selectedElement(), panel = host.panel();
    var rows, committed, overlay, drag, brush = '.', pending = new WeakMap(), names = [];
    var line = ui.row + 'flex-wrap:wrap;gap:4px;flex:none';
    grid.menu(close, refresh);
    var restoreHandles = host.claimHandles(target);
    var pop = node(panel, 'div');
    pop.setAttribute('data-grid-areas-editor', '1');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Grid areas');
    pop._closeMenu = function() { close(true); };
    var tabs = ui.popover(pop, 'Grid areas', close);
    var header = tabs.previousElementSibling;
    var toolbarStyle = tabs.style.cssText;
    pop._fitHeader = function(height) {
      // Keep 96px for the scrolling rows after the borders and fixed strips.
      var compact = height < 2 + 40 + 36 + 45 + 96;
      if (compact === (tabs.parentNode === header)) return;
      if (compact) {
        tabs.style.cssText = ui.row + 'flex:none';
        header.insertBefore(tabs, header.lastElementChild);
      } else {
        tabs.style.cssText = toolbarStyle;
        pop.insertBefore(tabs, header.nextSibling);
      }
    };
    var tab = 'Areas', css;
    var form = document.createElement('div');
    form.style.cssText = line;
    var message = node(pop, 'div', '', 'color:' + colors.error);
    message.setAttribute('role', 'alert');
    var body = ui.body(pop);
    var footer = node(pop, 'div', '', ui.row + 'flex:none;box-sizing:border-box;height:45px;' +
      'padding:8px 12px;border-top:1px solid ' + colors.border + ';background:' + colors.surface);
    // The footer occupies its own flex row. Keep the body’s bottom inset so
    // a short sheet can scroll the entire last child into view.
    footer.setAttribute('data-area-footer', '');
    var actions = node(footer, 'div', '', 'flex:none;white-space:nowrap');

    function switchTab(next) {
      if (!rows) return;
      cancel();
      tab = next;
      if (tab === 'Children') {
        css = footer.querySelector('[data-editor-css]');
        if (css) css.remove();
      } else if (css) footer.appendChild(css);
      renderTabs();
      render();
      body.scrollTop = 0;
      tabs.querySelector('[aria-selected=true]').focus();
    }

    function renderTabs() {
      tabs.textContent = '';
      var track = tabs.appendChild(ui.segmented(['Areas', 'Children'], tab, switchTab));
      track.setAttribute('role', 'tablist');
      track.setAttribute('aria-label', 'Grid areas');
      Array.prototype.forEach.call(track.children, function(b) {
        var selected = b.textContent === tab;
        b.setAttribute('data-area-tab', b.textContent);
        b.setAttribute('role', 'tab');
        b.removeAttribute('aria-pressed');
        b.setAttribute('aria-selected', String(selected));
        b.tabIndex = selected ? 0 : -1;
        b.onkeydown = function(e) {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          switchTab(tab === 'Areas' ? 'Children' : 'Areas');
        };
      });
      body.setAttribute('role', 'tabpanel');
      body.setAttribute('aria-label', tab);
    }
    renderTabs();

    function close(restoreFocus) {
      endPaint();
      if (!pop) return;
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('pointerup', finish, true);
      document.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('scroll', drawPage, true);
      window.removeEventListener('resize', drawPage);
      if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('grid-areas');
      if (overlay) overlay.remove();
      restoreHandles();
      if (pop._releaseGrid) pop._releaseGrid();
      pop.remove();
      pop = null;
      grid.menu(null, null);
      if (restoreFocus && anchor.isConnected) anchor.focus();
    }

    function outside(e) {
      if (e.composedPath().indexOf(pop) < 0) close();
    }

    function sizes(axis) {
      return grid.sizes(getComputedStyle(host.visualTarget(target)).getPropertyValue('grid-template-' + axis));
    }

    function refresh(prop) {
      endPaint();
      pending = new WeakMap();
      if (!prop || prop === property) {
        var check = grid.openGuard(target, property, guard);
        message.textContent = check.notice || '';
        if (!check.ok || check.parsed.rows.some(function(row) { return row.length !== check.parsed.rows[0].length; })) {
          if (check.ok) message.textContent = 'Rows must have the same number of cells. Edit the areas as text.';
          body.textContent = '';
          form.textContent = '';
          actions.textContent = '';
          if (overlay) overlay.remove();
          rows = null;
          return;
        }
        if (anchor.cssInput) anchor.cssInput.setCommittedValue(check.sourceValue);
        rows = check.parsed.rows;
        if (!rows.length) {
          var r = sizes('rows'), c = sizes('columns');
          if (!r || !c) {
            if (overlay) overlay.remove();
            body.textContent = '';
            form.textContent = '';
            actions.textContent = '';
            message.textContent = 'Track sizes are unavailable. Edit the areas as text.';
            rows = null;
            return;
          }
          for (var i = 0; i < Math.max(1, r.length); i++) rows.push(blank(Math.max(1, c.length)));
        }
      }
      if (!prop || prop === property) committed = copy(rows);
      if (rows) render();
    }

    function drawPage() {
      if (overlay) overlay.remove();
      if (!rows || !target.isConnected) return;
      var r = sizes('rows'), c = sizes('columns'), limit = grid.limit;
      if (!r || !c || !r.length || !c.length) return;
      var visible = host.visualTarget(target);
      var cs = getComputedStyle(visible), rect = visible.getBoundingClientRect();
      overlay = grid.overlay(property, true, cs.direction === 'rtl', r.length > limit || c.length > limit);
      overlay.setAttribute('data-grid-areas-overlay', '1');
      var s = overlay.style;
      s.display = 'grid';
      s.left = (rect.left + visible.clientLeft) + 'px';
      s.top = (rect.top + visible.clientTop) + 'px';
      s.width = visible.clientWidth + 'px';
      s.height = visible.clientHeight + 'px';
      s.boxSizing = 'border-box';
      s.padding = cs.padding;
      s.direction = cs.direction;
      s.writingMode = cs.writingMode;
      s.justifyContent = cs.justifyContent;
      s.alignContent = cs.alignContent;
      s.gridTemplateRows = r.slice(0, limit).join('px ') + 'px';
      s.gridTemplateColumns = c.slice(0, limit).join('px ') + 'px';
      s.rowGap = grid.gap(visible, 'row-gap') + 'px';
      s.columnGap = grid.gap(visible, 'column-gap') + 'px';
      var boxes = analyse(rows).boxes;
      Object.keys(boxes).forEach(function(name) {
        rectangle(overlay, name, boxes[name], Math.min(limit, r.length), Math.min(limit, c.length), names);
      });
      (host.overlayRoot || (window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body)).appendChild(overlay);
      if (pop._syncGrid) pop._syncGrid();
    }

    function commit(previous) {
      var errors = analyse(rows).errors;
      message.textContent = '';
      if (!errors.length && !guard.equals({ rows: committed }, { rows: rows })) {
        var model = { rows: rows }, out = serialise(model);
        var check;
        host.selection().some(function(el) {
          check = grid.emitGuard(el, property, model, out, guard);
          return !check.ok;
        });
        if (check.ok) {
          grid.commit(property, out);
          if (anchor.cssInput) anchor.cssInput.setCommittedValue(out);
          committed = copy(rows);
        } else rows = previous;
        message.textContent = check.notice || '';
      }
      render();
    }

    function copy(matrix) { return matrix.map(function(row) { return row.slice(); }); }

    function paint(y, x) {
      if (!drag || (drag.lastX === x && drag.lastY === y)) return;
      drag.lastX = x;
      drag.lastY = y;
      rows = copy(drag.before);
      for (var i = Math.min(y, drag.y); i <= Math.max(y, drag.y); i++) {
        for (var j = Math.min(x, drag.x); j <= Math.max(x, drag.x); j++) rows[i][j] = brush;
      }
      if (drag.strip) drag.strip.update(property + ' ' + serialise({ rows: rows }));
      drawMatrix();
      drawPage();
    }

    function endPaint() {
      if (drag && drag.strip) {
        drag.strip.end();
        matrix.style.visibility = matrix.style.opacity = '';
      }
      drag = null;
    }

    function finish() {
      if (!drag) return;
      var before = drag.before;
      endPaint();
      commit(before);
    }

    function cancel() {
      if (!drag) return;
      rows = drag.before;
      endPaint();
      render();
    }

    function edgeControls(axis, count, invalid) {
      var isRow = axis === 'rows', label = isRow ? 'Row' : 'Column';
      var bar = node(body, 'div', '', line);
      node(bar, 'span', label, 'width:48px');
      ['start', 'end'].forEach(function(edge) {
        [true, false].forEach(function(add) {
          var start = edge === 'start';
          var b = button(bar, (add ? '+' : '−') + (isRow ? (start ? ' Top' : ' Bottom') : (start ? ' Left' : ' Right')), function() {
            var prev = copy(rows);
            var method = add ? (start ? 'unshift' : 'push') : (start ? 'shift' : 'pop');
            if (isRow) rows[method](blank(rows[0].length));
            else rows.forEach(function(row) { row[method]('.'); });
            commit(prev);
          });
          b.disabled = !add && count <= 1;
          b.setAttribute('data-area-edge', (add ? 'add-' : 'remove-') + axis + '-' + edge);
        });
      });
      var prop = 'grid-template-' + axis, opts = grid.trackGuard();
      var n = trackCount(opts.parse(grid.source(target, prop)));
      if (n === null || count <= n) return;
      var note = node(body, 'div', count + ' area ' + axis + ' exceed ' + n + ' explicit tracks. ', line);
      var addTrack = button(note, 'Add a track', function() {
        var check = grid.openGuard(target, prop, opts);
        if (!check.ok) { message.textContent = check.notice; return; }
        var next = grid.addTrack(check.parsed);
        var value = opts.serialise(next);
        check = grid.emitGuard(target, prop, next, value, opts);
        message.textContent = check.notice || '';
        if (check.ok) { grid.commit(prop, value); render(); }
      });
      addTrack.disabled = invalid;
      addTrack.setAttribute('data-area-track', axis);
    }

    function children(boxes, invalid) {
      if (!target.children.length) body.appendChild(ui.caption('This grid has no children.'));
      var list = body.appendChild(ui.layerCard({ title: 'Children' }));
      list.style.flex = 'none';
      var selects = [];
      Array.prototype.forEach.call(target.children, function(child, i) {
        var current = getComputedStyle(child).getPropertyValue('grid-area') || 'auto';
        var label = node(list.body, 'label', '', ui.row);
        label.setAttribute('data-area-child-row', i);
        node(label, 'span', host.safeGenerateSelector(child) + ' · ' + current, 'flex:1;overflow-wrap:anywhere');
        var select = node(label, 'select', '', ui.control + 'max-width:45%');
        select.setAttribute('data-area-child', i);
        node(select, 'option', 'Keep current').value = '';
        Object.keys(boxes).filter(validName).forEach(function(name) { node(select, 'option', name).value = name; });
        select.value = pending.get(child) || '';
        select.onchange = function() { pending.set(child, select.value); };
        selects.push({ child: child, select: select });
      });
      var apply = button(actions, 'Assign children', function() {
        var targets = [], values = [];
        for (var i = 0; i < selects.length; i++) {
          var item = selects[i], value = item.select.value;
          if (!value) continue;
          rememberPlacement(item.child);
          var check = grid.emitGuard(item.child, 'grid-area', value, value, {
            parse: function(v) { return v; }, equals: function(a, b) { return a === b; },
            pickSentinel: function(c) { return c === 'probe' ? 'other' : 'probe'; },
            rejectNotice: 'The browser rejected this placement.'
          });
          if (host.scope() === 'base' && !item.child.style.getPropertyValue('grid-area')) restorePlacement(item.child);
          if (!check.ok || item.child.parentElement !== target) {
            message.textContent = check.notice || 'The grid children changed. Reopen Areas.';
            return;
          }
          targets.push(item.child);
          values.push(value);
        }
        if (!targets.length) return;
        if (!grid.assign(targets, values)) {
          message.textContent = 'Close responsive editing before assigning children.';
          return;
        }
        pending = new WeakMap();
        render();
      });
      apply.disabled = invalid || !selects.length;
      apply.setAttribute('data-area-assign', '1');
    }

    var matrix, validation;
    function drawMatrix() {
      var info = analyse(rows);
      validation.textContent = info.errors.join('. ');
      Array.prototype.forEach.call(matrix.querySelectorAll('div'), function(el) { el.remove(); });
      var cells = matrix.querySelectorAll('button');
      rows.forEach(function(row, y) {
        row.forEach(function(name, x) {
          var cell = cells[y * rows[0].length + x], bad = info.boxes[name] && info.boxes[name].invalid;
          cell.textContent = bad || name === '.' ? name : '';
          cell.style.outline = bad ? '2px solid #dc2626' : '';
          cell.setAttribute('aria-label', 'Row ' + (y + 1) + ', column ' + (x + 1) + ', ' + name);
        });
      });
      Object.keys(info.boxes).forEach(function(name) {
        rectangle(matrix, name, info.boxes[name], rows.length, rows[0].length, names);
      });
    }

    function render() {
      var scroll = body.scrollTop;
      var info = analyse(rows), invalid = info.errors.length > 0;
      var left = matrix ? matrix.scrollLeft : 0;
      body.textContent = '';
      actions.textContent = '';
      if (tab === 'Children') {
        children(info.boxes, invalid);
        body.scrollTop = scroll;
        drawPage();
        return;
      }
      body.appendChild(form);
      var chips = node(body, 'div', '', line);
      Object.keys(info.boxes).forEach(function(name) { if (names.indexOf(name) < 0) names.push(name); });
      ['.'].concat(names).forEach(function(name) {
        var chip = button(chips, name === '.' ? 'Clear (.)' : name, function() { brush = name; render(); });
        chip.setAttribute('data-area-name', name);
        chip.setAttribute('aria-pressed', String(brush === name));
        if (brush === name) chip.style.outline = '2px solid ' + colors.primary;
        if (name !== '.') chip.style.borderBottom = '3px solid hsl(' + hue(name, names) + ',60%,43%)';
        else chip.title = 'Clear cells';
      });
      form.textContent = '';
      var field = form.appendChild(ui.field({ text: true, label: 'New area name', value: '' }));
      var input = field.input;
      input.style.textAlign = 'left';
      input.style.fontFamily = 'inherit';
      input.placeholder = 'Area name';
      input.setAttribute('aria-label', 'New area name');
      function addName() {
        var name = input.value.trim();
        if (!validName(name)) { message.textContent = 'Enter a valid CSS grid area name.'; return; }
        message.textContent = '';
        brush = name;
        if (names.indexOf(name) < 0) names.push(name);
        render();
      }
      button(form, 'New area', addName);
      input.onkeydown = function(e) { if (e.key === 'Enter') { e.preventDefault(); addName(); } };
      validation = node(body, 'div', '', 'color:#dc2626;min-height:17px;overflow-wrap:anywhere');
      validation.setAttribute('role', 'alert');
      var r = sizes('rows'), c = sizes('columns');
      if (!r || !c) node(body, 'div', 'Resolved track sizes are unavailable for the page overlay.');
      if (r && c && (rows.length !== r.length || rows[0].length !== c.length)) {
        node(body, 'div', 'Showing ' + rows.length + ' × ' + rows[0].length + ' areas. Resolved tracks are ' +
          r.length + ' × ' + c.length + '.').setAttribute('data-area-mismatch', '1');
      }
      if (r && c && Math.max(r.length, c.length) > grid.limit) {
        node(body, 'div', 'Overlay capped at ' + grid.limit + ' tracks per axis for ' + r.length + ' × ' + c.length + ' tracks.');
      }
      matrix = node(body, 'div', '', 'display:grid;flex:none;gap:4px;overflow:auto;padding:4px;touch-action:none;user-select:none;' +
        'grid-template-columns:repeat(' + rows[0].length + ',minmax(38px,1fr));grid-auto-rows:34px');
      rows.forEach(function(row, y) {
        row.forEach(function(_, x) {
          var cell = button(matrix, '');
          cell.setAttribute('data-area-cell', y + ':' + x);
          cell.style.gridRow = y + 1;
          cell.style.gridColumn = x + 1;
          cell.style.overflow = 'hidden';
          cell.onpointerdown = function(e) {
            if (e.button !== 0 || drag) return;
            e.preventDefault();
            if (cell.hasPointerCapture && cell.hasPointerCapture(e.pointerId)) cell.releasePointerCapture(e.pointerId);
            drag = { before: copy(rows), x: x, y: y };
            // Keep the original cell hit regions while the page overlay shows the brush.
            drag.strip = host.dragStrip(host.visualTarget(target), property, cancel);
            matrix.style.visibility = 'visible';
            matrix.style.opacity = '0';
            paint(y, x);
          };
          cell.onpointerenter = cell.onpointermove = function() { paint(y, x); };
          cell.onclick = function(e) {
            if (e.detail) return;
            drag = { before: copy(rows), x: x, y: y };
            paint(y, x);
            finish();
          };
        });
      });
      drawMatrix();
      edgeControls('rows', rows.length, invalid);
      edgeControls('columns', rows[0].length, invalid);
      var help = body.appendChild(ui.caption('Edit track sizes in the grid editor. Adding a row of areas adds an implicit row unless you extend the track list.'));
      help.style.flex = 'none';
      matrix.scrollLeft = left;
      body.scrollTop = scroll;
      drawPage();
    }

    pop.onkeydown = function(e) {
      if (e.key === 'Escape') { e.stopPropagation(); if (drag) cancel(); else close(); }
    };
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('pointerup', finish, true);
    document.addEventListener('pointercancel', cancel, true);
    window.addEventListener('scroll', drawPage, true);
    window.addEventListener('resize', drawPage);
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.push('grid-areas', close);
    refresh();
    if (!rows && anchor.cssInput) {
      var wrap = anchor.parentNode;
      close(false);
      anchor.replaceWith(anchor.cssInput);
      wrap.style.flexWrap = 'wrap';
      message.style.flexBasis = '100%';
      wrap.appendChild(message);
      return;
    }
    host.placeMenu(anchor, pop, panel);
    grid.panel(pop, function() { return overlay; });
  }

  return { open: open, restorePlacement: restorePlacement, parse: parse, serialise: serialise, analyse: analyse };
});
