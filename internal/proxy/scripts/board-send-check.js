// The review draws saved board data. Never copy the live page into a dialog.
(function() {
  'use strict';

  var pictureGap = 10;
  var css = [
    'dialog.review { margin:0; border:0; padding:0; width:100%; height:100%; max-width:none; max-height:none; pointer-events:auto; grid-template:minmax(0,1fr) / minmax(0,1fr); }',
    '.review::backdrop { background:transparent; }',
    '.dlg.review > div { display:flex; flex-direction:column; gap:10px; box-sizing:border-box; width:min(824px,96%); max-height:96%; overflow:hidden; }',
    '.review header, .review footer { display:flex; align-items:center; gap:8px; }',
    '.review h3 { font-size:15px; margin:0 auto 0 0; }',
    '.review select, .review input { font:inherit; border:1px solid #cbd2dd; border-radius:6px; padding:6px 8px; min-width:0; }',
    '.review input { flex:1; }',
    '.review footer { justify-content:flex-end; }',
    '.review .pictures { display:grid; contain:size; grid-template-columns:repeat(2,minmax(0,1fr)); gap:' + pictureGap + 'px; height:min(38vh,320px); min-height:110px; flex-shrink:3; }',
    '.review .stacked { grid-template-columns:1fr; grid-template-rows:repeat(2,minmax(0,1fr)); }',
    '.review section { display:flex; flex-direction:column; gap:4px; font-weight:600; font-size:12px; }',
    '.review .picture { flex:1; background:#f1f3f7; border-radius:6px; position:relative; overflow:hidden; pointer-events:none; font:initial; }',
    '.review .drawing { position:absolute; top:50%; left:50%; transform-origin:0 0; container:board / inline-size; background:white; }',
    '.review .details { overflow:auto; max-height:30vh; min-height:48px; overflow-wrap:anywhere; }',
    '.review ul { list-style:none; padding:0; margin:0; }',
    '.review li { padding:6px; border-top:1px solid #e5e7eb; }',
    '.review li:hover, .review li:focus-within { background:#eef2ff; outline-offset:-2px; }',
    '.review li button { font:inherit; color:inherit; background:none; border:0; padding:0; text-align:left; white-space:normal; overflow-wrap:anywhere; text-decoration:underline dotted; cursor:pointer; }',
    '.review .also { font-size:12px; max-height:4.2em; overflow:auto; overflow-wrap:anywhere; flex-shrink:0; }',
    '.review .notes { color:#614819; background:#fff7e2; padding:6px; border-radius:6px; font-size:12px; margin-top:6px; }',
    '.review [role=alert] { color:#991b1b; overflow:auto; max-height:12vh; overflow-wrap:anywhere; }',
    '.review [role=alert]:empty, .review [hidden] { display:none; }'
  ].join('\n');

  function ordinal(pos) {
    var i = pos.index + 1;
    return i + (i % 100 >= 11 && i % 100 <= 13 ? 'th' : ['th','st','nd','rd'][i % 10] || 'th');
  }

  function describe(c, labels, widths) {
    function parent(p) { return labels[p.parent] || 'the board'; }
    function value(v, quote) {
      if (v == null) return '(not set)';
      return quote || typeof v !== 'string' ? JSON.stringify(v) : v;
    }
    function pair(p, quote) {
      var computed = p.source === 'computed' && /^(width|height)$/.test(p.property);
      var from = p.source && p.source !== 'base' && p.source !== 'computed' ? ' (from ' + (widths[p.source] || p.source) + ')' : '';
      if (p.effective && p.effective === p.new) return value(p.new, quote) + ', same as ' + (from ? widths[p.source] || p.source : p.source === 'base' ? 'Base' : 'computed at capture');
      return value(p.effective || p.old, quote) + from + (computed ? ' (computed at capture)' : '') + ' → ' + value(p.new, quote);
    }
    var parts = [], label = labels[c.id];
    if (c.added) label = 'Added ' + label.replace(/ · (.+)$/, ' "$1"');
    if (c.removed) parts.push('Removed');
    if (c.moved) {
      var a = c.moved.old, b = c.moved.new;
      parts.push(a.parent === b.parent && a.index === b.index ?
        'Reordered in ' + parent(b) + ', still ' + ordinal(b) :
        'Moved from ' + ordinal(a) + (a.parent === b.parent ? '' : ' in ' + parent(a)) +
        ' to ' + ordinal(b) + ' in ' + parent(b));
    }
    (c.styles || []).forEach(function(s) {
      if (s.sameAsRest) {
        parts.push(s.property + ': ' + (s.inScope ? s.inScope + ' in this scope now → ' : '') + s.new +
          (s.inScope ? '' : ' in this scope') + ', same as at rest');
        return;
      }
      if (s.overrideFrom) {
        parts.push('Override ' + s.property + ' from ' + s.overrideFrom + 'px (' + widths[s.breakpoint] + '): ' +
          (s.old == null && (!s.source || s.source === 'base' || s.source === 'computed') ? s.new : pair(s)));
        return;
      }
      var paired = c.styles.some(function(other) { return other.overrideFrom && other.property === s.property; });
      parts.push((s.breakpoint ? (widths[s.breakpoint] || s.breakpoint) + ' · ' : paired ? 'Base ' : '') + s.property + ': ' +
        (c.added ? s.new : pair(s)));
    });
    if (c.asset) parts.push(!c.asset.old ? 'Image added' : !c.asset.new ? 'Image removed' : 'Image replaced');
    var names = { content:'Text', text:'Text', alt:'Alt text', attrs:'Attributes', richClass:'Class', href:'Link',
      html:'HTML', overrides:'Text overrides', boxed:'Box', kind:'Type' };
    Object.keys(c).forEach(function(k) {
      var p = c[k];
      if (k === 'asset' || k === 'moved' || !p || p.old === undefined) return;
      var name = names[k] || k.charAt(0).toUpperCase() + k.slice(1);
      parts.push(name + ': ' + (c.added ? value(p.new, true) : pair(p, true)));
    });
    return { label:label, parts:parts };
  }

  function imageReady(img, fail) {
    return new Promise(function(resolve) {
      function failed() { fail(); resolve(); }
      if (img.complete) return img.naturalWidth ? resolve() : failed();
      img.addEventListener('load', resolve, { once:true });
      img.addEventListener('error', failed, { once:true });
    });
  }

  function checkValues(kit, node, n, warn) {
    function checkStyle(style) {
      Object.keys(style || {}).forEach(function(k) {
        var prop = kit.kebab(k);
        var value = style[k];
        if (window.CSS && window.CSS.supports && !window.CSS.supports(prop, value)) {
          warn('Cannot draw ' + prop + ': ' + value + '.');
        }
        // A syntactically valid var() can still be missing on the board.
        var refs = /var\(\s*(--[\w-]+)\s*\)/g, match;
        while ((match = refs.exec(value))) {
          if (!getComputedStyle(node).getPropertyValue(match[1]).trim()) {
            warn('Cannot draw ' + match[1] + ' here.');
          }
        }
      });
    }
    checkStyle(n.style);
    Object.keys(n.at || {}).forEach(function(id) { checkStyle(n.at[id]); });
  }

  function drawing(kit, doc, tree, pictures, title, labels, warn) {
    var el = kit.el;
    var view = Object.assign({}, doc, { root:tree });
    var frame = el('div', { class:'drawing' });
    var pane = el('div', { class:'picture', inert:'', 'aria-hidden':'true' }, [frame]);
    pictures.appendChild(el('section', {}, [el('span', { text:title }), pane]));
    var root = frame.attachShadow({ mode:'open' });
    var side = { frame:frame, pane:pane };
    function draw() {
      var r = side.rendered = kit.render(view, 'container');
      root.textContent = '';
      root.appendChild(r.style);
      root.appendChild(el('style', { text:':host{display:' + (kit.blockRoot(tree) ? 'block' : 'flex;flex-direction:column') + '} [data-highlight]{outline:3px solid #4f46e5!important;outline-offset:-2px!important}' }));
      root.appendChild(r.root);
    }
    draw();
    var assets = [];
    kit.walk(tree, function(n) {
      labels[n.id] = kit.label(doc, n);
      kit.assets(n).forEach(function(a) { assets.push(a); });
    });
    var waits = assets.filter(function(a) { return a.loading; });
    function images() {
      var pending = [];
      kit.walk(tree, function(n) {
        checkValues(kit, side.rendered.ids[n.id], n, warn);
      });
      Array.prototype.forEach.call(root.querySelectorAll('img'), function(img) {
        pending.push(imageReady(img, function() {
          warn('Image failed to load: ' + (img.alt || img.getAttribute('data-b') || 'unnamed image') + '.');
        }));
      });
      assets.forEach(function(a) {
        if (!a.data()) return warn('Image failed to load: ' + a.path + '.');
        if (a.layer) {
          var image = new Image();
          image.src = a.data();
          pending.push(imageReady(image, function() { warn('Image failed to load: ' + a.path + '.'); }));
        }
      });
      return Promise.all(pending);
    }
    side.ready = waits.length ? Promise.all(waits.map(function(a) { return a.loading; })).then(function() {
      if (waits.some(function(a) { return a.data(); })) draw();
      return images();
    }) : images();
    return side;
  }

  window.__devtool_board_check = function(shadow, kit) {
    var el = kit.el, ui = window.__devtoolKit;
    var previous = shadow.activeElement || document.activeElement;
    while (previous && previous.shadowRoot && previous.shadowRoot.activeElement) previous = previous.shadowRoot.activeElement;
    var error = el('div', { role:'alert' });
    var note = el('input', { type:'text', placeholder:'Add a note (optional)', 'aria-label':'Add a note (optional)' });
    var back = ui.button({ label:'Back', onClick:function() { kit.back(); } });
    var send = ui.button({ label:'Send to AI', variant:'primary', onClick:submit });
    var footer = el('footer');
    var box = el('div', { tabindex:'-1' });
    var dialog = el('dialog', { class:'dlg review', role:'dialog', 'aria-modal':'true', 'aria-label':'Review changes',
      onclick:function(e) { if (e.target === dialog) kit.back(); },
      oncancel:function(e) { e.preventDefault(); kit.back(); }
    }, [el('style', { text:css }), box]);
    ui.adopt(shadow);
    shadow.appendChild(dialog);
    var observer, resize, sides, highlighted;
    var check = { show:show, close:close, key:key, back:kit.back };
    return check;

    function close() {
      stopLayout();
      if (dialog.close) dialog.close();
      dialog.remove();
      if (previous && previous.isConnected) previous.focus();
    }
    function key(e) {
      e.stopImmediatePropagation();
      if (e.isComposing) return;
      var focus = shadow.activeElement;
      if (e.key === 'Escape') {
        e.preventDefault();
        kit.back();
      } else if ((e.key === 'Enter' || e.key === ' ') && focus && focus.hasAttribute('aria-expanded')) {
        e.preventDefault();
        if (!e.repeat) focus.click();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (focus === back || send.hidden) kit.back();
        else if (!e.repeat) submit();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        var items = Array.prototype.slice.call(box.querySelectorAll('select, li, input, button'))
          .filter(function(x) { return !x.disabled && !x.hidden; });
        var i = items.indexOf(focus);
        items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') e.preventDefault();
    }
    function busy(value) {
      send.disabled = note.disabled = value;
      send.querySelector('.agnt-btn-label').textContent = value ? 'Sending…' : 'Send to AI';
    }
    function submit() {
      if (send.disabled || send.hidden) return;
      busy(true);
      box.focus();
      error.textContent = '';
      check.attempt = kit.submit(note.value.trim()).catch(function(e) {
        error.textContent = e.message;
      }).then(function() {
        if (!dialog.isConnected) return;
        busy(false);
        (send.hidden ? back : send).focus();
      });
    }

    function outline(id) {
      sides.forEach(function(side) {
        var nodes = side.rendered.ids;
        if (nodes[highlighted]) nodes[highlighted].removeAttribute('data-highlight');
        if (nodes[id]) nodes[id].setAttribute('data-highlight', '');
      });
      highlighted = id;
    }
    function stopLayout() {
      if (observer) observer.disconnect();
      if (resize) window.removeEventListener('resize', resize);
    }
    function show(doc, changes, bp, attachments, reason) {
      stopLayout();
      highlighted = null;
      box.textContent = '';
      var meta = doc.redesign, labels = Object.create(null), widths = Object.create(null);
      var used = Object.create(null), base = doc.breakpoints[0].id;
      var heading = changes.length ? changes.length + (changes.length === 1 ? ' changed element' : ' changed elements') : 'No changes to send.';
      var header = el('header', {}, [el('h3', { text:heading })]);
      box.appendChild(header);
      note.hidden = send.hidden = !changes.length;
      footer.textContent = '';
      if (changes.length) footer.appendChild(note);
      footer.appendChild(back);
      if (changes.length) footer.appendChild(send);
      error.textContent = reason || '';
      var pictures = el('div', { class:'pictures' });
      var details = el('div', { class:'details' });
      var notes = el('div', { class:'notes' }), messages = Object.create(null);
      if (meta.inspectScope && !/^(inline|base|base style)$/i.test(meta.inspectScope)) {
        var counts = kit.counts(changes);
        var overrides = changes.some(function(c) {
          return (c.styles || []).some(function(s) { return s.breakpoint; });
        });
        if (counts.style) details.appendChild(el('div', { text:'CSS changes apply only in ' + meta.inspectScope +
          (overrides ? ' and at the component width shown on each change.' : '.') }));
        var names = [];
        if (counts.text) names.push('text');
        if (counts.image) names.push('images');
        if (counts.attribute) names.push('attributes');
        if (counts.structure) names.push('structure');
        if (names.length) {
          var last = names.pop();
          var subject = (names.length ? names.join(', ') + ' and ' : '') + last;
          var verb = !names.length && (last === 'text' || last === 'structure') ? ' changes' : ' change';
          details.appendChild(el('div', { text:subject.charAt(0).toUpperCase() + subject.slice(1) + verb + ' everywhere.' }));
        }
      }
      var list = details.appendChild(el('ul'));
      function warn(message) {
        if (!message || messages[message]) return;
        messages[message] = true;
        notes.appendChild(document.createTextNode((notes.firstChild ? ' ' : '') + message));
        if (!notes.parentNode) details.insertBefore(notes, list);
      }
      warn(kit.limits(meta).replace(/shown as (a )?placeholder/g, 'shown as $1locked placeholder'));
      (meta.unresolved || []).forEach(function(item) {
        if (/ kept in the original$/.test(item.reason)) {
          if (!/placeholder|live canvas/i.test(meta.summary)) warn('Locked placeholders stand in for original elements.');
        } else if (!/left unresolved/.test(meta.summary)) warn(item.reason);
      });
      changes.forEach(function(c) {
        // Text and structure are shared by all widths.
        if (Object.keys(c).some(function(k) { return k !== 'id' && k !== 'styles'; })) used[base] = true;
        (c.styles || []).forEach(function(s) { used[s.breakpoint || base] = true; });
      });
      var choices = doc.breakpoints.filter(function(b) {
        widths[b.id] = b.id === base ? 'Base' : b.label;
        return used[b.id];
      });
      if (choices.length > 1 && !used[bp]) {
        choices = doc.breakpoints.filter(function(b) { return used[b.id] || b.id === bp; });
      }
      var current = choices.find(function(b) { return b.id === bp; }) || choices[0] || doc.breakpoints[0];
      function width(b) {
        return b.id === base && choices.length <= 1 ?
          meta.componentWidth || (doc.target && doc.target.width) || b.width : b.width;
      }
      if (choices.length > 1) {
        var select = header.appendChild(el('select', { 'aria-label':'Preview width', onchange:function() {
          current = choices[select.selectedIndex];
          preview();
        } }));
        choices.forEach(function(b) {
          select.appendChild(el('option', { value:b.id, text:widths[b.id] + ' · ' + width(b) + 'px' }));
        });
        select.value = current.id;
      }
      if (changes.length) {
        box.appendChild(pictures);
        box.appendChild(details);
        // Outside the scrolling list: these go too, so they must be in view.
        if (attachments.length) box.appendChild(el('div', { class:'also', text:'Also sends from the panel: ' +
          attachments.map(function(a) { return a.label; }).join('; ') }));
      }
      box.appendChild(error);
      box.appendChild(footer);
      if (!dialog.open) {
        if (dialog.showModal) dialog.showModal();
        else dialog.setAttribute('open', '');
      }
      (changes.length ? send : back).focus();
      check.ready = Promise.resolve();
      if (!changes.length) return;

      // The two trees have the same ids. Isolate their styles and keyframes.
      sides = [
        drawing(kit, doc, meta.baseline, pictures, 'Before', labels, warn),
        drawing(kit, doc, doc.root, pictures, 'After', labels, warn)
      ];
      changes.forEach(function(c) {
        var line = describe(c, labels, widths);
        var row = el('li', { tabindex:'0', 'data-change':c.id,
          onmouseenter:function() { outline(c.id); }, onmouseleave:function() { outline(null); },
          onfocus:function() { outline(c.id); }, onblur:function() { outline(null); }
        }, [el('strong', { text:line.label })]);
        line.parts.forEach(function(part) {
          row.appendChild(document.createTextNode(' · '));
          if (part.length <= 112) return row.appendChild(el('span', { text:part }));
          var short = part.slice(0, 109) + '…';
          var toggle = el('button', { type:'button', text:short, title:part, 'aria-expanded':'false',
            onfocus:function() { outline(c.id); }, onblur:function() { outline(null); },
            onclick:function() {
              var expand = toggle.getAttribute('aria-expanded') === 'false';
              toggle.setAttribute('aria-expanded', String(expand));
              toggle.textContent = expand ? part : short;
            }
          });
          row.appendChild(toggle);
        });
        list.appendChild(row);
      });

      var ready = false, sizeNote;
      function preview() {
        var w = width(current);
        sides.forEach(function(s) {
          if (s.width === w) return;
          s.width = w;
          s.frame.style.width = w + 'px';
        });
        // Only compare the original layout, after images settle. The
        // drawing's transform and overflowing children do not size the root.
        if (sizeNote) {
          sizeNote.remove();
          if (!notes.firstChild) notes.remove();
          sizeNote = null;
        }
        if (ready && meta.componentHeight && w === meta.componentWidth) {
          var root = sides[0].rendered.root, differences = [];
          var dx = root.offsetWidth - Math.round(w), dy = root.offsetHeight - Math.round(meta.componentHeight);
          if (Math.abs(dx) > 1) differences.push(Math.abs(dx) + 'px ' + (dx > 0 ? 'wider' : 'narrower'));
          if (Math.abs(dy) > 1) differences.push(Math.abs(dy) + 'px ' + (dy > 0 ? 'taller' : 'shorter'));
          if (differences.length) {
            sizeNote = notes.appendChild(document.createTextNode((notes.firstChild ? ' ' : '') +
              'Before is drawn ' + differences.join(' and ') + ' than the page.'));
            if (!notes.parentNode) details.insertBefore(notes, list);
          }
        }
        fit();
      }
      function fit() {
        // Measure once. Each track loses the same caption and gap in
        // either layout. Keep 6px clear on each edge of the picture.
        var space = pictures.clientWidth, room = pictures.clientHeight;
        var across = 2, down = 2;
        sides.forEach(function(s) {
          var caption = s.pane.parentNode.clientHeight - s.pane.clientHeight;
          s.w = Math.max(s.width, s.frame.scrollWidth);
          s.h = Math.max(1, s.frame.offsetHeight, s.frame.scrollHeight);
          across = Math.min(across, ((space - pictureGap) / 2 - 12) / s.w, (room - caption - 12) / s.h);
          down = Math.min(down, (space - 12) / s.w, ((room - pictureGap) / 2 - caption - 12) / s.h);
        });
        // A few pixels of rounding should not overturn a close match.
        var stacked = down > across * 1.05;
        var scale = stacked ? down : across;
        if (scale <= 0) return;
        if (pictures.classList.contains('stacked') !== stacked) pictures.classList.toggle('stacked', stacked);
        sides.forEach(function(s) {
          var transform = 'translate(' + -s.w * scale / 2 + 'px,' + -s.h * scale / 2 + 'px) scale(' + scale + ')';
          if (s.transform === transform) return;
          s.transform = transform;
          s.frame.style.transform = transform;
        });
      }
      preview();
      if (window.ResizeObserver) {
        // The size-contained grid gets its room from the dialog. Nothing
        // fit writes to its tracks or drawings can resize the grid.
        observer = new ResizeObserver(fit);
        observer.observe(pictures);
      } else {
        resize = fit;
        window.addEventListener('resize', fit);
      }
      check.ready = Promise.all(sides.map(function(side) { return side.ready; })).then(function() {
        if (!pictures.isConnected) return;
        ready = true;
        preview();
        outline(highlighted);
      });
    }
  };
})();
