// The React component behind an element and its props.
window.__devtool_style_editor_part('react-props', [
  'theme', 'state', 'kit'
], function(
  theme, state, kit
) {
  'use strict';

  var TOKENS = theme.TOKENS;
  var ICONS = theme.ICONS;
  var detectReactComponent = window.__devtool_react_component.detect;

  // Determine the display type of a prop value.
  function propType(val) {
    if (val === null || val === undefined) return 'string';
    if (Array.isArray(val)) return 'array';
    var t = typeof val;
    if (t === 'object') return 'object';
    if (t === 'function') return 'function';
    if (t === 'boolean') return 'boolean';
    if (t === 'number') return 'number';
    return 'string';
  }

  // Format a prop value for display based on its type.
  function formatPropValue(val, type) {
    if (type === 'string') {
      var s = String(val == null ? '' : val);
      if (s.length > 50) s = s.slice(0, 50) + '\u2026';
      return '"' + s + '"';
    }
    if (type === 'boolean') return String(val);
    if (type === 'number') return String(val);
    if (type === 'function') {
      var name = val.displayName || val.name || '';
      return '\u0192 ' + name + '()';
    }
    if (type === 'array') return '[' + val.length + ' item' + (val.length !== 1 ? 's' : '') + ']';
    if (type === 'object') {
      var keys = Object.keys(val);
      return '{' + keys.length + ' key' + (keys.length !== 1 ? 's' : '') + '}';
    }
    return String(val);
  }

  // Create a type badge element for a prop row.
  function createTypeBadge(type) {
    var badge = document.createElement('span');
    badge.style.cssText = [
      'font-size: 11px',
      'color: ' + TOKENS.colors.textMuted,
      'background: ' + TOKENS.colors.surfaceAlt,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 0 3px',
      'flex-shrink: 0',
      'line-height: 1.6',
      'text-transform: lowercase'
    ].join(';');
    badge.textContent = type;
    return badge;
  }

  // Render expanded JSON content for an object or array prop value.
  function renderExpandedValue(val) {
    var pre = document.createElement('pre');
    pre.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 11px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surfaceAlt,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 6px 8px',
      'margin: 4px 0 2px 0',
      'overflow-x: auto',
      'max-height: 200px',
      'white-space: pre-wrap',
      'word-break: break-all'
    ].join(';');
    try {
      pre.textContent = JSON.stringify(val, null, 2);
    } catch (e) {
      pre.textContent = String(val);
    }
    return pre;
  }

  // Render a single prop row with name, type badge, value, expand/copy behavior.
  function renderPropRow(propName, propValue) {
    var type = propType(propValue);
    var isExpandable = type === 'object' || type === 'array';
    var isCopyable = !isExpandable && type !== 'function';
    var expanded = false;

    var wrapper = document.createElement('div');

    var row = document.createElement('div');
    row.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 6px',
      'padding: 3px 0',
      'font-size: 12px',
      'line-height: 1.4',
      'cursor: ' + (isExpandable || isCopyable ? 'pointer' : 'default')
    ].join(';');

    // Prop name
    var nameEl = document.createElement('span');
    nameEl.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'color: ' + TOKENS.colors.primary,
      'font-weight: 500',
      'white-space: nowrap',
      'flex-shrink: 0'
    ].join(';');
    nameEl.textContent = propName;
    row.appendChild(nameEl);

    // Type badge
    row.appendChild(createTypeBadge(type));

    // Value
    var valueEl = document.createElement('span');
    var valueStyles = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 11px',
      'flex: 1',
      'min-width: 0',
      'overflow: hidden',
      'text-overflow: ellipsis',
      'white-space: nowrap'
    ];

    if (type === 'boolean') {
      valueStyles.push('color: ' + TOKENS.colors.textMuted);
    } else if (type === 'function') {
      valueStyles.push('color: ' + TOKENS.colors.textMuted);
      valueStyles.push('font-style: italic');
    } else if (isExpandable) {
      valueStyles.push('color: ' + TOKENS.colors.textMuted);
    } else {
      valueStyles.push('color: ' + TOKENS.colors.text);
    }

    valueEl.style.cssText = valueStyles.join(';');
    valueEl.textContent = formatPropValue(propValue, type);
    row.appendChild(valueEl);

    // Expand indicator for objects/arrays
    if (isExpandable) {
      var arrow = document.createElement('span');
      arrow.style.cssText = [
        'display: flex',
        'align-items: center',
        'transition: transform 0.15s ease',
        'color: ' + TOKENS.colors.textMuted,
        'flex-shrink: 0',
        'transform: rotate(-90deg)'
      ].join(';');
      arrow.innerHTML = ICONS.chevron;
      row.appendChild(arrow);
    }

    wrapper.appendChild(row);

    // Expand container for objects/arrays
    var expandContainer = null;
    if (isExpandable) {
      expandContainer = document.createElement('div');
      expandContainer.style.display = 'none';
      wrapper.appendChild(expandContainer);
    }

    // Click handler
    row.addEventListener('click', function() {
      if (isExpandable && expandContainer) {
        expanded = !expanded;
        if (expanded) {
          expandContainer.innerHTML = '';
          expandContainer.appendChild(renderExpandedValue(propValue));
          expandContainer.style.display = 'block';
          arrow.style.transform = 'rotate(0deg)';
        } else {
          expandContainer.style.display = 'none';
          arrow.style.transform = 'rotate(-90deg)';
        }
      } else if (isCopyable) {
        var text = type === 'string' ? String(propValue == null ? '' : propValue) : String(propValue);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text);
        }
        kit.showCopiedToast(valueEl);
      }
    });

    // Hover feedback
    row.onmouseenter = function() { row.style.background = TOKENS.colors.surfaceAlt; };
    row.onmouseleave = function() { row.style.background = 'transparent'; };

    return wrapper;
  }

  // Capture surrounding DOM context (parent and siblings) for AI context.
  function captureContextHTML(element) {
    var parent = element.parentElement;
    if (!parent) return kit.getUtils().passwordSafeOuterHTML(element).substring(0, 2000);
    var clone = parent.cloneNode(true);
    kit.getUtils().redactPasswordValueAttrs(clone, parent);
    // Strip script/style content and deeply nested children to keep context compact
    var scripts = clone.querySelectorAll('script, style');
    for (var i = 0; i < scripts.length; i++) scripts[i].remove();
    var html = clone.outerHTML;
    if (html.length > 4000) html = html.substring(0, 4000) + '...';
    return html;
  }

  // Build a serializable props snapshot of element's component, converting
  // non-JSON-safe values to descriptors. Passwords are redacted.
  function serializeProps(props, element) {
    var result = {};
    var keys = Object.keys(props);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (key === 'children') continue;
      var val = props[key];
      if (typeof val === 'function') {
        result[key] = '[Function]';
      } else if (val instanceof Element) {
        result[key] = '[Element: ' + val.tagName.toLowerCase() + ']';
      } else {
        try { JSON.stringify(val); result[key] = val; }
        catch (e) { result[key] = String(val); }
      }
    }
    return kit.getUtils().passwordSafeValue(result, element);
  }

  // Send React component data to the AI agent via the indicator compose tab.
  function sendReactPropsToAgent(element, info) {
    var indicator = window.__devtool_indicator;
    if (!indicator || !indicator.addAttachment) return;

    var propsSnapshot = serializeProps(info.props, element);
    var contextHTML = captureContextHTML(element);

    var reactProps = {
      component: info.componentName,
      props: propsSnapshot,
      source: info.source || null,
      contextHTML: contextHTML
    };

    indicator.addAttachment('style-edit', {
      label: info.componentName + ' React props',
      summary: info.componentName + ' component props + source location',
      selector: state.selector || '',
      changes: state.changes.slice(),
      screenshots: { before: state.beforeScreenshotId || null, after: null },
      reactProps: reactProps
    });

    indicator.setMessage('Update the ' + info.componentName + ' component:');
    indicator.switchTab('compose');
    indicator.togglePanel(true);
  }

  // Render a collapsible section displaying React component info for the selected element.
  // Returns null if no React component is detected.
  function renderReactComponentSection(element) {
    var info = detectReactComponent(element);
    if (!info) return null;

    var propKeys = Object.keys(info.props);
    var sectionTitle = 'React: ' + info.componentName;
    var section = kit.createSection(sectionTitle, propKeys.length, 0);
    section.setExpanded(false);

    // Source row (if available)
    if (info.source && info.source.fileName) {
      var srcRow = document.createElement('div');
      srcRow.style.cssText = [
        'padding: 2px 0 4px 0',
        'font-size: 11px',
        'line-height: 1.4'
      ].join(';');

      var srcValue = document.createElement('span');
      srcValue.style.cssText = [
        'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        'color: ' + TOKENS.colors.textMuted,
        'font-size: 11px',
        'word-break: break-all'
      ].join(';');
      var srcText = info.source.fileName;
      if (info.source.lineNumber) srcText += ':' + info.source.lineNumber;
      srcValue.textContent = srcText;
      srcRow.appendChild(srcValue);

      section.contentEl.appendChild(srcRow);
    }

    // Props list
    for (var i = 0; i < propKeys.length; i++) {
      var key = propKeys[i];
      // Skip children prop (React internal) and key/ref
      if (key === 'children') continue;
      section.contentEl.appendChild(renderPropRow(key, info.props[key]));
    }

    // "Edit via AI" button
    var editBtn = document.createElement('button');
    editBtn.style.cssText = [
      'width: 100%',
      'margin-top: 6px',
      'padding: 6px 12px',
      'background: ' + TOKENS.colors.primary,
      'color: ' + TOKENS.colors.textInverse,
      'border: none',
      'border-radius: ' + TOKENS.radius.sm,
      'font-size: 12px',
      'font-weight: 600',
      'cursor: pointer',
      'transition: background 0.15s ease'
    ].join(';');
    editBtn.textContent = 'Edit via AI';
    editBtn.onmouseenter = function() { editBtn.style.background = TOKENS.colors.primaryDark; };
    editBtn.onmouseleave = function() { editBtn.style.background = TOKENS.colors.primary; };
    editBtn.onclick = function() { sendReactPropsToAgent(element, info); };
    section.contentEl.appendChild(editBtn);

    return section;
  }

  return {
    captureContextHTML: captureContextHTML,
    serializeProps: serializeProps,
    sendReactPropsToAgent: sendReactPropsToAgent,
    renderReactComponentSection: renderReactComponentSection,
    detectReactComponent: detectReactComponent
  };
});
