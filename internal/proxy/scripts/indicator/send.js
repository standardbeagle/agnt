// Sending the message with its attachments.
window.__devtool_part('indicator/send', [
  'indicator/micro-toast', 'indicator/style-edit-text', 'indicator/attached-items',
  'indicator/audit-results'
], function(
  microToast, styleEditText, attachedItems, auditResults
) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var TOKENS = I.TOKENS;
  var core = I.core;
  var getInMount = I.getInMount;
  var state = I.state;
  var store = I.store;
  var targetWindow = I.targetWindow;
  var thread = I.thread;

  // flySent: the sentence lifts out of the composer into its bubble (a ghost
  // copy travels from the textarea to the new bubble, 240ms emphasized), and
  // the Send arrow nudges. Opacity only under reduced motion; skipped where
  // the Web Animations API is missing.
  function flySent(textarea, text) {
    try {
      var T = window.__devtoolTokens;
      var reduce = T ? T.motion().reduce : false;
      var send = state.panel && state.panel.querySelector('.__devtool-send svg');
      if (send && typeof send.animate === 'function' && !reduce) {
        send.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }],
          { duration: 160, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
      }
      if (!textarea || !text || typeof textarea.animate !== 'function') return;
      var from = textarea.getBoundingClientRect();
      requestAnimationFrame(function() {
        var bubbles = state.panel ? state.panel.querySelectorAll('.__devtool-thread-msg[data-role="user"] .__devtool-bubble') : [];
        var bubble = bubbles[bubbles.length - 1];
        if (!bubble || typeof bubble.animate !== 'function') return;
        var to = bubble.getBoundingClientRect();
        if (!to.width) return;
        if (reduce) {
          bubble.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120 });
          return;
        }
        var dx = from.left + 14 - to.left;
        var dy = from.top + 10 - to.top;
        bubble.animate([
          { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(1.02)', opacity: 0.4 },
          { transform: 'none', opacity: 1 }
        ], { duration: 240, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
      });
    } catch (e) { /* decoration only */ }
  }

  var MAX_MESSAGE_BYTES = 64 * 1024;

  function utf8ByteLength(str) {
    var s = String(str || '');
    var bytes = 0;
    for (var i = 0; i < s.length; i++) {
      var cp = s.charCodeAt(i);
      if (cp < 0x80) bytes += 1;
      else if (cp < 0x800) bytes += 2;
      else if (cp >= 0xd800 && cp <= 0xdbff && s.charCodeAt(i + 1) >= 0xdc00 && s.charCodeAt(i + 1) <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    }
    return bytes;
  }

  // Pack rendered blocks before sending anything. Repack if numbering
  // increases the number of parts (including a new digit in the total).
  function panelParts(prompt, blocks) {
    var context = '\n---\n**Context from page:** ' + window.location.href + '\n\n';
    var footer = '\n\n*Use `proxy exec` to inspect or interact with the page.*';
    var overhead = utf8ByteLength(context + footer);
    var sizes = blocks.map(utf8ByteLength);
    var total = 1, result;
    do {
      result = [];
      var end = 0;
      do {
        var start = end;
        var label = total === 1 ? '' : 'part ' + (result.length + 1) + ' of ' + total + '\n';
        var text = result.length ? '' : prompt;
        var used = utf8ByteLength(label + text);
        if (used > MAX_MESSAGE_BYTES) return null;
        while (end < blocks.length) {
          var extra = sizes[end] + (end === start ? overhead + (text ? 1 : 0) : 1);
          if (used + extra > MAX_MESSAGE_BYTES) break;
          used += extra;
          end++;
        }
        if (start === end && !text) return null;
        var body = end === start ? '' : (text ? '\n' : '') + context + blocks.slice(start, end).join('\n') + footer;
        result.push({ start: start, end: end, prompt: label + text, message: label + text + body });
      } while (end < blocks.length);
      if (result.length === total) return result;
      total = result.length;
    } while (true);
  }

  // Track only unfinished picks. Never serialize a Promise or a DOM element.
  var pendingPicks = new Map();
  function resolvePick(id, element, api) {
    if (!api) return;
    // Register the claim deadline first so settled evidence survives the outer timeout.
    async function lookup(method) { return api[method](element); }
    var markupLookup = lookup('forElement');
    var timer;
    var deadline = new Promise(function(_, reject) {
      timer = setTimeout(function() { reject(new Error('provenance did not finish within 5s')); }, 5000);
    });
    var done = Promise.allSettled([
      Promise.race([markupLookup, deadline]), Promise.race([lookup('tokensFor'), deadline])
    ]).then(function(results) {
      var markup = results[0].status === 'fulfilled' ? results[0].value : {
        file: {status: 'not_found', method: 'provenance', reason: results[0].reason?.message || 'lookup failed'}
      };
      var tokens = results[1].status === 'fulfilled' ? results[1].value : [];
      clearTimeout(timer);
      pendingPicks.delete(id);
      store.attachments.val = store.attachments.val.map(function(a) {
        if (a.id !== id) return a;
        var data = Object.assign({}, a.data, {markup: markup, tokens: tokens});
        if (results[1].status === 'rejected') data.tokenLookupError = results[1].reason?.message || 'token lookup failed';
        return Object.assign({}, a, {data: data});
      });
      state.attachments = store.attachments.val;
    });
    pendingPicks.set(id, done);
  }

  var waitingForAttachments = false;
  function handleSend() {
    return sendMessage();
  }

  // Only a send from the composer owns its draft. A board can be dismissed
  // while evidence is loading, so check again just before delivery.
  function sendMessage(text, canSend) {
    if (waitingForAttachments) return { sent: false, reason: 'The panel is still preparing attachments.' };
    var page = targetWindow();
    var editor = page && page.__devtool_style_editor;
    var mapping = editor && editor.pendingAttachments && editor.pendingAttachments();
    var waits = state.attachments.map(function(a) { return pendingPicks.get(a.id); }).filter(Boolean);
    if (mapping) waits.push(mapping);
    if (waits.length) {
      waitingForAttachments = true;
      return Promise.all(waits).finally(function() {
        waitingForAttachments = false;
      }).then(function() {
        if (!canSend) return sendMessage(text);
        return Promise.resolve(canSend(true)).then(function(ok) {
          return ok ? sendMessage(text, canSend) : { sent: false, cancelled: true };
        });
      }, function(error) {
        state.lastSendError = 'Could not prepare attachments: ' + (error && error.message || 'lookup failed');
        microToast.showMicroToast(state.lastSendError, TOKENS.colors.error);
        return { sent: false, reason: state.lastSendError };
      });
    }
    if (canSend && !canSend()) return { sent: false, cancelled: true };
    var composer = text === undefined;
    var textarea = composer && getInMount('__devtool-message');
    var userMessage = composer ? (textarea ? textarea.value.trim() : '') : text;

    if (!userMessage && state.attachments.length === 0) return { sent: false, reason: 'Nothing to send.' };

    var hintShown = false;
    var blocks = state.attachments.map(function(att) {
      // Keep the records intact for the overlay, but print the page hint once.
      if (att.data && att.data.markup && att.data.markup.hint) {
        if (hintShown) {
          var markup = Object.assign({}, att.data.markup);
          delete markup.hint;
          att = Object.assign({}, att, {data: Object.assign({}, att.data, {markup: markup})});
        }
        hintShown = true;
      }
      var parts = [];
      if (att.type === 'screenshot') {
        var desc = '- Screenshot';
        if (att.filePath) {
          desc += ' (`' + att.filePath + '`)';
        }
        desc += ': ' + att.summary;
        parts.push(desc);
      } else if (att.type === 'element') {
        parts.push('- Element: `' + att.data.selector + '` (' + att.data.tag + ')');
        styleEditText.appendProvenance(parts, att.data, true);
        var ps = window.__devtool_page_structure;
        if (att.data.context && ps && ps.formatElementContext) {
          var ctxText = ps.formatElementContext(att.data.context, '  ');
          if (ctxText) parts.push(ctxText);
        }
      } else if (att.type === 'sketch') {
        parts.push('- Sketch: ' + att.summary);
      } else if (att.type === 'style-edit') {
        parts.push(styleEditText.formatStyleEditBlock(att.data));
      } else if (att.type === 'style-rule-edit' || att.type === 'style-new-rule') {
        parts.push(styleEditText.formatStyleRuleEditBlock(att.data));
      } else if (att.type === 'audit') {
        // Format audit result as actionable markdown summary
        parts.push('');
        parts.push(auditResults.formatAuditForAgent(att.data.auditType, att.data.label, att.data.result));
      }
      return parts.join('\n');
    });

    var messages = panelParts(userMessage, blocks);
    if (!messages) {
      var sizeReason = 'One message or attachment block exceeds the 64 KB limit. Shorten it before sending.';
      state.lastSendError = sizeReason;
      var toast = window.__devtool_toast;
      if (toast && typeof toast.show === 'function') {
        toast.show({ type: 'error', title: 'Message too large', message: sizeReason });
      }
      if (typeof microToast.showMicroToast === 'function') {
        microToast.showMicroToast(sizeReason);
      }
      return { sent: false, reason: sizeReason };
    }
    state.lastSendError = null;

    // Send via panel_message. core.send returns false when the socket is not
    // open (e.g. reconnecting); the message did not go out, so keep the text,
    // the attachments and the panel for a retry instead of clearing them.
    for (var i = 0; i < messages.length; i++) {
      var part = messages[i];
      var attachments = state.attachments.slice(part.start, part.end);
      var clientId = thread.addUserMessage(part.prompt || '(attachments only)', attachments.length,
        attachments.map(function(a) { return I.describeAttachment(a).label; }));
      var sent = core.send('panel_message', {
        timestamp: Date.now(),
        payload: {
          client_id: clientId,
          message: part.message,
          prompt: part.prompt,
          attachments: attachments.map(function(a) {
            // For screenshots, omit binary area data — already sent via screenshot_capture event.
            // For other types (audit, element, sketch), include data payload used by the overlay.
            var area = a.data && a.data.area;
            var att = {
              id: a.id,
              type: a.type,
              selector: a.data && a.data.selector,
              tag: a.data && a.data.tag,
              text: a.data && a.data.text,
              summary: a.summary,
              filePath: a.filePath || null
            };
            if (a.type === 'screenshot') {
              att.area = area ? { x: area.x, y: area.y, width: area.width, height: area.height } : null;
            } else {
              att.area = area || null;
              att.data = a.data;
            }
            return att;
          }),
          url: window.location.href,
          request_notification: state.requestNotification
        }
      });

      if (!sent) {
        thread.handleAck({ client_id: clientId, status: 'failed', error: 'not connected to the proxy, try again' });
        if (i) {
          state.lastSendError = 'Sent ' + i + ' of ' + messages.length + ' parts. The remaining attachments are still in the panel.';
          microToast.showMicroToast(state.lastSendError);
          if (textarea) textarea.value = '';
          if (composer) store.message.val = '';
          state.attachments.slice(0, part.start).forEach(function(a) { attachedItems.removeAttachment(a.id); });
        } else state.lastSendError = 'Not connected to the proxy. Try again.';
        return { sent: false, reason: state.lastSendError };
      }
    }

    if (composer) {
      flySent(textarea, userMessage);
      if (textarea) textarea.value = '';
      store.message.val = '';
    }
    attachedItems.clearAttachments();
    return { sent: true };
  }

  return {
    resolvePick: resolvePick,
    handleSend: handleSend,
    sendMessage: sendMessage
  };
});
