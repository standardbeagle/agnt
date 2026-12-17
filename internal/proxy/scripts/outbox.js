// Outbox: the email and notifications the app sent, caught by agnt and shown
// in the panel (chrome role). See internal/proxy/outbox.go for the server side.
//
// The tab exists only while the project's outbox is on (outbox_state). A
// message opens in a viewer over the page: click a part of it, or drag over
// some words, write what is wrong, and send the numbered corrections to your
// AI. When the app sends the same message again, the two are offered side by
// side.
//
// A message is untrusted content. It is rendered by the proxy into a document
// with its own policy, inside a frame that cannot run scripts. A layer above
// the frame takes every click, so nothing in the message can be pressed and no
// link is followed. Everything this file puts in the panel itself is text.
(function() {
  'use strict';

  if (window.__devtool_outbox) return;

  var core = window.__devtool_core;
  var kit = window.__devtoolKit;
  var T = window.__devtoolTokens;
  var V = (T && T.vars) || {};

  var MARKER = 'agnt-outbox';
  var MAX_NOTES = 30;
  var KIND_LABEL = { email: 'Email', notification: 'Notification', sms: 'SMS', push: 'Push', chat: 'Chat' };

  var outbox = { active: false, count: 0, unread: 0 };
  var messages = [];
  var loaded = false;
  var listError = '';
  var tabRoot = null;   // the tab's container while it is showing
  var viewer = null;    // the open viewer
  var marksFor = {};    // message id -> { notes: [...], sent: bool }
  var noteSeq = 0;

  // ---- transport ------------------------------------------------------------

  var pending = {};
  var reqCounter = 0;

  function request(action, params) {
    return new Promise(function(resolve, reject) {
      var id = 'outbox_' + Date.now().toString(36) + '_' + (++reqCounter);
      var timer = setTimeout(function() {
        delete pending[id];
        reject(new Error('agnt did not answer in time'));
      }, 15000);
      pending[id] = { resolve: resolve, reject: reject, timer: timer };
      if (!core || core.send('outbox_request', { request_id: id, action: action, params: params || {} }) === false) {
        clearTimeout(timer);
        delete pending[id];
        reject(new Error('agnt is not connected'));
      }
    });
  }

  function onMessage(message) {
    if (!message) return;
    if (message.type === 'outbox_state') onState(message.payload || {});
    if (message.type !== 'outbox_response') return;
    var p = pending[message.request_id];
    if (!p) return;
    clearTimeout(p.timer);
    delete pending[message.request_id];
    if (message.error) p.reject(new Error(message.error));
    else p.resolve(message.result);
  }

  function onState(next) {
    var before = outbox;
    outbox = next;
    if (!next.active) {
      messages = [];
      loaded = false;
      if (viewer) closeViewer();
    }
    try { document.dispatchEvent(new CustomEvent('devtool:outbox', { detail: { state: next, arrived: !!(before.active && next.latest && next.latest !== before.latest) } })); } catch (e) { /* no listeners */ }
    if (next.active && (tabRoot || viewer)) refresh();
  }

  var refreshing = false;
  var again = false;
  function refresh() {
    if (refreshing) { again = true; return; }
    refreshing = true;
    request('list').then(function(r) {
      messages = (r && r.messages) || [];
      listError = '';
    }, function(e) {
      listError = e.message;
    }).then(function() {
      loaded = true;
      refreshing = false;
      renderTab();
      if (viewer) viewer.onList();
      if (again) { again = false; refresh(); }
    });
  }

  // ---- small DOM helpers ----------------------------------------------------

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  function button(label, onClick, opts) {
    var o = opts || {};
    var b = el('button', 'agnt-btn' + (o.cls ? ' ' + o.cls : ''), label);
    b.type = 'button';
    b.setAttribute('data-variant', o.variant || 'secondary');
    b.setAttribute('data-size', 'sm');
    if (o.title) b.title = o.title;
    b.addEventListener('click', function(e) { e.stopPropagation(); onClick(e); });
    return b;
  }

  function clock(iso) {
    var d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function squash(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

  function titleOf(m) { return m.subject || m.preview || '(no subject)'; }

  function recipients(m) { return (m.to || []).join(', '); }

  // ---- the tab --------------------------------------------------------------

  function mountTab(container) {
    adoptCss(container);
    tabRoot = el('div', 'agnt-outbox');
    container.appendChild(tabRoot);
    renderTab();
    refresh();
  }

  function unmountTab() { tabRoot = null; }

  function renderTab() {
    if (!tabRoot) return;
    var keep = tabRoot.scrollTop;
    var focused = tabRoot.getRootNode().activeElement;
    var focusId = focused && tabRoot.contains(focused) ? focused.getAttribute('data-id') : null;
    tabRoot.textContent = '';
    if (listError) {
      var err = el('p', 'agnt-outbox-note', 'The outbox could not be read: ' + listError + '. ');
      err.setAttribute('role', 'alert');
      err.appendChild(button('Try again', refresh));
      tabRoot.appendChild(err);
      return;
    }
    if (outbox.refused) {
      tabRoot.appendChild(el('p', 'agnt-outbox-note', outbox.refused + ' refused: ' + (outbox.last_refusal || 'see the log')));
    }
    if (!messages.length) {
      tabRoot.appendChild(el('p', 'agnt-outbox-empty', loaded ? 'Nothing sent yet.' : 'Loading…'));
      if (loaded) {
        tabRoot.appendChild(el('p', 'agnt-outbox-note', 'Email from scripts agnt started lands here instead of being delivered' +
          (outbox.smtp_addr ? ' (mail server ' + outbox.smtp_addr + ')' : '') + '. A script that was already running needs a restart.'));
      }
      return;
    }
    var bar = el('div', 'agnt-outbox-bar');
    bar.appendChild(el('span', 'agnt-outbox-note', messages.length + (messages.length === 1 ? ' message' : ' messages') + ', none delivered'));
    bar.appendChild(button('Clear', function() {
      request('clear').then(function() { marksFor = {}; refresh(); }, function(e) { listError = e.message; renderTab(); });
    }, { variant: 'ghost', title: 'Forget all caught messages' }));
    tabRoot.appendChild(bar);
    var list = el('ul', 'agnt-outbox-list');
    messages.forEach(function(m) {
      var li = el('li');
      var row = el('button', 'agnt-outbox-row');
      row.type = 'button';
      row.setAttribute('data-id', m.id);
      if (m.unread) row.setAttribute('data-unread', '');
      var top = el('span', 'agnt-outbox-row-top');
      top.appendChild(el('span', 'agnt-outbox-kind', KIND_LABEL[m.kind] || m.kind));
      top.appendChild(el('span', 'agnt-outbox-to', recipients(m) ? 'to ' + recipients(m) : m.from || ''));
      top.appendChild(el('span', 'agnt-outbox-time', clock(m.received_at)));
      row.appendChild(top);
      row.appendChild(el('span', 'agnt-outbox-subject', titleOf(m)));
      if (m.preview && m.subject) row.appendChild(el('span', 'agnt-outbox-preview', m.preview));
      if (m.unread) row.appendChild(el('span', 'agnt-outbox-sr', 'unread'));
      row.addEventListener('click', function(e) { e.stopPropagation(); openViewer(m.id); });
      li.appendChild(row);
      list.appendChild(li);
    });
    tabRoot.appendChild(list);
    tabRoot.scrollTop = keep;
    if (focusId) {
      var back = list.querySelector('[data-id="' + focusId + '"]');
      if (back) back.focus({ preventScroll: true });
    }
  }

  // ---- text positions in the rendered message -------------------------------

  // collapsed walks the text under root and returns it with runs of white
  // space made one space, plus the node and offset each character came from.
  function collapsed(root) {
    var text = '';
    var at = [];
    var walker = root.ownerDocument.createTreeWalker(root, 4 /* SHOW_TEXT */);
    var n;
    while ((n = walker.nextNode())) {
      if (/^(STYLE|TITLE)$/.test(n.parentNode.nodeName)) continue;
      for (var i = 0; i < n.data.length; i++) {
        var c = /\s/.test(n.data[i]) ? ' ' : n.data[i];
        if (c === ' ' && (text === '' || text[text.length - 1] === ' ')) continue;
        text += c;
        at.push([n, i]);
      }
    }
    return { text: text, at: at };
  }

  // rangeFor finds words again in a document that was loaded anew.
  function rangeFor(root, words) {
    var c = collapsed(root);
    var i = c.text.indexOf(words);
    if (i < 0 || !words) return null;
    var r = root.ownerDocument.createRange();
    r.setStart(c.at[i][0], c.at[i][1]);
    var last = c.at[i + words.length - 1];
    r.setEnd(last[0], last[1] + 1);
    return r;
  }

  function step(node, short) {
    var tag = node.nodeName.toLowerCase();
    if (short && node.id) return tag + '#' + node.id;
    var same = 0;
    var pos = 0;
    for (var s = node.parentNode ? node.parentNode.firstElementChild : null; s; s = s.nextElementSibling) {
      if (s.nodeName === node.nodeName) { same++; if (s === node) pos = same; }
    }
    var cls = short && node.classList && node.classList.length ? '.' + node.classList[0] : '';
    return tag + cls + (same > 1 ? ':nth-of-type(' + pos + ')' : '');
  }

  // pathTo is the full path that finds node again; shortPath is the end of it,
  // for a person or an AI looking for the place in a template.
  function pathTo(node) {
    var parts = [];
    for (var n = node; n && n.nodeType === 1 && n.nodeName !== 'HTML'; n = n.parentNode) parts.unshift(step(n, false));
    return parts.join(' > ');
  }

  function shortPath(node) {
    var parts = [];
    for (var n = node; n && n.nodeType === 1 && n.nodeName !== 'BODY' && n.nodeName !== 'HTML' && parts.length < 4; n = n.parentNode) {
      parts.unshift(step(n, true));
      if (n.id) break;
    }
    return parts.join(' > ') || 'body';
  }

  function textOf(node) {
    var img = node.nodeName === 'IMG' ? node : null;
    if (img) return img.alt ? 'image: ' + img.alt : 'image without alternative text';
    return squash(collapsed(node).text);
  }

  function caretAt(doc, x, y) {
    if (doc.caretPositionFromPoint) {
      var p = doc.caretPositionFromPoint(x, y);
      return p ? { node: p.offsetNode, offset: p.offset } : null;
    }
    var r = doc.caretRangeFromPoint ? doc.caretRangeFromPoint(x, y) : null;
    return r ? { node: r.startContainer, offset: r.startOffset } : null;
  }

  function rangeBetween(doc, a, b) {
    if (!a || !b) return null;
    var r = doc.createRange();
    r.setStart(a.node, a.offset);
    r.setEnd(b.node, b.offset);
    if (r.collapsed) { // dragged backwards
      r.setStart(b.node, b.offset);
      r.setEnd(a.node, a.offset);
    }
    return r.collapsed ? null : r;
  }

  // ---- one rendered message -------------------------------------------------

  // createView puts message id in a frame under a layer. opts.onReady(doc) runs
  // once its document is there; the returned layer holds the marks.
  function createView(opts) {
    var stage = el('div', 'agnt-outbox-stage');
    var frame = el('iframe', 'agnt-outbox-frame');
    // No allow-scripts, allow-popups, allow-forms or allow-top-navigation.
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('tabindex', '-1');
    frame.title = opts.title;
    var layer = el('div', 'agnt-outbox-layer');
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
      layer.appendChild(el('p', 'agnt-outbox-fail', text));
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
            if (!resp.ok) throw new Error(squash(body).slice(0, 200));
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
      var range = note.words ? rangeFor(node, note.words) : null;
      return Array.prototype.slice.call(range ? range.getClientRects() : [node.getBoundingClientRect()]);
    };
    view.drawNotes = function(notes) {
      Array.prototype.forEach.call(layer.querySelectorAll('.agnt-outbox-mark'), function(m) { m.remove(); });
      notes.forEach(function(note, i) {
        if (!note.full || note.part !== opts.part) return;
        view.rectsOf(note).forEach(function(r, j) {
          var box = el('div', 'agnt-outbox-mark');
          place(box, r);
          if (j === 0) box.appendChild(el('span', 'agnt-outbox-num', String(i + 1)));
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
    if (viewer) closeViewer();
    var root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
    adoptCss(root);
    viewer = createViewer(root);
    viewer.show(id);
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.push('outbox-viewer', closeViewer);
  }

  function closeViewer() {
    if (!viewer) return;
    var v = viewer;
    viewer = null;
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

    var scrim = el('div', 'agnt-outbox-scrim');
    var box = el('div', 'agnt-outbox-viewer');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Outbox message');
    box.tabIndex = -1;
    var head = el('header', 'agnt-outbox-head');
    var banner = el('div', 'agnt-outbox-banner');
    banner.setAttribute('role', 'status');
    banner.hidden = true;
    var main = el('div', 'agnt-outbox-main');
    var paper = el('div', 'agnt-outbox-paper');
    var side = el('aside', 'agnt-outbox-side');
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
      if (!marksFor[currentId]) marksFor[currentId] = { notes: [], sent: false };
      return marksFor[currentId];
    }

    function onResize() { views.forEach(function(v) { v.fit(); }); }
    window.addEventListener('resize', onResize);

    // newerVersion is the newest message made from the same template as the
    // one showing: each names the one before it (previous_id).
    function newerVersion() {
      var prev = {};
      messages.forEach(function(m) { prev[m.id] = m.previous_id; });
      for (var i = 0; i < messages.length; i++) {
        for (var id = prev[messages[i].id], n = 0; id && n < 500; id = prev[id], n++) {
          if (id === currentId) return messages[i];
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
      head.appendChild(el('h2', 'agnt-outbox-title', 'Loading…'));
      head.appendChild(closeButton());
      paper.textContent = '';
      side.textContent = '';
      box.focus({ preventScroll: true });
      request('get', { id: id }).then(function(detail) {
        if (currentId !== id || viewer !== api) return;
        current = detail;
        part = detail.has_html ? 'html' : 'text';
        render();
      }, function(e) {
        if (currentId !== id) return;
        paper.textContent = '';
        var p = el('p', 'agnt-outbox-fail', 'This message could not be opened: ' + e.message);
        p.setAttribute('role', 'alert');
        paper.appendChild(p);
      });
    }

    function closeButton() {
      return button('Close', closeViewer, { variant: 'ghost', cls: 'agnt-outbox-close', title: 'Close (Esc)' });
    }

    function segment(label, on, set, title) {
      var b = button(label, function() { if (!on) { set(); render(); } }, { variant: 'ghost', title: title });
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
      var text = el('div', 'agnt-outbox-headtext');
      text.appendChild(el('h2', 'agnt-outbox-title', m.subject || '(no subject)'));
      var line = [];
      if (m.from) line.push('from ' + m.from);
      if (recipients(m)) line.push('to ' + recipients(m));
      if ((m.cc || []).length) line.push('cc ' + m.cc.join(', '));
      if ((m.bcc || []).length) line.push('bcc ' + m.bcc.join(', '));
      line.push(clock(m.received_at));
      text.appendChild(el('p', 'agnt-outbox-note', line.join('  ·  ')));
      var extra = (m.warnings || []).slice();
      if ((m.attachments || []).length) {
        extra.push('Attached: ' + m.attachments.map(function(a) { return (a.name || a.type) + ' (' + Math.max(1, Math.round(a.size / 1024)) + ' KB)'; }).join(', '));
      }
      if (current.images.relative) extra.push(current.images.relative + ' image' + (current.images.relative === 1 ? ' has' : 's have') + ' no host in the address, so a mail app cannot load ' + (current.images.relative === 1 ? 'it' : 'them'));
      extra.forEach(function(x) { text.appendChild(el('p', 'agnt-outbox-note', x)); });
      head.appendChild(text);

      var tools = el('div', 'agnt-outbox-tools');
      if (!comparing) {
        var seg = el('div', 'agnt-outbox-seg');
        if (current.has_html) seg.appendChild(segment('HTML', part === 'html', function() { part = 'html'; }, 'The message as a mail app shows it'));
        seg.appendChild(segment('Text', part === 'text', function() { part = 'text'; }, 'The plain text version'));
        if ((m.headers || []).length) seg.appendChild(segment('Headers', part === 'headers', function() { part = 'headers'; }, 'The message headers'));
        if (m.kind === 'email') seg.appendChild(segment('Checks', part === 'checks', function() { part = 'checks'; runCheck(false); }, 'Links, email-client compatibility and spam score'));
        tools.appendChild(seg);
      }
      if (part !== 'headers' && part !== 'checks') {
        var width = el('div', 'agnt-outbox-seg');
        width.appendChild(segment('Wide', !phone, function() { phone = false; }, 'Full width'));
        width.appendChild(segment('Phone', phone, function() { phone = true; }, 'Phone width, 375 pixels'));
        tools.appendChild(width);
      }
      if (current.images.blocked && part === 'html' && !comparing) {
        var n = current.images.blocked;
        var load = button(remote ? 'Images loaded' : 'Load ' + n + ' remote image' + (n === 1 ? '' : 's'), function() { remote = true; render(); }, { title: 'Their hosts will see that the message was opened' });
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
        banner.appendChild(el('span', null, 'Before and after'));
        banner.appendChild(button('Back to the message', function() { comparing = ''; render(); }));
        banner.appendChild(button('Open the new one', function() { show(comparing); }));
        return;
      }
      banner.appendChild(el('span', null, 'A newer version arrived at ' + clock(newer.received_at) + '.'));
      banner.appendChild(button('Compare', function() { comparing = newer.id; render(); }, { variant: 'primary' }));
      banner.appendChild(button('Open it', function() { show(newer.id); }));
    }

    function renderPaper() {
      views = [];
      view = null;
      hover = null;
      paper.textContent = '';
      box.toggleAttribute('data-compare', !!comparing);
      if (comparing) {
        var after = messages.filter(function(m) { return m.id === comparing; })[0];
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
        var table = el('table', 'agnt-outbox-headers');
        current.message.headers.forEach(function(h) {
          var tr = el('tr');
          tr.appendChild(el('th', null, h.name));
          tr.appendChild(el('td', null, h.value));
          table.appendChild(tr);
        });
        paper.appendChild(table);
        return;
      }
      view = createView({
        src: viewURL(currentId, part, remote), part: part, title: 'Message: ' + titleOf(current.message),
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
      request('check', { id: id }).then(function(r) {
        checks[id] = { report: r };
        if (currentId === id && part === 'checks' && viewer === api) renderPaper();
      }, function(e) {
        checks[id] = { error: e.message };
        if (currentId === id && part === 'checks' && viewer === api) renderPaper();
      });
    }

    function renderChecks() {
      var c = checks[currentId] || {};
      var wrap = el('div', 'agnt-outbox-checks');
      wrap.setAttribute('aria-live', 'polite');
      paper.appendChild(wrap);
      if (c.busy || (!c.report && !c.error)) {
        wrap.appendChild(el('p', 'agnt-outbox-note', 'Checking links (HEAD requests, as a mail scanner makes them), compatibility and spam…'));
        return;
      }
      var again = button('Check again', function() { runCheck(true); renderPaper(); });
      if (c.error) {
        var f = el('p', 'agnt-outbox-fail', 'The checks did not run: ' + c.error);
        f.setAttribute('role', 'alert');
        wrap.appendChild(f);
        wrap.appendChild(again);
        return;
      }
      var r = c.report;
      var top = el('div', 'agnt-outbox-bar');
      var sum = el('ul', 'agnt-outbox-summary');
      (r.summary || []).forEach(function(line) { sum.appendChild(el('li', null, line)); });
      top.appendChild(sum);
      top.appendChild(again);
      wrap.appendChild(top);

      wrap.appendChild(el('h3', 'agnt-outbox-coltitle', 'Links'));
      (r.links.notes || []).forEach(function(n) { wrap.appendChild(el('p', 'agnt-outbox-note', n)); });
      var links = r.links.links || [];
      if (!links.length) wrap.appendChild(el('p', 'agnt-outbox-note', 'No links or images.'));
      else {
        var lt = el('table', 'agnt-outbox-check');
        links.forEach(function(l) {
          var tr = el('tr');
          var res = el('td', 'agnt-outbox-result', l.result);
          res.setAttribute('data-result', l.result);
          tr.appendChild(res);
          var td = el('td');
          td.appendChild(el('div', 'agnt-outbox-url', (l.kind === 'image' ? 'Image ' : '') + (l.url || '(empty)')));
          if (l.text) td.appendChild(el('div', 'agnt-outbox-note', 'Text: ' + l.text));
          var how = [];
          if (l.status) how.push('HTTP ' + l.status);
          if (l.target) how.push('leads to ' + l.target);
          else if ((l.redirects || []).length) how.push('redirects to ' + l.redirects[l.redirects.length - 1]);
          if (how.length) td.appendChild(el('div', 'agnt-outbox-note', how.join(' · ')));
          (l.problems || []).forEach(function(p) { td.appendChild(el('div', 'agnt-outbox-problem', p)); });
          tr.appendChild(td);
          lt.appendChild(tr);
        });
        wrap.appendChild(lt);
      }

      wrap.appendChild(el('h3', 'agnt-outbox-coltitle', 'Email clients'));
      var cr = r.compatibility || {};
      if (cr.error) wrap.appendChild(el('p', 'agnt-outbox-note', cr.error));
      else {
        var ct = el('table', 'agnt-outbox-check');
        var clients = cr.clients || [];
        var full = 0, worst = null;
        clients.forEach(function(cl) {
          if (cl.unsupported && (!worst || cl.unsupported > worst.unsupported)) worst = cl;
          var tr = el('tr');
          tr.appendChild(el('th', null, cl.name));
          var td = el('td');
          if (!cl.unsupported && !cl.partial && !cl.unknown) {
            full++;
            td.appendChild(el('div', 'agnt-outbox-note', 'Everything used is supported'));
          }
          if (cl.unsupported) td.appendChild(el('div', 'agnt-outbox-problem', 'Not supported (' + cl.unsupported + '): ' + (cl.unsupported_features || []).join(', ')));
          if (cl.partial) td.appendChild(el('div', 'agnt-outbox-note', 'Partly supported (' + cl.partial + '): ' + (cl.partial_features || []).join(', ')));
          if (cl.unknown) td.appendChild(el('div', 'agnt-outbox-note', 'Support unknown or not tested (' + cl.unknown + '): ' + (cl.unknown_features || []).join(', ')));
          tr.appendChild(td);
          ct.appendChild(tr);
        });
        var overall = full + ' of ' + clients.length + ' clients support everything this email uses';
        if (worst) overall += '; the most problems are in ' + worst.name + ' (' + worst.unsupported + ' not supported)';
        wrap.appendChild(el('p', 'agnt-outbox-note', overall));
        wrap.appendChild(ct);

        if (cr.features && cr.features.length) {
          wrap.appendChild(el('h3', 'agnt-outbox-coltitle', 'Features used'));
          var features = el('ul');
          cr.features.forEach(function(feature) {
            var item = el('li');
            var title = el('span', null, feature.title);
            if (typeof feature.url === 'string' && feature.url.startsWith('https://www.caniemail.com/')) {
              title = el('a', null, feature.title);
              title.href = feature.url;
              title.target = '_blank';
              title.rel = 'noopener noreferrer';
            }
            item.appendChild(title);
            item.appendChild(el('span', null, ' (' + feature.count + ')'));
            clients.forEach(function(cl) {
              var support = feature.support && feature.support[cl.name];
              if (support && support.indexOf('supported') !== 0) {
                item.appendChild(el('div', 'agnt-outbox-note', cl.name + ': ' + support));
              }
            });
            features.appendChild(item);
          });
          wrap.appendChild(features);
        }
        if (cr.not_checked) wrap.appendChild(el('p', 'agnt-outbox-note', 'Not checked: ' + cr.not_checked + '.'));
        if (cr.data) wrap.appendChild(el('p', 'agnt-outbox-note', 'Source: ' + cr.data + '.'));
      }

      wrap.appendChild(el('h3', 'agnt-outbox-coltitle', 'Spam score'));
      var sp = r.spam || {};
      if (!sp.available) wrap.appendChild(el('p', 'agnt-outbox-note', sp.reason || 'The spam check did not run.'));
      else {
        wrap.appendChild(el('p', sp.spam ? 'agnt-outbox-problem' : 'agnt-outbox-note',
          'SpamAssassin: ' + sp.score + ' (' + (sp.spam ? 'at or above' : 'below') + ' the threshold ' + sp.threshold + ')'));
        var st = el('table', 'agnt-outbox-check');
        (sp.rules || []).forEach(function(rule) {
          var tr = el('tr');
          tr.appendChild(el('td', 'agnt-outbox-result', String(rule.points)));
          tr.appendChild(el('td', null, rule.name + ': ' + rule.description));
          st.appendChild(tr);
        });
        wrap.appendChild(st);
      }
    }

    function pair(label, m, marked) {
      var col = el('section', 'agnt-outbox-col');
      col.appendChild(el('h3', 'agnt-outbox-coltitle', label + ', ' + clock(m.received_at)));
      var p = current.has_html ? 'html' : 'text';
      var v = createView({
        src: viewURL(m.id, p, false), part: p, title: label + ': ' + titleOf(m),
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
        rects.forEach(function(r) { var h = el('div', 'agnt-outbox-hover'); place(h, r); v.layer.appendChild(h); });
      }
      v.layer.addEventListener('pointerdown', function(e) {
        if (!v.doc || e.button) return;
        e.preventDefault();
        down = at(e);
        down.caret = caretAt(v.doc, down.x, down.y);
        if (v.layer.setPointerCapture) { try { v.layer.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ } }
      });
      v.layer.addEventListener('pointermove', function(e) {
        if (!v.doc) return;
        var p = at(e);
        if (down && far(down, p)) {
          hover = rangeBetween(v.doc, down.caret, caretAt(v.doc, p.x, p.y));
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
        var dragged = far(down, p) ? rangeBetween(v.doc, down.caret, caretAt(v.doc, p.x, p.y)) : null;
        var moved = far(down, p);
        down = null;
        outline([]);
        if (dragged && squash(dragged.toString())) {
          var holder = dragged.commonAncestorContainer;
          if (holder.nodeType !== 1) holder = holder.parentNode;
          addNote(holder, squash(dragged.toString()));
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
      var note = { id: ++noteSeq, part: part, note: '' };
      if (node) {
        note.words = words;
        note.text = (words || textOf(node)).slice(0, 300);
        note.path = shortPath(node);
        note.full = pathTo(node);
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
      side.appendChild(el('h3', 'agnt-outbox-coltitle', w.sent ? 'Corrections sent' : 'Corrections'));
      if (!w.notes.length) {
        side.appendChild(el('p', 'agnt-outbox-note', part === 'headers'
          ? 'Switch to HTML or Text to mark a part of the message.'
          : 'Click a part of the message, or drag over some words, then write what is wrong.'));
      }
      var list = el('ol', 'agnt-outbox-notes');
      w.notes.forEach(function(note, i) {
        var li = el('li', 'agnt-outbox-item');
        li.appendChild(el('span', 'agnt-outbox-num', String(i + 1)));
        var body = el('div', 'agnt-outbox-itembody');
        body.appendChild(el('p', 'agnt-outbox-quote', note.full ? note.text || '(no text here)' : 'The whole message'));
        if (w.sent) {
          body.appendChild(el('p', 'agnt-outbox-said', note.note));
        } else {
          var field = el('textarea', 'agnt-outbox-field');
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
          body.appendChild(button('Remove', function() {
            w.notes.splice(w.notes.indexOf(note), 1);
            draw();
            renderSide();
          }, { variant: 'ghost', title: 'Remove correction ' + (i + 1) }));
        }
        li.appendChild(body);
        list.appendChild(li);
      });
      side.appendChild(list);
      var foot = el('div', 'agnt-outbox-foot');
      if (!w.sent && !comparing) {
        foot.appendChild(button('Note on the whole message', function() { addNote(null, ''); }, { variant: 'ghost' }));
        var go = button('Send to your AI', send, { variant: 'primary', cls: 'agnt-outbox-send', title: 'Ctrl+Enter' });
        go.disabled = !w.notes.length;
        foot.appendChild(go);
      }
      var say = el('p', 'agnt-outbox-note agnt-outbox-status', status);
      say.setAttribute('role', 'status');
      foot.appendChild(say);
      side.appendChild(foot);
    }

    var sending = false;
    function send() {
      var w = work();
      if (sending || w.sent || !w.notes.length) return;
      var empty = w.notes.filter(function(n) { return !squash(n.note); })[0];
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
      var clientId = thread ? thread.addUserMessage(count + (count === 1 ? ' correction' : ' corrections') + ' on “' + titleOf(m) + '”', 0, []) : '';
      request('notes', {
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
        if (viewer === api && currentId === id) renderSide();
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

  // ---- styles ---------------------------------------------------------------

  function type(role) { return T && T.typeCss ? T.typeCss(role) : 'font: 13px/1.5 system-ui, sans-serif;'; }

  function css() {
    var z = T ? T.z.critical : 2147483647;
    var font = 'font-family: ' + (T ? T.font.sans : 'system-ui, sans-serif') + ';';
    return [
      '.agnt-outbox { ' + font + ' color: ' + V.text + '; }',
      '.agnt-outbox-note { ' + type('meta') + ' color: ' + V.textMuted + '; margin: 0; overflow-wrap: anywhere; }',
      '.agnt-outbox-empty { ' + type('bodyStrong') + ' color: ' + V.text + '; margin: 0 0 4px; }',
      '.agnt-outbox-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }',
      '.agnt-outbox-list { list-style: none; margin: 0 -8px; padding: 0; }',
      '.agnt-outbox-row { display: flex; flex-direction: column; gap: 2px; width: 100%; box-sizing: border-box; padding: 9px 8px; border: 0; border-radius: 8px;' +
        ' background: transparent; color: ' + V.text + '; font: inherit; text-align: left; cursor: pointer; }',
      '.agnt-outbox-row:hover { background: ' + V.hoverBg + '; }',
      '.agnt-outbox-row:focus-visible { outline: 2px solid ' + V.focus + '; outline-offset: -2px; }',
      '.agnt-outbox-list li + li { border-top: 1px solid ' + V.hairline + '; }',
      '.agnt-outbox-row-top { display: flex; gap: 8px; ' + type('meta') + ' color: ' + V.textMuted + '; }',
      '.agnt-outbox-kind { font-weight: 600; color: ' + V.textSecondary + '; }',
      '.agnt-outbox-to { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.agnt-outbox-time { flex: 0 0 auto; font-variant-numeric: tabular-nums; }',
      '.agnt-outbox-subject { ' + type('control') + ' overflow-wrap: anywhere; }',
      '.agnt-outbox-row[data-unread] .agnt-outbox-subject { font-weight: 650; color: ' + V.textStrong + '; }',
      '.agnt-outbox-preview { ' + type('meta') + ' color: ' + V.textMuted + '; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
      '.agnt-outbox-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }',
      // Viewer
      '.agnt-outbox-scrim { position: fixed; inset: 0; z-index: ' + z + '; display: flex; padding: min(4vh, 32px) min(3vw, 40px); box-sizing: border-box; background: ' + V.scrim + '; ' + font + ' }',
      '.agnt-outbox-viewer { container: agnt-outbox / inline-size; display: flex; flex-direction: column; flex: 1 1 auto; max-width: 1180px; min-width: 0; margin: 0 auto; overflow: hidden;' +
        ' border-radius: 12px; background: ' + V.surface + '; color: ' + V.text + '; box-shadow: 0 0 0 1px ' + V.border + ', ' + V.elev3 + '; outline: none; }',
      '.agnt-outbox-viewer[data-compare] { max-width: 1440px; }',
      '.agnt-outbox-head { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px 16px; padding: 14px 16px 12px 20px; border-bottom: 1px solid ' + V.border + '; }',
      '.agnt-outbox-headtext { flex: 1 1 320px; min-width: 0; }',
      '.agnt-outbox-title { ' + type('title') + ' margin: 0 0 2px; color: ' + V.textStrong + '; overflow-wrap: anywhere; }',
      '.agnt-outbox-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }',
      '.agnt-outbox-seg { display: inline-flex; gap: 2px; padding: 2px; border-radius: 8px; background: ' + V.surfaceInset + '; }',
      '.agnt-outbox-seg .agnt-btn[aria-pressed="true"] { background: ' + V.surface + '; color: ' + V.textStrong + '; box-shadow: ' + V.elev1 + ', 0 0 0 1px ' + V.hairline + '; }',
      '.agnt-outbox-banner { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 16px 8px 20px; ' + type('control') + ' background: ' + V.successBg + '; color: ' + V.successFg + '; }',
      '.agnt-outbox-banner[hidden] { display: none; }',
      '.agnt-outbox-banner > span { margin-right: auto; font-weight: 600; }',
      '.agnt-outbox-main { display: flex; flex: 1 1 auto; min-height: 0; }',
      '.agnt-outbox-paper { flex: 1 1 auto; min-width: 0; overflow: auto; padding: 20px; background: ' + V.surfaceInset + '; }',
      '[data-compare] .agnt-outbox-paper { display: flex; gap: 20px; align-items: flex-start; }',
      '.agnt-outbox-col { flex: 1 1 0; min-width: 0; }',
      '.agnt-outbox-coltitle { ' + type('control') + ' font-weight: 650; margin: 0 0 8px; color: ' + V.textStrong + '; }',
      '.agnt-outbox-stage { position: relative; margin: 0 auto; background: #fff; box-shadow: 0 0 0 1px ' + V.hairline + '; }',
      '.agnt-outbox-stage[data-phone] { max-width: 375px; }',
      '.agnt-outbox-frame { display: block; width: 100%; height: 320px; border: 0; background: #fff; color-scheme: light; }',
      '.agnt-outbox-layer { position: absolute; inset: 0; cursor: crosshair; touch-action: pan-y; }',
      '.agnt-outbox-fail { margin: 0; padding: 20px; ' + type('body') + ' color: #7f1d1d; }',
      '.agnt-outbox-hover, .agnt-outbox-mark { position: absolute; box-sizing: border-box; pointer-events: none; border-radius: 3px; }',
      '.agnt-outbox-hover { box-shadow: 0 0 0 2px #6366f1; }',
      '.agnt-outbox-mark { background: rgba(220, 38, 38, 0.10); box-shadow: 0 0 0 2px #dc2626; }',
      '.agnt-outbox-num { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 20px; height: 20px; border-radius: 50%;' +
        ' background: #b91c1c; color: #fff; font: 700 12px/1 ' + (T ? T.font.sans : 'system-ui') + '; }',
      '.agnt-outbox-mark .agnt-outbox-num { position: absolute; left: -10px; top: -10px; box-shadow: 0 0 0 2px #fff; }',
      '.agnt-outbox-side { flex: 0 0 300px; box-sizing: border-box; overflow: auto; padding: 16px; border-left: 1px solid ' + V.border + '; }',
      '.agnt-outbox-notes { list-style: none; margin: 0; padding: 0; }',
      '.agnt-outbox-item { display: flex; gap: 10px; padding: 10px 0; }',
      '.agnt-outbox-item + .agnt-outbox-item { border-top: 1px solid ' + V.hairline + '; }',
      '.agnt-outbox-itembody { flex: 1 1 auto; min-width: 0; }',
      '.agnt-outbox-quote { ' + type('meta') + ' color: ' + V.textMuted + '; margin: 0 0 6px; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }',
      '.agnt-outbox-said { ' + type('control') + ' margin: 0; overflow-wrap: anywhere; }',
      '.agnt-outbox-field { display: block; width: 100%; box-sizing: border-box; resize: vertical; padding: 7px 9px; border: 1px solid ' + V.border + '; border-radius: 6px;' +
        ' background: ' + V.surface + '; color: ' + V.text + '; ' + type('control') + ' }',
      '.agnt-outbox-field:focus-visible { outline: 2px solid ' + V.focus + '; outline-offset: 0; }',
      '.agnt-outbox-field::placeholder { color: ' + V.textMuted + '; opacity: 1; }',
      '.agnt-outbox-foot { display: flex; flex-direction: column; align-items: stretch; gap: 8px; margin-top: 8px; }',
      '.agnt-outbox-headers { border-collapse: collapse; ' + type('mono') + ' }',
      '.agnt-outbox-headers th { text-align: left; vertical-align: top; padding: 3px 16px 3px 0; white-space: nowrap; color: ' + V.textSecondary + '; }',
      '.agnt-outbox-headers td { padding: 3px 0; overflow-wrap: anywhere; white-space: pre-wrap; }',
      '.agnt-outbox-checks { max-width: 900px; margin: 0 auto; padding: 16px 20px; border-radius: 8px; background: ' + V.surface + '; box-shadow: 0 0 0 1px ' + V.hairline + '; }',
      '.agnt-outbox-checks .agnt-outbox-coltitle { margin-top: 16px; }',
      '.agnt-outbox-summary { margin: 0; padding-left: 18px; ' + type('control') + ' }',
      '.agnt-outbox-check { width: 100%; border-collapse: collapse; ' + type('control') + ' }',
      '.agnt-outbox-check th, .agnt-outbox-check td { text-align: left; vertical-align: top; padding: 6px 12px 6px 0; border-top: 1px solid ' + V.hairline + '; }',
      '.agnt-outbox-check th { white-space: nowrap; color: ' + V.textSecondary + '; font-weight: 600; }',
      '.agnt-outbox-result { white-space: nowrap; font-weight: 600; color: ' + V.textSecondary + '; }',
      '.agnt-outbox-result[data-result="error"] { color: #b91c1c; } .agnt-outbox-result[data-result="warning"] { color: #a16207; }',
      '.agnt-outbox-url { overflow-wrap: anywhere; ' + type('mono') + ' }',
      '.agnt-outbox-problem { ' + type('meta') + ' color: #b91c1c; margin: 2px 0 0; overflow-wrap: anywhere; }',
      // Narrow: the corrections go under the message.
      '@container agnt-outbox (max-width: 760px) {',
      '  .agnt-outbox-main { flex-direction: column; overflow: auto; } .agnt-outbox-paper { flex: 0 0 auto; padding: 12px; overflow: visible; }',
      '  .agnt-outbox-side { flex: 0 0 auto; border-left: 0; border-top: 1px solid ' + V.border + '; }',
      '  .agnt-outbox-viewer[data-compare] .agnt-outbox-paper, .agnt-outbox-paper { flex-wrap: wrap; } .agnt-outbox-col { flex: 1 1 100%; } }'
    ].join('\n');
  }

  function adoptCss(node) {
    var root = node.getRootNode ? node.getRootNode() : document;
    var host = root.head || (root.nodeType === 9 ? root.documentElement : root);
    if (!host.querySelector || host.querySelector('#__devtool-outbox-css')) return;
    var style = el('style', null, css());
    style.id = '__devtool-outbox-css';
    host.appendChild(style);
    if (kit && kit.adopt) kit.adopt(root);
  }

  if (core && typeof core.onMessage === 'function') core.onMessage(onMessage);

  window.__devtool_outbox = {
    state: function() { return outbox; },
    mountTab: mountTab,
    unmountTab: unmountTab,
    open: openViewer,
    close: closeViewer
  };
})();
