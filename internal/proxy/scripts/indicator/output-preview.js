// The peek at the agent's output, and the activity sparkline.
window.__devtool_part('indicator/output-preview', ['indicator/indicator-button'], function(indicatorButton) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var TOKENS = I.TOKENS;
  var STYLES = I.STYLES;
  var state = I.state;
  var dvApi = I.dvApi;

  // Create floating output preview element
  function createOutputPreview() {
    var preview = document.createElement('div');
    preview.id = '__devtool-output-preview';
    preview.style.cssText = STYLES.outputPreview;

    var linesEl = document.createElement('div');
    linesEl.id = '__devtool-output-preview-lines';
    preview.appendChild(linesEl);

    var throbberEl = document.createElement('div');
    throbberEl.id = '__devtool-output-throbber';
    throbberEl.style.cssText = STYLES.outputPreviewThrobber;
    preview.appendChild(throbberEl);

    state.outputPreviewLines = linesEl;
    state.outputPreviewThrobber = throbberEl;
    state.outputPreview = preview;
    state.container.appendChild(preview);
  }

  // Classify a preview line by its leading glyph / content so tool calls,
  // results, errors, and successes each get an icon and color.
  function classifyPreviewLine(line) {
    // Tool call markers (Claude Code prints "⏺ Bash(...)")
    var m = line.match(/^[⏺●]\s*/);
    if (m) return { icon: '⚙', color: TOKENS.colors.primary, text: line.substring(m[0].length) };
    // Tool result continuation ("⎿  result", box corners)
    m = line.match(/^[⎿└╰↳]\s*/);
    if (m) return { icon: '↳', color: TOKENS.colors.textMuted, text: line.substring(m[0].length) };
    // Errors: explicit glyph or keyword
    m = line.match(/^[✗✘✖❌]\s*/);
    if (m || /\b(error|failed|failure|exception|fatal|panic)\b/i.test(line)) {
      return { icon: '✘', color: TOKENS.colors.error, text: m ? line.substring(m[0].length) : line };
    }
    // Warnings
    m = line.match(/^⚠️?\s*/);
    if (m || /\bwarn(ing)?\b/i.test(line)) {
      return { icon: '⚠', color: TOKENS.colors.active, text: m ? line.substring(m[0].length) : line };
    }
    // Success: explicit glyph or keyword
    m = line.match(/^[✓✔✅]\s*/);
    if (m || /\b(passed|succeeded|success|completed?|done)\b/i.test(line)) {
      return { icon: '✓', color: TOKENS.colors.success, text: m ? line.substring(m[0].length) : line };
    }
    return { icon: '', color: TOKENS.colors.textInverse, text: line };
  }

  function truncatePreviewLine(line) {
    return line.length > 96 ? line.substring(0, 93) + '...' : line;
  }

  // Show output preview with lines floating next to the bug. throbber is the
  // in-flight animated line (spinner text), rendered as a single pinned line
  // that updates in place instead of scrolling.
  function showOutputPreview(lines, throbber) {
    lines = lines || [];
    throbber = throbber || '';
    if (!state.outputPreview || !state.bug) return;
    // The interactive developer panel owns the foreground while it is open.
    // Output previews are passive agent-update text, so showing one above the
    // panel would obscure controls and make the panel harder to use.
    if (state.isExpanded) return;
    if (lines.length === 0 && !throbber) return;

    var html = lines.map(function(line) {
      var cls = classifyPreviewLine(truncatePreviewLine(line));
      return '<div style="' + STYLES.outputPreviewLine + '">' +
        '<span style="' + STYLES.outputPreviewIcon + ';color:' + cls.color + '">' + cls.icon + '</span>' +
        '<span style="' + STYLES.outputPreviewText + ';color:' + (cls.icon ? cls.color : '#e2e8f0') + '">' + escapeHtml(cls.text) + '</span>' +
        '</div>';
    }).join('');

    // Only touch the DOM when the committed lines actually changed, so
    // throbber-only updates never rebuild (or flicker) the line list.
    if (html !== state.outputPreviewHTML) {
      state.outputPreviewHTML = html;
      state.outputPreviewLines.innerHTML = html;
    }

    // Throbber: update text in place; pulse while present.
    if (throbber) {
      state.outputPreviewThrobber.textContent = truncatePreviewLine(throbber);
      state.outputPreviewThrobber.style.display = 'block';
      state.outputPreviewThrobber.style.color = TOKENS.colors.active;
      state.outputPreviewThrobber.classList.add('__devtool-throbber-live');
    } else {
      state.outputPreviewThrobber.textContent = '';
      state.outputPreviewThrobber.style.display = 'none';
      state.outputPreviewThrobber.classList.remove('__devtool-throbber-live');
    }

    // Position next to the bug (to the right)
    var bugRect = state.bug.getBoundingClientRect();
    var previewWidth = Math.min(400, window.innerWidth - bugRect.right - 30);

    state.outputPreview.style.left = (bugRect.right + 12) + 'px';
    state.outputPreview.style.bottom = state.position.y + 'px';
    state.outputPreview.style.maxWidth = previewWidth + 'px';

    // If not enough space on right, position on left
    if (bugRect.right + 220 > window.innerWidth) {
      state.outputPreview.style.left = 'auto';
      state.outputPreview.style.right = (window.innerWidth - bugRect.left + 12) + 'px';
    }

    // Show with animation
    state.outputPreview.style.cssText = STYLES.outputPreview + ';' + STYLES.outputPreviewVisible;
    state.outputPreview.style.left = (bugRect.right + 12) + 'px';
    state.outputPreview.style.bottom = state.position.y + 'px';

    // Auto-hide after 4 seconds of no updates (throbber updates reset this,
    // so the block stays up while the agent is mid-operation)
    clearTimeout(state.outputPreviewTimeout);
    state.outputPreviewTimeout = setTimeout(function() {
      hideOutputPreview();
    }, 4000);
  }

  // Hide output preview
  function hideOutputPreview() {
    if (!state.outputPreview) return;
    state.outputPreview.style.cssText = STYLES.outputPreview;
    state.outputPreviewHTML = null;
    clearTimeout(state.outputPreviewTimeout);
  }

  // Create the API activity sparkline element
  function createSparkline() {
    var el = document.createElement('div');
    el.id = '__devtool-sparkline';
    el.setAttribute('aria-hidden', 'true');
    el.style.cssText = STYLES.sparkline;
    el.innerHTML = '<svg width="52" height="12" viewBox="0 0 52 12" xmlns="http://www.w3.org/2000/svg"></svg>';
    state.sparkline = el;
    state.container.appendChild(el);
    positionSparkline();
    updateSparkline();
    // Refresh every 2 seconds
    state.sparklineInterval = setInterval(updateSparkline, 2000);
  }

  // Position sparkline below the bug
  function positionSparkline() {
    if (!state.sparkline || !state.bug) return;
    var bugRect = state.bug.getBoundingClientRect();
    state.sparkline.style.left = bugRect.left + 'px';
    state.sparkline.style.bottom = (window.innerHeight - bugRect.bottom - 18) + 'px';
  }

  // Update sparkline SVG from API tracker data
  function updateSparkline() {
    if (!state.sparkline) return;
    if (!state.isVisible) return; // container hidden — skip the SVG rebuild
    if (!dvApi() || !dvApi().getSparklineData) return;

    var data = dvApi().getSparklineData(60);
    var buckets = data.buckets;
    var maxBucket = data.maxBucket || 1;
    var svg = state.sparkline.querySelector('svg');
    if (!svg) return;

    // Downsample 60 buckets to 26 bars (fit in 52px with 2px per bar)
    var barCount = 26;
    var barWidth = 2;
    var maxH = 10; // leave 1px padding top+bottom
    var step = Math.max(1, Math.floor(buckets.length / barCount));
    var points = '';
    for (var i = 0; i < barCount; i++) {
      var sum = 0;
      var count = 0;
      for (var j = 0; j < step && (i * step + j) < buckets.length; j++) {
        sum += buckets[i * step + j];
        count++;
      }
      var avg = count > 0 ? sum / count : 0;
      var h = Math.round((avg / maxBucket) * maxH);
      if (h < 1 && avg > 0) h = 1; // minimum visible bar for activity
      var x = i * barWidth;
      var y = 12 - h;
      points += '<rect x="' + x + '" y="' + y + '" width="' + (barWidth - 0.5) + '" height="' + h + '" fill="rgba(99,102,241,0.7)" rx="0.5"/>';
    }

    svg.innerHTML = points;
    positionSparkline();

    // Fade out if no recent activity
    var recentTotal = 0;
    for (var k = buckets.length - 5; k < buckets.length; k++) {
      if (k >= 0) recentTotal += buckets[k];
    }
    state.sparkline.style.opacity = recentTotal > 0 ? '1' : '0.3';

    // Emit a one-shot ripple on the bug when fresh API traffic shows up
    // (only while the sustained activity animation isn't already running).
    var freshTotal = 0;
    for (var m = buckets.length - 2; m < buckets.length; m++) {
      if (m >= 0) freshTotal += buckets[m];
    }
    if (freshTotal > 0) indicatorButton.fireTrafficPing();
  }

  // Escape HTML to prevent XSS
  function escapeHtml(text) {
    var div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  return {
    createOutputPreview: createOutputPreview,
    showOutputPreview: showOutputPreview,
    hideOutputPreview: hideOutputPreview,
    createSparkline: createSparkline,
    positionSparkline: positionSparkline,
    escapeHtml: escapeHtml
  };
});
