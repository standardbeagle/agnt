// The message viewer, and the notes made on a message.
window.__devtool_part('outbox/message-viewer', [
  'outbox/shared', 'outbox/caught-messages', 'outbox/widgets', 'outbox/marking', 'outbox/outbox-styles'
], function(
  shared, caughtMessages, widgets, marking, outboxStyles
) {
  'use strict';

  var MARKER = 'agnt-outbox';
  var MAX_NOTES = 30;

  // ---- one rendered message -------------------------------------------------

  // createView puts message id in a frame under a layer. opts.onReady(doc) runs
  // once its document is there; the returned layer holds the marks.
  function createView(opts) {
    var stage = widgets.el('div', 'agnt-outbox-stage');
    var frame = widgets.el('iframe', 'agnt-outbox-frame');
    // No allow-scripts, allow-popups, allow-forms or allow-top-navigation.
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('tabindex', '-1');
    frame.title = opts.title;
    var layer = widgets.el('div', 'agnt-outbox-layer');
    stage.appendChild(frame);
    stage.appendChild(layer);
    var view = { stage: stage, frame: frame, layer: layer, doc: null, width: 0 };
    var viaText = false;

    function fit() {
      if (!view.doc || !view.doc.documentElement) return;
      var scroller = stage.parentNode;
      var top = scroller ? scroller.scrollTop : 0;
      frame.style.height = '0px';
      var h = Math.max(view.doc.documentElement.scrollHeight, view.doc.body ? view.doc.body.scrollHeight : 0);
      frame.style.height = Math.min(Math.max(h, 80), 20000) + 'px';
      if (scroller) scroller.scrollTop = top;
      if (opts.onLayout) opts.onLayout();
    }

    function fail(text) {
      view.doc = null;
      layer.textContent = '';
      layer.appendChild(widgets.el('p', 'agnt-outbox-fail', text));
    }

    frame.addEventListener('load', function() {
      var doc = null;
      try { doc = frame.contentDocument; } catch (e) { doc = null; }
      if (!doc || !doc.querySelector || !doc.querySelector('meta[name="' + MARKER + '"]')) {
        if (doc && doc.URL === 'about:blank' && !viaText) return;
        if (viaText) { fail('This message could not be shown.'); return; }
        // The app's service worker can answer a page load itself. Ask for
        // the document as data and show that, under the same policy.
        viaText = true;
        fetch(opts.src, { credentials: 'same-origin', cache: 'no-store' }).then(function(resp) {
          var policy = resp.headers.get('Content-Security-Policy') || '';
          return resp.text().then(function(body) {
            if (!resp.ok) throw new Error(widgets.squash(body).slice(0, 200));
            if (body.indexOf('name="' + MARKER + '"') < 0 || !policy) throw new Error('the app answered in agnt\'s place');
            var meta = document.createElement('meta');
            meta.setAttribute('http-equiv', 'Content-Security-Policy');
            meta.setAttribute('content', policy);
            frame.srcdoc = body.replace('<head>', '<head>' + meta.outerHTML);
          });
        }).catch(function(e) { fail('This message could not be shown: ' + e.message); });
        return;
      }
      view.doc = doc;
      fit();
      Array.prototype.forEach.call(doc.images, function(img) { if (!img.complete) { img.addEventListener('load', fit); img.addEventListener('error', fit); } });
      if (opts.onReady) opts.onReady(doc);
    });

    view.fit = fit;
    view.rectsOf = function(note) {
      if (!view.doc) return [];
      var node = null;
      try { node = view.doc.querySelector(note.full); } catch (e) { node = null; }
      if (!node) return [];
      var range = note.words ? marking.rangeFor(node, note.words) : null;
      return Array.prototype.slice.call(range ? range.getClientRects() : [node.getBoundingClientRect()]);
    };
    view.drawNotes = function(notes) {
      Array.prototype.forEach.call(layer.querySelectorAll('.agnt-outbox-mark'), function(m) { m.remove(); });
      notes.forEach(function(note, i) {
        if (!note.full || note.part !== opts.part) return;
        view.rectsOf(note).forEach(function(r, j) {
          var box = widgets.el('div', 'agnt-outbox-mark');
          place(box, r);
          if (j === 0) box.appendChild(widgets.el('span', 'agnt-outbox-num', String(i + 1)));
          layer.appendChild(box);
        });
      });
    };
    frame.src = opts.src;
    return view;
  }

  function place(box, r) {
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = r.width + 'px';
    box.style.height = r.height + 'px';
  }

  function viewURL(id, part, remote) {
    return '/__devtool_outbox/view/' + encodeURIComponent(id) + '?part=' + part + (remote ? '&remote=1' : '');
  }

  // ---- the viewer -----------------------------------------------------------

  function openViewer(id) {
    if (shared.viewer) closeViewer();
    var root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
    outboxStyles.adoptCss(root);
    shared.viewer = createViewer(root);
    shared.viewer.show(id);
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.push('outbox-viewer', closeViewer);
  }

  function closeViewer() {
    if (!shared.viewer) return;
    var v = shared.viewer;
    shared.viewer = null;
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('outbox-viewer');
    v.destroy();
  }

  function createViewer(root) {
    var current = null;   // the message's detail
    var currentId = '';
    var part = 'html';
    var phone = false;
    var remote = false;
    var comparing = '';   // id of the newer message shown beside this one
    var view = null;
    var views = [];
    var hover = null;
    var status = '';
    var checks = {};      // id -> { report, note, error, busy }
    var opener = root.activeElement || document.activeElement;

    var scrim = widgets.el('div', 'agnt-outbox-scrim');
    var box = widgets.el('div', 'agnt-outbox-viewer');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Outbox message');
    box.tabIndex = -1;
    var head = widgets.el('header', 'agnt-outbox-head');
    var banner = widgets.el('div', 'agnt-outbox-banner');
    banner.setAttribute('role', 'status');
    banner.hidden = true;
    var main = widgets.el('div', 'agnt-outbox-main');
    var paper = widgets.el('div', 'agnt-outbox-paper');
    var side = widgets.el('aside', 'agnt-outbox-side');
    side.setAttribute('aria-label', 'Corrections');
    main.appendChild(paper);
    main.appendChild(side);
    box.appendChild(head);
    box.appendChild(banner);
    box.appendChild(main);
    scrim.appendChild(box);
    scrim.addEventListener('click', function(e) { if (e.target === scrim) closeViewer(); });
    // Typing here is not for the page's or the panel's shortcuts. Escape still
    // reaches the overlay stack, which listens in the capture phase.
    box.addEventListener('keydown', function(e) {
      if (e.key === 'Tab') trapFocus(e);
      e.stopPropagation();
    });
    root.appendChild(scrim);

    function trapFocus(e) {
      var items = Array.prototype.filter.call(box.querySelectorAll('button, textarea'), function(n) { return !n.disabled && n.offsetParent !== null; });
      if (!items.length) return;
      var at = items.indexOf(box.getRootNode().activeElement);
      if (e.shiftKey && at <= 0) { e.preventDefault(); items[items.length - 1].focus(); }
      else if (!e.shiftKey && at === items.length - 1) { e.preventDefault(); items[0].focus(); }
    }

    function work() {
      if (!shared.marksFor[currentId]) shared.marksFor[currentId] = { notes: [], sent: false };
      return shared.marksFor[currentId];
    }

    function onResize() { views.forEach(function(v) { v.fit(); }); }
    window.addEventListener('resize', onResize);

    // newerVersion is the newest message made from the same template as the
    // one showing: each names the one before it (previous_id).
    function newerVersion() {
      var prev = {};
      shared.messages.forEach(function(m) { prev[m.id] = m.previous_id; });
      for (var i = 0; i < shared.messages.length; i++) {
        for (var id = prev[shared.messages[i].id], n = 0; id && n < 500; id = prev[id], n++) {
          if (id === currentId) return shared.messages[i];
        }
      }
      return null;
    }

    function show(id) {
      currentId = id;
      current = null;
      comparing = '';
      remote = false;
      status = '';
      head.textContent = '';
      head.appendChild(widgets.el('h2', 'agnt-outbox-title', 'Loading…'));
      head.appendChild(closeButton());
      paper.textContent = '';
      side.textContent = '';
      box.focus({ preventScroll: true });
      caughtMessages.request('get', { id: id }).then(function(detail) {
        if (currentId !== id || shared.viewer !== api) return;
        current = detail;
        part = detail.has_html ? 'html' : 'text';
        render();
      }, function(e) {
        if (currentId !== id) return;
        paper.textContent = '';
        var p = widgets.el('p', 'agnt-outbox-fail', 'This message could not be opened: ' + e.message);
        p.setAttribute('role', 'alert');
        paper.appendChild(p);
      });
    }

    function closeButton() {
      return widgets.button('Close', closeViewer, { variant: 'ghost', cls: 'agnt-outbox-close', title: 'Close (Esc)' });
    }

    function segment(label, on, set, title) {
      var b = widgets.button(label, function() { if (!on) { set(); render(); } }, { variant: 'ghost', title: title });
      b.setAttribute('aria-pressed', String(on));
      return b;
    }

    function render() {
      renderHead();
      renderBanner();
      renderPaper();
      renderSide();
    }

    function renderHead() {
      var m = current.message;
      head.textContent = '';
      var text = widgets.el('div', 'agnt-outbox-headtext');
      text.appendChild(widgets.el('h2', 'agnt-outbox-title', m.subject || '(no subject)'));
      var line = [];
      if (m.from) line.push('from ' + m.from);
      if (widgets.recipients(m)) line.push('to ' + widgets.recipients(m));
      if ((m.cc || []).length) line.push('cc ' + m.cc.join(', '));
      if ((m.bcc || []).length) line.push('bcc ' + m.bcc.join(', '));
      line.push(widgets.clock(m.received_at));
      text.appendChild(widgets.el('p', 'agnt-outbox-note', line.join('  ·  ')));
      var extra = (m.warnings || []).slice();
      if ((m.attachments || []).length) {
        extra.push('Attached: ' + m.attachments.map(function(a) { return (a.name || a.type) + ' (' + Math.max(1, Math.round(a.size / 1024)) + ' KB)'; }).join(', '));
      }
      if (current.images.relative) extra.push(current.images.relative + ' image' + (current.images.relative === 1 ? ' has' : 's have') + ' no host in the address, so a mail app cannot load ' + (current.images.relative === 1 ? 'it' : 'them'));
      extra.forEach(function(x) { text.appendChild(widgets.el('p', 'agnt-outbox-note', x)); });
      head.appendChild(text);

      var tools = widgets.el('div', 'agnt-outbox-tools');
      if (!comparing) {
        var seg = widgets.el('div', 'agnt-outbox-seg');
        if (current.has_html) seg.appendChild(segment('HTML', part === 'html', function() { part = 'html'; }, 'The message as a mail app shows it'));
        seg.appendChild(segment('Text', part === 'text', function() { part = 'text'; }, 'The plain text version'));
        if ((m.headers || []).length) seg.appendChild(segment('Headers', part === 'headers', function() { part = 'headers'; }, 'The message headers'));
        if (m.kind === 'email') seg.appendChild(segment('Checks', part === 'checks', function() { part = 'checks'; runCheck(false); }, 'Links, email-client compatibility and spam score'));
        tools.appendChild(seg);
      }
      if (part !== 'headers' && part !== 'checks') {
        var width = widgets.el('div', 'agnt-outbox-seg');
        width.appendChild(segment('Wide', !phone, function() { phone = false; }, 'Full width'));
        width.appendChild(segment('Phone', phone, function() { phone = true; }, 'Phone width, 375 pixels'));
        tools.appendChild(width);
      }
      if (current.images.blocked && part === 'html' && !comparing) {
        var n = current.images.blocked;
        var load = widgets.button(remote ? 'Images loaded' : 'Load ' + n + ' remote image' + (n === 1 ? '' : 's'), function() { remote = true; render(); }, { title: 'Their hosts will see that the message was opened' });
        load.disabled = remote;
        tools.appendChild(load);
      }
      tools.appendChild(closeButton());
      head.appendChild(tools);
    }

    function renderBanner() {
      var newer = current && newerVersion();
      banner.textContent = '';
      banner.hidden = !newer && !comparing;
      if (banner.hidden) return;
      if (comparing) {
        banner.appendChild(widgets.el('span', null, 'Before and after'));
        banner.appendChild(widgets.button('Back to the message', function() { comparing = ''; render(); }));
        banner.appendChild(widgets.button('Open the new one', function() { show(comparing); }));
        return;
      }
      banner.appendChild(widgets.el('span', null, 'A newer version arrived at ' + widgets.clock(newer.received_at) + '.'));
      banner.appendChild(widgets.button('Compare', function() { comparing = newer.id; render(); }, { variant: 'primary' }));
      banner.appendChild(widgets.button('Open it', function() { show(newer.id); }));
    }

    function renderPaper() {
      views = [];
      view = null;
      hover = null;
      paper.textContent = '';
      box.toggleAttribute('data-compare', !!comparing);
      if (comparing) {
        var after = shared.messages.filter(function(m) { return m.id === comparing; })[0];
        if (!after) { comparing = ''; render(); return; }
        pair('Before', current.message, true);
        pair('After', after, false);
        return;
      }
      if (part === 'checks') {
        renderChecks();
        return;
      }
      if (part === 'headers') {
        var table = widgets.el('table', 'agnt-outbox-headers');
        current.message.headers.forEach(function(h) {
          var tr = widgets.el('tr');
          tr.appendChild(widgets.el('th', null, h.name));
          tr.appendChild(widgets.el('td', null, h.value));
          table.appendChild(tr);
        });
        paper.appendChild(table);
        return;
      }
      view = createView({
        src: viewURL(currentId, part, remote), part: part, title: 'Message: ' + widgets.titleOf(current.message),
        onReady: draw, onLayout: draw
      });
      view.stage.toggleAttribute('data-phone', phone);
      listen(view);
      views.push(view);
      paper.appendChild(view.stage);
    }

    // runCheck asks for the message's checks once (again when asked).
    function runCheck(again) {
      var id = currentId;
      var c = checks[id];
      if (c && (c.busy || (c.report && !again))) return;
      checks[id] = { busy: true };
      caughtMessages.request('check', { id: id }).then(function(r) {
        checks[id] = { report: r };
        if (currentId === id && part === 'checks' && shared.viewer === api) renderPaper();
      }, function(e) {
        checks[id] = { error: e.message };
        if (currentId === id && part === 'checks' && shared.viewer === api) renderPaper();
      });
    }

    function renderChecks() {
      var c = checks[currentId] || {};
      var wrap = widgets.el('div', 'agnt-outbox-checks');
      wrap.setAttribute('aria-live', 'polite');
      paper.appendChild(wrap);
      if (c.busy || (!c.report && !c.error)) {
        wrap.appendChild(widgets.el('p', 'agnt-outbox-note', 'Checking links (HEAD requests, as a mail scanner makes them), compatibility and spam…'));
        return;
      }
      var again = widgets.button('Check again', function() { runCheck(true); renderPaper(); });
      if (c.error) {
        var f = widgets.el('p', 'agnt-outbox-fail', 'The checks did not run: ' + c.error);
        f.setAttribute('role', 'alert');
        wrap.appendChild(f);
        wrap.appendChild(again);
        return;
      }
      var r = c.report;
      var top = widgets.el('div', 'agnt-outbox-bar');
      var sum = widgets.el('ul', 'agnt-outbox-summary');
      (r.summary || []).forEach(function(line) { sum.appendChild(widgets.el('li', null, line)); });
      top.appendChild(sum);
      top.appendChild(again);
      wrap.appendChild(top);

      wrap.appendChild(widgets.el('h3', 'agnt-outbox-coltitle', 'Links'));
      (r.links.notes || []).forEach(function(n) { wrap.appendChild(widgets.el('p', 'agnt-outbox-note', n)); });
      var links = r.links.links || [];
      if (!links.length) wrap.appendChild(widgets.el('p', 'agnt-outbox-note', 'No links or images.'));
      else {
        var lt = widgets.el('table', 'agnt-outbox-check');
        links.forEach(function(l) {
          var tr = widgets.el('tr');
          var res = widgets.el('td', 'agnt-outbox-result', l.result);
          res.setAttribute('data-result', l.result);
          tr.appendChild(res);
          var td = widgets.el('td');
          td.appendChild(widgets.el('div', 'agnt-outbox-url', (l.kind === 'image' ? 'Image ' : '') + (l.url || '(empty)')));
          if (l.text) td.appendChild(widgets.el('div', 'agnt-outbox-note', 'Text: ' + l.text));
          var how = [];
          if (l.status) how.push('HTTP ' + l.status);
          if (l.target) how.push('leads to ' + l.target);
          else if ((l.redirects || []).length) how.push('redirects to ' + l.redirects[l.redirects.length - 1]);
          if (how.length) td.appendChild(widgets.el('div', 'agnt-outbox-note', how.join(' · ')));
          (l.problems || []).forEach(function(p) { td.appendChild(widgets.el('div', 'agnt-outbox-problem', p)); });
          tr.appendChild(td);
          lt.appendChild(tr);
        });
        wrap.appendChild(lt);
      }

      wrap.appendChild(widgets.el('h3', 'agnt-outbox-coltitle', 'Email clients'));
      var cr = r.compatibility || {};
      if (cr.error) wrap.appendChild(widgets.el('p', 'agnt-outbox-note', cr.error));
      else {
        var ct = widgets.el('table', 'agnt-outbox-check');
        var clients = cr.clients || [];
        var full = 0, worst = null;
        clients.forEach(function(cl) {
          if (cl.unsupported && (!worst || cl.unsupported > worst.unsupported)) worst = cl;
          var tr = widgets.el('tr');
          tr.appendChild(widgets.el('th', null, cl.name));
          var td = widgets.el('td');
          if (!cl.unsupported && !cl.partial && !cl.unknown) {
            full++;
            td.appendChild(widgets.el('div', 'agnt-outbox-note', 'Everything used is supported'));
          }
          if (cl.unsupported) td.appendChild(widgets.el('div', 'agnt-outbox-problem', 'Not supported (' + cl.unsupported + '): ' + (cl.unsupported_features || []).join(', ')));
          if (cl.partial) td.appendChild(widgets.el('div', 'agnt-outbox-note', 'Partly supported (' + cl.partial + '): ' + (cl.partial_features || []).join(', ')));
          if (cl.unknown) td.appendChild(widgets.el('div', 'agnt-outbox-note', 'Support unknown or not tested (' + cl.unknown + '): ' + (cl.unknown_features || []).join(', ')));
          tr.appendChild(td);
          ct.appendChild(tr);
        });
        var overall = full + ' of ' + clients.length + ' clients support everything this email uses';
        if (worst) overall += '; the most problems are in ' + worst.name + ' (' + worst.unsupported + ' not supported)';
        wrap.appendChild(widgets.el('p', 'agnt-outbox-note', overall));
        wrap.appendChild(ct);

        if (cr.features && cr.features.length) {
          wrap.appendChild(widgets.el('h3', 'agnt-outbox-coltitle', 'Features used'));
          var features = widgets.el('ul');
          cr.features.forEach(function(feature) {
            var item = widgets.el('li');
            var title = widgets.el('span', null, feature.title);
            if (typeof feature.url === 'string' && feature.url.startsWith('https://www.caniemail.com/')) {
              title = widgets.el('a', null, feature.title);
              title.href = feature.url;
              title.target = '_blank';
              title.rel = 'noopener noreferrer';
            }
            item.appendChild(title);
            item.appendChild(widgets.el('span', null, ' (' + feature.count + ')'));
            clients.forEach(function(cl) {
              var support = feature.support && feature.support[cl.name];
              if (support && support.indexOf('supported') !== 0) {
                item.appendChild(widgets.el('div', 'agnt-outbox-note', cl.name + ': ' + support));
              }
            });
            features.appendChild(item);
          });
          wrap.appendChild(features);
        }
        if (cr.not_checked) wrap.appendChild(widgets.el('p', 'agnt-outbox-note', 'Not checked: ' + cr.not_checked + '.'));
        if (cr.data) wrap.appendChild(widgets.el('p', 'agnt-outbox-note', 'Source: ' + cr.data + '.'));
      }

      wrap.appendChild(widgets.el('h3', 'agnt-outbox-coltitle', 'Spam score'));
      var sp = r.spam || {};
      if (!sp.available) wrap.appendChild(widgets.el('p', 'agnt-outbox-note', sp.reason || 'The spam check did not run.'));
      else {
        wrap.appendChild(widgets.el('p', sp.spam ? 'agnt-outbox-problem' : 'agnt-outbox-note',
          'SpamAssassin: ' + sp.score + ' (' + (sp.spam ? 'at or above' : 'below') + ' the threshold ' + sp.threshold + ')'));
        var st = widgets.el('table', 'agnt-outbox-check');
        (sp.rules || []).forEach(function(rule) {
          var tr = widgets.el('tr');
          tr.appendChild(widgets.el('td', 'agnt-outbox-result', String(rule.points)));
          tr.appendChild(widgets.el('td', null, rule.name + ': ' + rule.description));
          st.appendChild(tr);
        });
        wrap.appendChild(st);
      }
    }

    function pair(label, m, marked) {
      var col = widgets.el('section', 'agnt-outbox-col');
      col.appendChild(widgets.el('h3', 'agnt-outbox-coltitle', label + ', ' + widgets.clock(m.received_at)));
      var p = current.has_html ? 'html' : 'text';
      var v = createView({
        src: viewURL(m.id, p, false), part: p, title: label + ': ' + widgets.titleOf(m),
        onReady: marks, onLayout: marks
      });
      function marks() { if (marked) v.drawNotes(work().notes); }
      v.stage.toggleAttribute('data-phone', phone);
      v.layer.style.cursor = 'default';
      col.appendChild(v.stage);
      views.push(v);
      paper.appendChild(col);
    }

    function draw() { if (view) view.drawNotes(work().notes); }

    // Click marks the element under the pointer; a drag marks the words.
    function listen(v) {
      var down = null;
      function at(e) {
        // The shell can be scaled (CSS zoom); the message counts in its own pixels.
        var r = v.frame.getBoundingClientRect(), z = (r.width && v.frame.offsetWidth / r.width) || 1;
        return { x: (e.clientX - r.left) * z, y: (e.clientY - r.top) * z };
      }
      function outline(rects) {
        Array.prototype.forEach.call(v.layer.querySelectorAll('.agnt-outbox-hover'), function(h) { h.remove(); });
        rects.forEach(function(r) { var h = widgets.el('div', 'agnt-outbox-hover'); place(h, r); v.layer.appendChild(h); });
      }
      v.layer.addEventListener('pointerdown', function(e) {
        if (!v.doc || e.button) return;
        e.preventDefault();
        down = at(e);
        down.caret = marking.caretAt(v.doc, down.x, down.y);
        if (v.layer.setPointerCapture) { try { v.layer.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ } }
      });
      v.layer.addEventListener('pointermove', function(e) {
        if (!v.doc) return;
        var p = at(e);
        if (down && far(down, p)) {
          hover = marking.rangeBetween(v.doc, down.caret, marking.caretAt(v.doc, p.x, p.y));
          outline(hover ? Array.prototype.slice.call(hover.getClientRects()) : []);
          return;
        }
        var node = v.doc.elementFromPoint(p.x, p.y);
        outline(node && markable(node) ? [node.getBoundingClientRect()] : []);
      });
      v.layer.addEventListener('pointerleave', function() { if (!down) outline([]); });
      v.layer.addEventListener('pointercancel', function() { down = null; hover = null; outline([]); });
      v.layer.addEventListener('pointerup', function(e) {
        if (!v.doc || !down) return;
        var p = at(e);
        var dragged = far(down, p) ? marking.rangeBetween(v.doc, down.caret, marking.caretAt(v.doc, p.x, p.y)) : null;
        var moved = far(down, p);
        down = null;
        outline([]);
        if (dragged && widgets.squash(dragged.toString())) {
          var holder = dragged.commonAncestorContainer;
          if (holder.nodeType !== 1) holder = holder.parentNode;
          addNote(holder, widgets.squash(dragged.toString()));
        } else if (!moved) {
          var node = v.doc.elementFromPoint(p.x, p.y);
          if (node && markable(node)) addNote(node, '');
        }
      });
    }

    function far(a, b) { return Math.abs(a.x - b.x) > 4 || Math.abs(a.y - b.y) > 4; }
    function markable(node) { return node.nodeName !== 'HTML' && node.nodeName !== 'BODY'; }

    function addNote(node, words) {
      var w = work();
      if (w.notes.length >= MAX_NOTES) { status = 'At most ' + MAX_NOTES + ' corrections fit in one message. Send these first.'; renderSide(); return; }
      if (w.sent) { w.notes = []; w.sent = false; }
      status = '';
      var note = { id: ++shared.noteSeq, part: part, note: '' };
      if (node) {
        note.words = words;
        note.text = (words || marking.textOf(node)).slice(0, 300);
        note.path = marking.shortPath(node);
        note.full = marking.pathTo(node);
      }
      w.notes.push(note);
      draw();
      renderSide();
      var field = side.querySelector('textarea[data-note="' + note.id + '"]');
      if (field) field.focus({ preventScroll: false });
    }

    function renderSide() {
      var w = work();
      side.textContent = '';
      side.appendChild(widgets.el('h3', 'agnt-outbox-coltitle', w.sent ? 'Corrections sent' : 'Corrections'));
      if (!w.notes.length) {
        side.appendChild(widgets.el('p', 'agnt-outbox-note', part === 'headers'
          ? 'Switch to HTML or Text to mark a part of the message.'
          : 'Click a part of the message, or drag over some words, then write what is wrong.'));
      }
      var list = widgets.el('ol', 'agnt-outbox-notes');
      w.notes.forEach(function(note, i) {
        var li = widgets.el('li', 'agnt-outbox-item');
        li.appendChild(widgets.el('span', 'agnt-outbox-num', String(i + 1)));
        var body = widgets.el('div', 'agnt-outbox-itembody');
        body.appendChild(widgets.el('p', 'agnt-outbox-quote', note.full ? note.text || '(no text here)' : 'The whole message'));
        if (w.sent) {
          body.appendChild(widgets.el('p', 'agnt-outbox-said', note.note));
        } else {
          var field = widgets.el('textarea', 'agnt-outbox-field');
          field.rows = 2;
          field.value = note.note;
          field.maxLength = 1000;
          field.placeholder = 'What should it say or look like?';
          field.setAttribute('aria-label', 'Correction ' + (i + 1));
          field.setAttribute('data-note', String(note.id));
          field.addEventListener('input', function() { note.note = field.value; });
          field.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
          });
          body.appendChild(field);
          body.appendChild(widgets.button('Remove', function() {
            w.notes.splice(w.notes.indexOf(note), 1);
            draw();
            renderSide();
          }, { variant: 'ghost', title: 'Remove correction ' + (i + 1) }));
        }
        li.appendChild(body);
        list.appendChild(li);
      });
      side.appendChild(list);
      var foot = widgets.el('div', 'agnt-outbox-foot');
      if (!w.sent && !comparing) {
        foot.appendChild(widgets.button('Note on the whole message', function() { addNote(null, ''); }, { variant: 'ghost' }));
        var go = widgets.button('Send to your AI', send, { variant: 'primary', cls: 'agnt-outbox-send', title: 'Ctrl+Enter' });
        go.disabled = !w.notes.length;
        foot.appendChild(go);
      }
      var say = widgets.el('p', 'agnt-outbox-note agnt-outbox-status', status);
      say.setAttribute('role', 'status');
      foot.appendChild(say);
      side.appendChild(foot);
    }

    var sending = false;
    function send() {
      var w = work();
      if (sending || w.sent || !w.notes.length) return;
      var empty = w.notes.filter(function(n) { return !widgets.squash(n.note); })[0];
      if (empty) {
        status = 'Correction ' + (w.notes.indexOf(empty) + 1) + ' has no text yet.';
        renderSide();
        side.querySelector('textarea[data-note="' + empty.id + '"]').focus();
        return;
      }
      sending = true;
      var id = currentId;
      var m = current.message;
      var thread = (window.__devtool_indicator_internal || {}).thread;
      var count = w.notes.length;
      var clientId = thread ? thread.addUserMessage(count + (count === 1 ? ' correction' : ' corrections') + ' on “' + widgets.titleOf(m) + '”', 0, []) : '';
      caughtMessages.request('notes', {
        id: id, client_id: clientId,
        notes: w.notes.map(function(n) { return { text: n.text || '', path: n.path || '', note: n.note }; })
      }).then(function() {
        w.sent = true;
        status = 'Sent. When the app sends this message again, the new one is offered here.';
      }, function(e) {
        status = 'Not sent: ' + e.message;
        if (thread) thread.handleAck({ client_id: clientId, status: 'failed', error: e.message });
      }).then(function() {
        sending = false;
        if (shared.viewer === api && currentId === id) renderSide();
      });
    }

    var api = {
      show: show,
      // A list arrived: only the banner can change, so a half-written note and
      // the scroll position stay.
      onList: function() { if (current && !comparing) renderBanner(); },
      destroy: function() {
        window.removeEventListener('resize', onResize);
        scrim.remove();
        if (opener && opener.isConnected && opener.focus) opener.focus({ preventScroll: true });
      }
    };
    return api;
  }

  return {
    openViewer: openViewer,
    closeViewer: closeViewer
  };
});
