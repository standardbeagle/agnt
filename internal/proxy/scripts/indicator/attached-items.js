// Adding and removing attachments, and the preview a chip shows.
window.__devtool_part('indicator/attached-items', ['indicator/output-preview'], function(outputPreview) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var STYLES = I.STYLES;
  var mountRoot = I.mountRoot;
  var state = I.state;
  var actions = I.actions;
  var targetWindow = I.targetWindow;
  var panelLayout = I.panelLayout;

  // Attachment preview state
  var previewState = {
    popup: null,
    highlight: null
  };

  // Show attachment preview on hover
  function showAttachmentPreview(attachment, chipRect) {
    hideAttachmentPreview();

    var popup = document.createElement('div');
    popup.id = '__devtool-attachment-preview';
    popup.style.cssText = STYLES.attachmentPreview;

    if (attachment.type === 'screenshot') {
      // Shrunk-down thumbnail captured at screenshot time, if available.
      var thumb = attachment.data && attachment.data.thumbnail;
      if (thumb) {
        var img = document.createElement('img');
        img.src = thumb;
        img.style.cssText = STYLES.attachmentPreviewImage;
        popup.appendChild(img);
      }
      var info = document.createElement('div');
      info.style.cssText = STYLES.attachmentPreviewElement;
      var area = attachment.data && attachment.data.area;
      var dims = area ? (area.width + '\u00d7' + area.height) : '';
      if (attachment.filePath) {
        info.textContent = (dims ? dims + '\n' : '') + attachment.filePath;
      } else {
        info.textContent = (dims || 'Screenshot') + (thumb ? '' : '\nSaving\u2026');
      }
      popup.appendChild(info);
    } else if (attachment.type === 'element' && attachment.data) {
      // Element preview - show selector and highlight the element
      var info = document.createElement('div');
      info.style.cssText = STYLES.attachmentPreviewElement;
      // tag / selector / text all come from the inspected page (text is the
      // element's raw textContent), so each is escaped before it is markup.
      info.innerHTML = '<strong>' + outputPreview.escapeHtml(attachment.data.tag || 'element') + '</strong>\n' +
        outputPreview.escapeHtml(attachment.data.selector || '') + '\n' +
        (attachment.data.breadcrumb ? '\n<span class="__devtool-preview-crumbs">' + outputPreview.escapeHtml(attachment.data.breadcrumb) + '</span>\n' : '') +
        (attachment.data.text ? '\n"' + outputPreview.escapeHtml(String(attachment.data.text).substring(0, 100)) + '"' : '');
      popup.appendChild(info);

      // Highlight the element on the page. The page is the content frame's
      // document (targetWindow()), not the chrome shell this runs in; the
      // content frame is fullscreen, so its viewport rect maps 1:1 onto the
      // shell's for the position:fixed highlight.
      if (attachment.data.selector) {
        try {
          var pageWin = targetWindow();
          var pageDoc = (pageWin && pageWin.document) ? pageWin.document : document;
          var el = pageDoc.querySelector(attachment.data.selector);
          if (el) {
            var rect = el.getBoundingClientRect();
            var highlight = document.createElement('div');
            highlight.id = '__devtool-preview-highlight';
            highlight.style.cssText = STYLES.elementPreviewHighlight;
            highlight.style.left = rect.left + 'px';
            highlight.style.top = rect.top + 'px';
            highlight.style.width = rect.width + 'px';
            highlight.style.height = rect.height + 'px';
            // position:fixed; mounted into shadow root for style isolation.
            mountRoot().appendChild(highlight);
            previewState.highlight = highlight;
          }
        } catch (e) {
          // Invalid selector, ignore
        }
      }
    } else if (attachment.type === 'sketch' && attachment.data) {
      // Sketch preview - show thumbnail or info
      if (attachment.data.thumbnail) {
        var sketchImg = document.createElement('img');
        sketchImg.src = attachment.data.thumbnail;
        sketchImg.style.cssText = STYLES.attachmentPreviewImage;
        popup.appendChild(sketchImg);
      }
      var sketchInfo = document.createElement('div');
      sketchInfo.style.cssText = STYLES.attachmentPreviewElement;
      var elements = attachment.data.elements || [];
      sketchInfo.innerHTML = '<strong>Sketch</strong>\n' +
        elements.length + ' element' + (elements.length !== 1 ? 's' : '') + '\n' +
        outputPreview.escapeHtml(attachment.summary || '');
      popup.appendChild(sketchInfo);
    } else if ((attachment.type === 'style-edit' || attachment.type === 'style-rule-edit' || attachment.type === 'style-new-rule') && attachment.data) {
      // Style-edit / style-rule-edit preview - show diff of original -> current values
      var styleInfo = document.createElement('div');
      styleInfo.style.cssText = STYLES.attachmentPreviewElement;
      var changes = attachment.data.changes || attachment.data.declarations || [];
      var lines = ['<strong>' + outputPreview.escapeHtml(attachment.data.selector || attachment.type) + '</strong>'];
      for (var ci = 0; ci < changes.length; ci++) {
        var c = changes[ci];
        lines.push(outputPreview.escapeHtml(c.property) + ': ' + (c.original ? outputPreview.escapeHtml(c.original) + ' \u2192 ' : '') + outputPreview.escapeHtml(c.current));
      }
      styleInfo.innerHTML = lines.join('\n');
      popup.appendChild(styleInfo);
    } else if (attachment.type === 'audit' && attachment.data) {
      // Audit preview - show summary
      var auditInfo = document.createElement('div');
      auditInfo.style.cssText = STYLES.attachmentPreviewElement;
      auditInfo.innerHTML = '<strong>' + outputPreview.escapeHtml(attachment.data.auditType || 'Audit') + '</strong>\n' +
        outputPreview.escapeHtml(attachment.summary || '');
      popup.appendChild(auditInfo);
    } else {
      // Default: show summary
      var defaultInfo = document.createElement('div');
      defaultInfo.style.cssText = STYLES.attachmentPreviewElement;
      defaultInfo.textContent = attachment.summary || attachment.label;
      popup.appendChild(defaultInfo);
    }

    // Position the popup above the chip
    mountRoot().appendChild(popup);
    previewState.popup = popup;

    // Calculate position - show above chip, centered
    var popupRect = popup.getBoundingClientRect();
    var left = chipRect.left + (chipRect.width / 2) - (popupRect.width / 2);
    var top = chipRect.top - popupRect.height - 8;

    // Keep within viewport
    left = Math.max(8, Math.min(left, window.innerWidth - popupRect.width - 8));
    if (top < 8) {
      top = chipRect.bottom + 8; // Show below if not enough space above
    }

    popup.style.left = left + 'px';
    popup.style.top = top + 'px';

    // Fade in
    requestAnimationFrame(function() {
      popup.style.opacity = '1';
    });
  }

  // Hide attachment preview
  function hideAttachmentPreview() {
    if (previewState.popup) {
      previewState.popup.parentNode.removeChild(previewState.popup);
      previewState.popup = null;
    }
    if (previewState.highlight) {
      previewState.highlight.parentNode.removeChild(previewState.highlight);
      previewState.highlight = null;
    }
  }

  // addAttachment - now uses reactive store (VanJS)
  // DOM updates automatically via AttachmentAreaComponent
  function addAttachment(type, data) {
    var id = actions.addAttachment(type, data);
    // An attached element must stay visible beside the open popover.
    if (type === 'element' && state.isExpanded) panelLayout.apply();
    return id;
  }

  // removeAttachment - now uses reactive store (VanJS)
  // DOM updates automatically via AttachmentAreaComponent
  function removeAttachment(id) {
    hideAttachmentPreview();
    actions.removeAttachment(id);
  }

  // clearAttachments - now uses reactive store (VanJS)
  function clearAttachments() {
    hideAttachmentPreview();
    actions.clearAttachments();
  }

  return {
    showAttachmentPreview: showAttachmentPreview,
    hideAttachmentPreview: hideAttachmentPreview,
    addAttachment: addAttachment,
    removeAttachment: removeAttachment,
    clearAttachments: clearAttachments
  };
});
