// The computed styles in the panel: sections, rows and their refresh.
window.__devtool_style_editor_part('style-rows', [
  'theme', 'state', 'number-values', 'stylesheets', 'kit', 'change-ledger', 'page-selection',
  'edit-scope', 'rule-target', 'number-controls', 'grid-control', 'value-controls', 'css-variables',
  'rule-edits', 'rule-edit-panel', 'style-edits', 'requests', 'undo-history', 'source-rows',
  'frame-client'
], function(
  theme, state, numberValues, stylesheets, kit, changeLedger, pageSelection, editScope, ruleTarget,
  numberControls, gridControl, valueControls, cssVariables, ruleEdits, ruleEditPanel, styleEdits,
  requests, undoHistory, sourceRows, frameClient
) {
  'use strict';

  var TOKENS = theme.TOKENS;
  var STRUCTURED_PROPERTIES = valueControls.STRUCTURED_PROPERTIES;
  var undoLine = kit.undoLine;
  var ui = kit.ui;

  // Numeric properties that are commonly scrubbed and keep their range slider visible.
  var ALWAYS_SLIDER_PROPERTIES = {
    'opacity': true,
    'font-weight': true,
    'line-height': true
  };

  // Property-to-category mapping for computed style grouping.
  // Each key is a category name; the value is an array of property name
  // prefixes or exact names.  A property matches the first category whose
  // list contains an entry that the property starts with.
  var STYLE_CATEGORIES = {
    'Layout': [
      'display', 'position', 'top', 'right', 'bottom', 'left',
      'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
      'flex-', 'grid-', 'order', 'float', 'clear', 'overflow',
      'z-index', 'box-sizing', 'vertical-align',
      // Flex and grid alignment and spacing: the controls a design tool's
      // layout section puts first.
      'justify-', 'align-', 'place-', 'gap', 'row-gap', 'column-gap',
      'aspect-ratio'
    ],
    'Spacing': [
      'margin-', 'padding-', 'scroll-padding-', 'scroll-margin-', 'inset-'
    ],
    'Typography': [
      'font-size', 'font-weight', 'font-family', 'font-style', 'font-variant',
      'line-height', 'color', 'text-align', 'text-decoration', 'text-transform',
      'letter-spacing', 'word-spacing', 'white-space', 'text-indent',
      'text-overflow', 'text-shadow'
    ],
    'Background': [
      'background-color', 'background-image', 'background-position',
      'background-repeat', 'background-size'
    ],
    'Border': [
      'border-width', 'border-style', 'border-color', 'border-radius',
      'border-top-', 'border-right-', 'border-bottom-', 'border-left-',
      'border-image', 'outline'
    ],
    'Effects': [
      'opacity', 'box-shadow', 'transform', 'perspective', 'backface-visibility', 'transition', 'filter',
      'transform-origin', 'transform-style', 'perspective-origin',
      'clip-path', 'mask-image', 'mask-size', 'mask-position', 'mask-repeat', 'mask-mode',
      'backdrop-filter', 'translate', 'rotate', 'scale', 'animation', 'animation-name', 'cursor', 'pointer-events', 'visibility', 'mix-blend-mode', 'background-blend-mode', 'isolation', 'mask-composite'
    ]
  };

  // Order of categories for display purposes
  var CATEGORY_ORDER = ['Layout', 'Spacing', 'Typography', 'Background', 'Border', 'Effects'];

  // Determine which category a CSS property belongs to.
  // Returns the category name or null if it does not match any.
  function categorizeProperty(property) {
    for (var ci = 0; ci < CATEGORY_ORDER.length; ci++) {
      var cat = CATEGORY_ORDER[ci];
      var prefixes = STYLE_CATEGORIES[cat];
      for (var pi = 0; pi < prefixes.length; pi++) {
        var prefix = prefixes[pi];
        if (property === prefix || property.indexOf(prefix) === 0) {
          return cat;
        }
      }
    }
    return null;
  }

  var SIDE_GROUPS = {
    padding: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
    margin: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
    'border-radius': ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius']
  };

  // Compare declarations, not resolved pixels. A browser can resolve auto to
  // a nonzero width, and authors can explicitly choose an initial value.
  function authoredProperties(element) {
    var authored = Object.create(null);
    var targets = pageSelection.isInSelection(element) ? changeLedger.activeSelection() : [element];
    function collect(style) {
      if (!style) return;
      for (var i = 0; i < style.length; i++) authored[style[i]] = true;
    }
    var scope = stylesheets.ruleScope();
    if (!stylesheets.isPseudoElement(scope)) targets.forEach(function(el) { collect(el.style); });
    stylesheets.walkReadableRules(function(ctx) {
      var selector = ctx.conditionsActive && !stylesheets.isPseudoElement(scope) ? ctx.resolvedSelector : '';
      if (scope && stylesheets.ruleInScope(ctx, scope)) selector = stylesheets.scopeSelectorForRule(ctx, scope) || selector;
      if (selector && targets.some(function(el) { return stylesheets.matchesSelectorSafe(el, selector); })) collect(ctx.rule.style);
    });
    return authored;
  }

  function extractComputedStyles(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return [];
    var computed = stylesheets.rowStyle(element);
    var authored = authoredProperties(element);
    var seen = Object.create(null), groups = {};
    CATEGORY_ORDER.forEach(function(cat) { groups[cat] = []; });
    function add(prop, category, fallback) {
      var cat = category || categorizeProperty(prop);
      if (!cat || seen[prop]) return;
      var entry = { category: cat, property: prop, value: computed.getPropertyValue(prop) || fallback || '',
        isDefault: !authored[prop] };
      seen[prop] = entry;
      groups[cat].push(entry);
    }
    for (var i = 0; i < computed.length; i++) add(computed[i]);
    if (stylesheets.isPseudoElement(state.scope)) {
      add('content', 'Typography', 'normal');
      add('background-color', 'Background', 'transparent');
    }
    // Some CSSOM implementations only enumerate set properties.
    ['position','top','right','bottom','left','gap','flex-direction','flex-wrap','justify-content',
      'align-items','grid-template-columns','grid-template-rows','grid-template-areas','opacity',
      'transform','transform-origin','translate','rotate','scale','perspective','perspective-origin',
      'backface-visibility','transform-style',
      'filter','backdrop-filter','transition','animation','animation-name','clip-path','mask-image','mask-size','mask-position','mask-repeat','mask-mode','mask-composite','mix-blend-mode','background-blend-mode','isolation'].forEach(function(prop) {
      add(prop, null, prop === 'position' ? 'static' : prop === 'opacity' ? '1' :
        /^(top|right|bottom|left)$/.test(prop) ? 'auto' : /^grid|transition|animation/.test(prop) ? 'none' : '');
    });
    if (gridControl.gridChild(element)) {
      ['grid-column', 'grid-row', 'grid-area'].forEach(function(prop) {
        add(prop, 'Layout', 'auto');
        if (!/^(auto\s*\/\s*)*auto$/.test(seen[prop].value)) seen[prop].isDefault = false;
      });
    }
    Object.keys(SIDE_GROUPS).forEach(function(prop) {
      var cat = prop === 'border-radius' ? 'Border' : 'Spacing';
      var sides = SIDE_GROUPS[prop];
      sides.forEach(function(side) { add(side, cat, '0px'); });
      var values = sides.map(function(side) { return seen[side].value; });
      add(prop, cat, values.every(function(v) { return v === values[0]; }) ? values[0] : values.join(' '));
      sides.forEach(function(side) {
        seen[side].group = prop;
        if (!seen[side].isDefault) seen[prop].isDefault = false;
      });
    });

    // Flatten in category order; within a category, in the order a design
    // panel shows them (DESIGN_ORDER), then alphabetical.
    var result = [];
    for (var gi = 0; gi < CATEGORY_ORDER.length; gi++) {
      var catName = CATEGORY_ORDER[gi];
      var entries = groups[catName];
      entries.sort(function(a, b) {
        var ra = designRank(a.property), rb = designRank(b.property);
        if (ra !== rb) return ra - rb;
        return a.property < b.property ? -1 : a.property > b.property ? 1 : 0;
      });
      for (var ei = 0; ei < entries.length; ei++) {
        result.push(entries[ei]);
      }
    }

    return result;
  }

  // The order rows appear in, like a design tool's panel: how the box lays
  // out its children, then its size, then where it sits. Anything else
  // follows alphabetically.
  var DESIGN_ORDER = [
    'display', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'align-content', 'gap', 'row-gap', 'column-gap',
    'grid-template-columns', 'grid-template-rows', 'grid-template-areas', 'grid-column', 'grid-row', 'grid-area', 'justify-items', 'align-self', 'justify-self', 'flex-grow', 'flex-shrink', 'flex-basis', 'order',
    'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', 'aspect-ratio', 'box-sizing',
    'position', 'top', 'right', 'bottom', 'left', 'z-index', 'overflow', 'overflow-x', 'overflow-y',
    'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'color', 'text-align', 'text-transform', 'text-decoration-line',
    'background-color', 'background-image',
    'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
    'border-top-width', 'border-top-style', 'border-top-color',
    'opacity', 'box-shadow', 'filter', 'transform'
  ];
  var DESIGN_RANK = {};
  for (var dri = 0; dri < DESIGN_ORDER.length; dri++) DESIGN_RANK[DESIGN_ORDER[dri]] = dri;
  function designRank(prop) {
    return Object.prototype.hasOwnProperty.call(DESIGN_RANK, prop) ? DESIGN_RANK[prop] : DESIGN_ORDER.length;
  }

  // Refresh the visible value of a property row after a remote edit.
  // Addresses the row's control container by dataset (set in buildPropertyRow)
  // so the lookup survives re-renders that change inline style strings.
  // If the property is not currently rendered (e.g. category collapsed),
  // the next open of that section will read the live value naturally.
  function refreshRowForProperty(property) {
    if (!state.panel || !state.selectedElement) return;
    // Property names are CSS-safe (lowercase letters + hyphens) so direct
    // attribute-selector interpolation is safe. We restrict to property
    // names matching /^[a-z-]+$/ to defend against accidental injection.
    if (!/^[a-z-]+$/.test(property)) return;
    var controlContainer = state.panel.querySelector(
      '[data-property-control="' + property + '"]'
    );
    if (!controlContainer) return;
    var rowEl = controlContainer.parentNode;
    // Keep the live field mounted through a drag or a run of typed digits.
    var active = controlContainer.getRootNode().activeElement;
    if (!state.undoing && !state.redoing && active && controlContainer.contains(active) &&
        (state.editTarget || (state.fieldEdit === property && rowEl.getAttribute('data-mixed') !== '1' &&
          active.matches('input[type=number], input[type=range]')))) return;
    // Re-render with the new value pulled live from the element. The
    // control rebuild path mirrors Reset's behaviour so we know it
    // produces a control consistent with the rest of the panel.
    var liveValue = stylesheets.rowStyle(state.selectedElement).getPropertyValue(property);
    var multiInfo = styleEdits.inspectMultiProperty(property);
    if ((state.editTarget || stylesheets.ruleScope()) && !multiInfo.mixed) liveValue = multiInfo.primaryValue;
    if (rowEl && rowEl.setAttribute) {
      if (multiInfo.mixed) rowEl.setAttribute('data-mixed', '1');
      else rowEl.removeAttribute('data-mixed');
    }
    controlContainer.innerHTML = '';
    var freshControl = valueControls.renderControlForRow(property, liveValue, function(newValue, opts) {
      editFromField(property, newValue, opts, true);
    }, multiInfo);
    controlContainer.appendChild(freshControl);
    syncRowSliderVisibility(rowEl);
    if (rowEl && rowEl.querySelector) {
      var ruleSlot = rowEl.querySelector('[data-rule-edit-slot]');
      if (ruleSlot) ruleEditPanel.populateRuleEditSlot(ruleSlot, property);
    }
  }

  // Apply an edit made in a row's own control. The refreshes it causes leave
  // the number field or slider in use alone (refreshRowForProperty).
  function editFromField(property, value, opts, refresh) {
    var outer = state.fieldEdit;
    state.fieldEdit = property;
    try {
      styleEdits.applyInlineStyleEdit(property, value, undefined, undefined, opts);
      if (refresh || state.selection.length > 1) refreshRowForProperty(property);
    } finally {
      state.fieldEdit = outer;
    }
  }

  function syncRowSliderVisibility(row) {
    if (!row || !row.querySelectorAll) return;
    var active = row.getAttribute('data-row-hovered') === '1' || row.getAttribute('data-row-focused') === '1';
    var sliders = row.querySelectorAll('input[type="range"][data-numeric-slider]');
    for (var i = 0; i < sliders.length; i++) {
      // visibility, not display: the hidden slider keeps its space, so the
      // number field and unit button never move under the pointer on hover.
      if (sliders[i].getAttribute('data-slider-always') === '1') {
        sliders[i].style.visibility = '';
      } else {
        sliders[i].style.visibility = active ? '' : 'hidden';
      }
    }
  }

  // Keep labels to about 20 characters. Keep the edge or
  // corner visible even when the rest of a longhand needs shortening.
  var propertyLabels = {
    'grid-template-columns': 'template columns',
    'grid-template-rows': 'template rows',
    'grid-template-areas': 'template areas'
  };
  ['top-left', 'top-right', 'bottom-left', 'bottom-right'].forEach(function(corner) {
    propertyLabels['border-' + corner + '-radius'] = 'radius ' + corner;
  });
  ['block-start', 'block-end', 'inline-start', 'inline-end', 'top', 'right', 'bottom', 'left'].forEach(function(edge) {
    ['padding', 'margin', 'inset', 'scroll-padding', 'scroll-margin'].forEach(function(prop) {
      if (edge.indexOf('-') >= 0 || prop.indexOf('scroll-') === 0) {
        propertyLabels[prop + '-' + edge] = prop.replace('scroll-padding', 's-pad').replace('scroll-margin', 's-margin') + ' ' + edge;
      }
    });
  });

  function propertyLabel(prop) {
    if (Object.prototype.hasOwnProperty.call(propertyLabels, prop)) return propertyLabels[prop];
    if (prop.length <= 20) return prop;
    var tail = prop.slice(prop.lastIndexOf('-'));
    var start = prop.lastIndexOf('-', prop.length - tail.length - 1);
    if (start > 0 && prop.length - start <= 12) tail = prop.slice(start);
    if (tail.length > 16 || tail.length < 2) return prop.slice(0, 9) + '…' + prop.slice(-10);
    return prop.slice(0, 18 - tail.length).replace(/-$/, '') + '-…' + tail;
  }

  function contextualProperty(prop, cs) {
    if (/^(top|right|bottom|left)$/.test(prop)) return !!cs.position && cs.position !== 'static';
    if (/^flex-/.test(prop)) return /flex$/.test(cs.display);
    if (/^grid-(column|row|area)$/.test(prop)) return false;
    if (/^grid-/.test(prop)) return /grid$/.test(cs.display);
    return /^(gap|row-gap|column-gap|justify-|align-|place-)/.test(prop) && /(flex|grid)$/.test(cs.display);
  }

  function preferredSections(element, entries) {
    var cs = stylesheets.rowStyle(element);
    var text = !/(grid|flex)$/.test(cs.display) &&
      (/^inline/.test(cs.display) || /^(H[1-6]|P|SPAN|LABEL|A|STRONG|EM|LI)$/.test(element.tagName));
    var second = 'Spacing';
    if (!entries.some(function(e) { return e.category === 'Spacing' && !e.isDefault; })) {
      entries.some(function(e) {
        if (e.isDefault || !e.value || e.value === 'none') return false;
        if (e.property === 'background-image') second = 'Background';
        else if (/^(box-shadow|filter|transform|animation)/.test(e.property)) second = 'Effects';
        return second !== 'Spacing';
      });
    }
    return [text ? 'Typography' : 'Layout', second];
  }

  // Move the live rows into CHANGED while it is open. Each property keeps
  // one control, one editor anchor and one reset action across both views.
  function disclosure(sections) {
    var strip = kit.createSection('CHANGED', 0, 0);
    strip.dataset.changedStrip = '';
    strip.firstChild.style.background = TOKENS.colors.accentBg || TOKENS.colors.surfaceAlt;
    strip.firstChild.onmouseleave = function() {
      strip.firstChild.style.background = TOKENS.colors.accentBg || TOKENS.colors.surfaceAlt;
    };
    strip.setExpanded(false);
    var changed = [], wasGrid, lastTotal = 0;
    // Moving a focused field drops its focus and the rest of a typed number,
    // and pulls a slider out from under the pointer. A row in use stays where
    // it is; release() moves it once focus has left it.
    var held = false, pressed = false, watching = false;
    function rowInUse() {
      if (state.undoing || state.redoing || !strip.isConnected) return null;
      var active = strip.getRootNode().activeElement;
      return active && active.matches('input, textarea') ? active.closest('[data-property-row]') : null;
    }
    // A press elsewhere takes the focus first and clicks later. Rows move
    // after the click, so it lands where it was aimed.
    function down() { pressed = true; }
    function up() {
      setTimeout(function() { pressed = false; release(); }, 0);
    }
    function watch(on) {
      if (watching === on) return;
      watching = on;
      var change = on ? 'addEventListener' : 'removeEventListener';
      window[change]('pointerdown', down, true);
      window[change]('pointerup', up, true);
      window[change]('pointercancel', up, true);
    }
    function release() {
      if (pressed && strip.isConnected) return;
      if (rowInUse()) return;
      watch(false);
      if (held && strip.isConnected) refresh();
    }
    strip.rowEntered = function() { pressed = false; watch(true); };
    strip.rowLeft = function() { setTimeout(release, 0); };
    var more = strip.contentEl.appendChild(ui.caption(''));
    more.dataset.changedElsewhere = '';
    // Count pending edits, not controls. A single row can edit a selection.
    function elsewhere() {
      var scope = editScope.editScopeLabel(), selection = changeLedger.activeSelection();
      function different(ch) { return (ch.scope || 'inline') !== scope; }
      if (state.frameClient) return state.frameClient.syncedChanges.filter(different).length;
      var count = 0;
      changeLedger.allLedgersWithChanges().concat(changeLedger.narrowOnlyWithChanges()).forEach(function(l) {
        count += state.editTarget || selection.indexOf(l.element) < 0 ? l.changes.length : l.changes.filter(different).length;
      });
      ruleEdits.pendingRuleEdits().forEach(function(re) {
        if (state.editTarget ? !ruleTarget.targetsEdit(re) : re.scope !== stylesheets.ruleScope() ||
            !selection.some(function(el) { return stylesheets.matchesSelectorSafe(el, re.resolvedSelector); })) count++;
      });
      return count;
    }
    var moves = document.createElement('div');
    strip.contentEl.appendChild(moves);
    function renderMoves() {
      moves.textContent = '';
      state.ledgers.concat(changeLedger.narrowOnlyWithChanges()).forEach(function(ledger) {
        (ledger.requests || ledger.changes).forEach(function(change) {
          if (change.kind === 'revert') {
            var revert = moves.appendChild(document.createElement('div'));
            revert.style.cssText = 'display:flex;align-items:center;gap:6px;overflow-wrap:anywhere';
            var description = revert.appendChild(document.createElement('span'));
            description.style.cssText = 'min-width:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden';
            description.title = description.textContent = cssVariables.revertLabel(change);
            var dismiss = revert.appendChild(ui.button('Undo', function() { requests.dismissRevert(ledger, change); }));
            dismiss.dataset.undoRevert = '';
            dismiss.style.cssText += ';margin-left:auto;' + undoLine;
            return;
          }
        });
      });
    }
    var reset = document.createElement('button');
    reset.type = 'button';
    reset.textContent = 'Reset';
    reset.style.cssText = 'min-height:24px;background:none;color:inherit;border:none;cursor:pointer';
    reset.onclick = function(e) {
      e.stopPropagation();
      changed.slice().forEach(function(ctrl) { ctrl.resetBtn.click(); });
    };
    strip.firstChild.appendChild(reset);
    var widths = ui.caption('');
    widths.dataset.changedWidths = '';
    strip.firstChild.insertBefore(widths, reset);
    var search = document.createElement('input');
    search.type = 'search';
    search.placeholder = 'Find a property';
    search.setAttribute('aria-label', search.placeholder);
    search.style.cssText = 'display:block;box-sizing:border-box;margin:6px 12px;width:calc(100% - 24px);height:28px;padding:0 8px;border:1px solid #79889c;border-radius:6px;font:12px system-ui;color:' + TOKENS.colors.text + ';background:' + TOKENS.colors.surface;
    function refresh() {
      if (!state.selectedElement) return;
      var cs = stylesheets.rowStyle(state.selectedElement);
      var grid = /grid$/.test(cs.display);
      if (wasGrid !== undefined && wasGrid !== grid) refreshRowForProperty('grid-template-areas');
      wasGrid = grid;
      var query = search.value.trim().toLowerCase();
      var expanded = strip.contentEl.style.display !== 'none';
      changed = [];
      var inUse = rowInUse();
      held = false;
      sections.forEach(function(section) {
        if (section.disclose(cs, query, changed, expanded && !query ? strip.contentEl : null, inUse)) held = true;
      });
      var labels = [];
      function add(ch) { if (ch.widths && labels.indexOf(ch.widths) < 0) labels.push(ch.widths); }
      changeLedger.allLedgersWithChanges().concat(changeLedger.narrowOnlyWithChanges()).forEach(function(l) { l.changes.forEach(add); });
      ruleEdits.pendingRuleEdits().forEach(add);
      if (state.frameClient) state.frameClient.syncedChanges.forEach(add);
      widths.textContent = labels.join(' · ');
      var other = elsewhere();
      more.hidden = !other;
      more.textContent = other ? other + ' more on other elements or in other scopes' : '';
      renderMoves();
      var total = changeLedger.totalPendingChanges();
      var grew = total > lastTotal;
      // Opening CHANGED would push the row in use down the panel.
      if (grew && !expanded && inUse) held = true;
      else lastTotal = total;
      if (grew && !expanded && !inUse) {
        strip.setExpanded(true);
        return refresh();
      }
      reset.hidden = !changed.length;
      strip.style.display = (total || (inUse && strip.contains(inUse))) && !query ? 'block' : 'none';
      strip.updateCount(total - other);
    }
    search.oninput = refresh;
    strip.firstChild.addEventListener('click', function() {
      refresh();
      if (strip.contentEl.style.display !== 'none') {
        changed.forEach(function(ctrl) { refreshRowForProperty(ctrl.property); });
      }
    });
    strip.refreshDisclosure = refresh;
    refresh();
    return [strip, search];
  }

  function renderComputedStylesSections(styles) {
    if (!styles || styles.length === 0) return [];

    var preferred = preferredSections(state.selectedElement, styles);
    var importantProps = stylesheets.scanImportantProperties(state.selectedElement);

    // Group styles by category for section rendering
    var byCategory = {};
    for (var i = 0; i < styles.length; i++) {
      var s = styles[i];
      if (!byCategory[s.category]) {
        byCategory[s.category] = [];
      }
      byCategory[s.category].push(s);
    }

    var sections = [];
    for (var ci = 0; ci < CATEGORY_ORDER.length; ci++) {
      (function(cat) {
        var entries = byCategory[cat];
        if (!entries || entries.length === 0) return;

        var labelCounts = Object.create(null);
        entries.forEach(function(entry) {
          var label = propertyLabel(entry.property);
          labelCounts[label] = (labelCounts[label] || 0) + 1;
        });
        var section = kit.createSection(cat, entries.length, 0);
        section.setExpanded(preferred.indexOf(cat) >= 0 && entries.some(function(e) { return !e.isDefault; }));

        // Track rows and controls for refresh
        var rowControls = [];
        var showingAll = false;

        function changedStrip() {
          return (state.panel && state.panel.querySelector('[data-changed-strip]')) || { rowEntered: function() {}, rowLeft: function() {} };
        }

        // Build a property row with blue dot, name, control, and optional !important icon.
        function buildPropertyRow(entry) {
          var row = document.createElement('div');
          // Tag the row + control container with the property name so the
          // shared design-state listener can address them by attribute
          // selector (refreshRowForProperty) without relying on inline
          // style-string matching, which is brittle across re-renders.
          row.dataset.propertyRow = entry.property;
          if (entry.isDefault) row.dataset.defaultProperty = '';
          row.style.cssText = [
            'display: flex',
            'align-items: center',
            'gap: 6px',
            'padding: 3px 0',
            'font-size: 12px',
            'line-height: 1.4',
            'min-width: 0',
            'max-width: 100%',
            'box-sizing: border-box'
          ].filter(Boolean).join(';');

          row.addEventListener('mouseenter', function() {
            row.setAttribute('data-row-hovered', '1');
            syncRowSliderVisibility(row);
          });
          row.addEventListener('mouseleave', function() {
            row.removeAttribute('data-row-hovered');
            syncRowSliderVisibility(row);
          });
          row.addEventListener('focusin', function() {
            row.setAttribute('data-row-focused', '1');
            syncRowSliderVisibility(row);
            changedStrip().rowEntered();
          });
          row.addEventListener('focusout', function(e) {
            if (e && e.relatedTarget && row.contains(e.relatedTarget)) return;
            row.removeAttribute('data-row-focused');
            syncRowSliderVisibility(row);
            changedStrip().rowLeft();
          });

          // Blue dot indicator (hidden by default)
          var dot = document.createElement('span');
          dot.style.cssText = [
            'width: 6px',
            'height: 6px',
            'border-radius: 50%',
            'background: ' + TOKENS.colors.primary,
            'flex-shrink: 0',
            'display: ' + (changeLedger.isInlineStyleEdited(entry.property) ? 'inline-block' : 'none')
          ].join(';');
          row.appendChild(dot);

          // Property name
          var nameEl = document.createElement('span');
          nameEl.style.cssText = [
            'font: 500 12px system-ui, sans-serif',
            'color: ' + (entry.isDefault ? TOKENS.colors.textMuted : TOKENS.colors.text),
            'overflow-wrap: anywhere',
            'flex: 0 1 min(100px, 30%)'
          ].join(';');
          var label = propertyLabel(entry.property);
          nameEl.textContent = labelCounts[label] > 1 ? entry.property : label;
          nameEl.setAttribute('data-property-label', '');
          nameEl.setAttribute('aria-label', entry.property);
          nameEl.title = entry.property;
          row.appendChild(nameEl);

          var multiInfo = styleEdits.inspectMultiProperty(entry.property);
          if (multiInfo.mixed) {
            row.setAttribute('data-mixed', '1');
          }

          // WYSIWYG scrubber: for numeric rows, turn the property-name label
          // into a drag/wheel handle so users can adjust the value without
          // typing. Detection mirrors detectControlType so we only attach
          // the affordance to rows that have a meaningful numeric value.
          // Commit flows through applyInlineStyleEdit (the same write path
          // the per-row controls use), so the design-state event dispatches
          // and the mini palette mirrors the change in real time.
          var scrubDetected = valueControls.detectControlType(entry.property, entry.value);
          var isMultiNumeric = false;
          if (scrubDetected.type !== 'numeric' && !STRUCTURED_PROPERTIES[entry.property] && state.selection.length > 1) {
            for (var mni = 0; mni < multiInfo.values.length; mni++) {
              if (numberValues.parseNumericUnit(multiInfo.values[mni])) { isMultiNumeric = true; break; }
            }
          }
          if ((scrubDetected.type === 'numeric' && typeof scrubDetected.config.value === 'number') || isMultiNumeric) {
            // Step heuristic: opacity / line-height want 0.01 per pixel of
            // drag for fine-grained control; integer-valued properties get
            // 1 per pixel which feels natural for px / % / rem ranges
            // typical of the panel.
            var scrubStep = (scrubDetected.config && scrubDetected.config.range && scrubDetected.config.range.step < 1) ? 0.01 : 1;
            var multiScrubCtx = null, ruleScrub;
            numberControls.attachScrubber(nameEl, {
              onBeforeStart: function() {
                multiScrubCtx = null;
                ruleScrub = state.editTarget ? { gesture: {} } : null;
                if (state.editTarget || (state.frameClient && state.frameClient.selector) || state.selection.length <= 1) return true;
                var sel = state.selection.slice();
                var nums = [];
                var commonU = null;
                for (var si = 0; si < sel.length; si++) {
                  var p = numberValues.parseNumericUnit(styleEdits.readElementPropertyForMulti(sel[si], entry.property));
                  if (!p) {
                    kit.showNotice('warning', 'Cannot scrub mixed units', 'Mixed units; type a value to set all');
                    return false;
                  }
                  if (commonU === null) commonU = p.unit;
                  else if (p.unit !== commonU) {
                    kit.showNotice('warning', 'Cannot scrub mixed units', 'Mixed units; type a value to set all');
                    return false;
                  }
                  nums.push(p.num);
                }
                multiScrubCtx = { elements: sel, startNums: nums, unit: commonU || '', started: false };
                return true;
              },
              readValue: function() {
                // Read from the live element rather than the cached entry
                // value so the scrubber composes with mid-session edits
                // (palette changes, undo, the per-row reset button).
                if (!state.selectedElement) return entry.value;
                return styleEdits.readElementPropertyForMulti(state.selectedElement, entry.property);
              },
              onScrub: function(newValue, delta) {
                if (state.frameClient) {
                  var draft = multiScrubCtx ? multiScrubCtx.startNums.map(function(start) {
                    return String(Math.round((start + delta) * 100) / 100) + multiScrubCtx.unit;
                  }) : [newValue];
                  frameClient.previewFrameGesture(entry.property, draft);
                  return;
                }
                if (multiScrubCtx && multiScrubCtx.elements.length > 1) {
                  var vals = [];
                  for (var i = 0; i < multiScrubCtx.elements.length; i++) {
                    var n = Math.round((multiScrubCtx.startNums[i] + (delta || 0)) * 100) / 100;
                    vals.push(multiScrubCtx.unit ? (n + multiScrubCtx.unit) : String(n));
                  }
                  styleEdits.applyMultiStyleEdit(multiScrubCtx.elements, entry.property, vals, undefined, undefined,
                    multiScrubCtx.started ? { coalesceWithTop: true } : { commitStep: true });
                  multiScrubCtx.started = true;
                } else {
                  styleEdits.applyInlineStyleEdit(entry.property, newValue, undefined, undefined, ruleScrub);
                }
                dot.style.display = 'inline-block';
                resetBtn.style.display = 'inline-block';
                section.updateChanged(changeLedger.countCategoryChanges(entries));
                // Reflect the new value in the per-row control without a
                // full row rebuild — keeps the scrub feel snappy.
                refreshRowForProperty(entry.property);
              },
              onCommit: function(newValue, delta) {
                if (state.frameClient) {
                  frameClient.restoreFrameGesture();
                  if (!delta) return;
                }
                if (multiScrubCtx && multiScrubCtx.elements.length > 1) {
                  var vals = [];
                  for (var i = 0; i < multiScrubCtx.elements.length; i++) {
                    var n = Math.round((multiScrubCtx.startNums[i] + (delta || 0)) * 100) / 100;
                    vals.push(multiScrubCtx.unit ? (n + multiScrubCtx.unit) : String(n));
                  }
                  styleEdits.applyMultiStyleEdit(multiScrubCtx.elements, entry.property, vals, undefined, undefined,
                    multiScrubCtx.started ? { coalesceWithTop: true } : { commitStep: true });
                  multiScrubCtx = null;
                } else {
                  styleEdits.applyInlineStyleEdit(entry.property, newValue, undefined, undefined, ruleScrub);
                }
                refreshRowForProperty(entry.property);
              },
              onRevert: function(originalValue) {
                if (state.frameClient) {
                  frameClient.restoreFrameGesture();
                  multiScrubCtx = null;
                  refreshRowForProperty(entry.property);
                  return;
                }
                if (multiScrubCtx && multiScrubCtx.elements.length > 1) {
                  var vals = [];
                  for (var i = 0; i < multiScrubCtx.elements.length; i++) {
                    var n = Math.round(multiScrubCtx.startNums[i] * 100) / 100;
                    vals.push(multiScrubCtx.unit ? (n + multiScrubCtx.unit) : String(n));
                  }
                  styleEdits.applyMultiStyleEdit(multiScrubCtx.elements, entry.property, vals, undefined, undefined, { coalesceWithTop: true });
                  multiScrubCtx = null;
                } else {
                  if (ruleScrub) {
                    var top = state.history[state.history.length - 1];
                    if (top && top.gesture === ruleScrub.gesture) undoHistory.undo();
                  } else styleEdits.applyInlineStyleEdit(entry.property, originalValue);
                }
                refreshRowForProperty(entry.property);
              },
              step: scrubStep
            });
            // Tooltip hint so the affordance is discoverable on hover; the
            // full property name leads, since a long name is cut with an
            // ellipsis in the row.
            nameEl.title = entry.property + ': drag to change, or Alt+wheel (Shift = ×10, Esc = revert)';
          }

          // Warning icon for !important properties
          if (importantProps[entry.property]) {
            var warnIcon = document.createElement('button');
            warnIcon.type = 'button';
            warnIcon.style.cssText = [
              'flex-shrink: 0',
              'font-size: 13px',
              'line-height: 1',
              'cursor: help',
              'background: none',
              'color: inherit',
              'border: none',
              'padding: 0'
            ].join(';');
            warnIcon.textContent = '\u26A0';
            warnIcon.title = entry.property + ' has !important in stylesheet';
            warnIcon.setAttribute('aria-label', warnIcon.title);
            warnIcon.onclick = function(e) {
              e.stopPropagation();
              kit.showNotice('warning', 'Stylesheet priority', this.title);
            };
            row.appendChild(warnIcon);
          }

          // Value control
          var controlContainer = document.createElement('div');
          controlContainer.dataset.propertyControl = entry.property;
          controlContainer.style.cssText = [
            'flex: 1',
            'min-width: 0',
            'overflow: hidden'
          ].join(';');

          var resetBtn = document.createElement('button');
          resetBtn.setAttribute('data-row-aux', '1');
          resetBtn.style.cssText = [
            'background: none',
            'border: none',
            'color: ' + TOKENS.colors.textMuted,
            'cursor: pointer',
            'padding: 0 2px',
            'font-size: 14px',
            'line-height: 1',
            'flex-shrink: 0',
            'display: ' + (changeLedger.isInlineStyleEdited(entry.property) ? 'inline-block' : 'none'),
            'opacity: 1'
          ].join(';');
          resetBtn.innerHTML = '&#x21ba;';
          resetBtn.title = 'Reset to original';

          var control = valueControls.renderControlForRow(entry.property, entry.value, function(newValue, opts) {
            editFromField(entry.property, newValue, opts);
            dot.style.display = 'inline-block';
            resetBtn.style.display = 'inline-block';
            section.updateChanged(changeLedger.countCategoryChanges(entries));
            ruleEditPanel.populateRuleEditSlot(ruleEditSlot, entry.property);
          }, multiInfo);
          controlContainer.appendChild(control);
          row.appendChild(controlContainer);

          var ruleEditSlot = ruleEditPanel.renderRuleEditSlot(entry.property);
          row.appendChild(ruleEditPanel.cascadeButton(entry.property, ruleEditSlot));

          // Line-break helper so aux items (token menu + reset) wrap to line 2
          // when the panel is in narrow layout (< 400px).
          var rowBreak = document.createElement('span');
          rowBreak.setAttribute('data-row-break', '1');
          rowBreak.setAttribute('aria-hidden', 'true');
          row.appendChild(rowBreak);

          // A token menu: the page's design tokens that fit this property.
          var tokSel = cssVariables.tokenSelect(entry.property, function(v) {
            styleEdits.applyInlineStyleEdit(entry.property, v);
            refreshRowForProperty(entry.property);
            dot.style.display = 'inline-block';
            resetBtn.style.display = 'inline-block';
            section.updateChanged(changeLedger.countCategoryChanges(entries));
          });
          if (tokSel) row.appendChild(tokSel);

          row.appendChild(ruleEditSlot);

          resetBtn.addEventListener('click', function(e) {
            e.stopPropagation();
            styleEdits.resetInlineStyleEdit(entry.property);
            ruleEditPanel.populateRuleEditSlot(ruleEditSlot, entry.property);
            dot.style.display = 'none';
            resetBtn.style.display = 'none';
            // Replace control with fresh one showing restored value
            var liveValue = stylesheets.rowStyle(state.selectedElement).getPropertyValue(entry.property);
            var nextMulti = styleEdits.inspectMultiProperty(entry.property);
            if (nextMulti.mixed) row.setAttribute('data-mixed', '1');
            else row.removeAttribute('data-mixed');
            controlContainer.innerHTML = '';
            var freshControl = valueControls.renderControlForRow(entry.property, liveValue, function(newValue, opts) {
              editFromField(entry.property, newValue, opts);
              dot.style.display = 'inline-block';
              resetBtn.style.display = 'inline-block';
              section.updateChanged(changeLedger.countCategoryChanges(entries));
              ruleEditPanel.populateRuleEditSlot(ruleEditSlot, entry.property);
            }, nextMulti);
            controlContainer.appendChild(freshControl);
            syncRowSliderVisibility(row);
            section.updateChanged(changeLedger.countCategoryChanges(entries));
          });
          row.appendChild(resetBtn);

          sourceRows.showRowSource(row);
          return { entry: entry, row: row, dot: dot, resetBtn: resetBtn, controlContainer: controlContainer,
            ruleEditSlot: ruleEditSlot, property: entry.property };
        }

        var visible = document.createElement('div');
        var defaults = document.createElement('div');
        defaults.dataset.defaults = '';
        var divider = document.createElement('div');
        divider.textContent = 'Defaults';
        divider.style.cssText = 'font-size:11px;padding:6px 0;border-top:1px solid ' + TOKENS.colors.border;
        defaults.appendChild(divider);
        var toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.dataset.showDefaults = '';
        toggle.style.cssText = 'background:none;width:100%;height:28px;border:1px dashed #79889c;border-radius:6px;font:12px system-ui;cursor:pointer;color:' + TOKENS.colors.textMuted;
        section.contentEl.appendChild(visible);
        section.contentEl.appendChild(defaults);
        section.contentEl.appendChild(toggle);
        var groups = Object.create(null), list = [];
        entries.forEach(function(entry) {
          var key = entry.group || entry.property;
          var group = groups[key];
          if (!group) {
            group = groups[key] = { key: key, el: document.createElement('div'), controls: [], open: false };
            list.push(group);
          }
          var ctrl = buildPropertyRow(entry);
          rowControls.push(ctrl);
          ctrl.home = document.createElement('div');
          ctrl.home.appendChild(ctrl.row);
          group.el.appendChild(ctrl.home);
          group.controls.push(ctrl);
        });
        var lastQuery = '', previousExpanded, previousCount = 0;
        function refresh() { state.panel.querySelector('[data-changed-strip]').refreshDisclosure(); }
        list.forEach(function(group) {
          if (!SIDE_GROUPS[group.key]) return;
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.dataset.sides = group.key;
          btn.style.cssText = 'float:right;position:relative;margin:3px 0 0 4px;height:28px;min-width:28px;border:1px solid #79889c;border-radius:6px;cursor:pointer;background:' + TOKENS.colors.surfaceAlt + ';color:' + TOKENS.colors.text;
          group.el.style.overflow = 'hidden';
          group.el.insertBefore(btn, group.el.firstChild);
          group.button = btn;
          btn.onclick = function() {
            group.open = !group.open;
            group.controls.forEach(function(ctrl) {
              if (!!ctrl.entry.group === group.open) refreshRowForProperty(ctrl.property);
            });
            refresh();
          };
        });
        toggle.onclick = function() { showingAll = !showingAll; refresh(); };
        defaults.__devtoolReveal = function() { if (!showingAll) toggle.click(); };
        section.disclose = function(cs, query, changed, destination, inUse) {
          var kept = false, count = 0, set = 0, folded = 0, matches = 0;
          if (query && !lastQuery) previousExpanded = section.contentEl.style.display !== 'none';
          list.forEach(function(group) {
            var authored = false, modified = false, match = false, sideMatch = false;
            group.controls.forEach(function(ctrl) {
              var edited = changeLedger.isInlineStyleEdited(ctrl.property);
              if (edited) { changed.push(ctrl); count++; modified = true; }
              ctrl.dot.style.display = ctrl.resetBtn.style.display = edited ? 'inline-block' : 'none';
              var parent = edited && destination ? destination : ctrl.home;
              if (ctrl.row.parentNode !== parent) {
                if (ctrl.row === inUse) kept = true;
                else parent.appendChild(ctrl.row);
              }
              if (!ctrl.entry.isDefault || (!edited && !stylesheets.isPseudoElement(state.scope) && state.selectedElement.style.getPropertyValue(ctrl.property))) authored = true;
              if (ctrl.property.indexOf(query) !== -1) {
                match = true;
                if (ctrl.entry.group) sideMatch = true;
              }
            });
            if (authored || modified) set++;
            var primary = authored || modified || contextualProperty(group.key, cs);
            var holder = primary ? visible : defaults;
            var using = !!inUse && group.el.contains(inUse);
            if (group.el.parentNode !== holder) {
              if (using) kept = true;
              else holder.appendChild(group.el);
            }
            if (!primary) folded++;
            if (match) matches++;
            group.el.hidden = !match;
            if (!group.button) return;
            // A group edited through CHANGED must not also show its
            // opposite representation in the original section.
            if (destination && modified && !using) {
              group.el.hidden = true;
              return;
            }
            var sides = group.open || (!!query && sideMatch && group.key.indexOf(query) === -1);
            group.button.textContent = sides ? 'All sides' : 'Sides';
            group.button.setAttribute('aria-expanded', String(sides));
            group.controls.forEach(function(ctrl) {
              ctrl.home.style.display = !!ctrl.entry.group === sides ? 'block' : 'none';
              ctrl.home.__devtoolReveal = function() { if (!!ctrl.entry.group !== group.open) group.button.click(); };
            });
          });
          if (query) section.setExpanded(true);
          else if (lastQuery) section.setExpanded(previousExpanded);
          else if (count > previousCount) section.setExpanded(true);
          section.hidden = !matches;
          previousCount = count;
          lastQuery = query;
          section.updateCount(set + '/' + list.length);
          section.updateChanged(count);
          defaults.style.display = showingAll || query ? 'block' : 'none';
          divider.hidden = !!query;
          toggle.hidden = !!query || !folded;
          toggle.textContent = showingAll ? 'Hide defaults' : 'Show ' + folded + ' default properties';
          toggle.setAttribute('aria-expanded', String(showingAll));
          return kept;
        };

        // Expose a refresh method for rows (used by Reset All)
        section.refreshRows = function() {
          for (var ri = 0; ri < rowControls.length; ri++) {
            var ctrl = rowControls[ri];
            var edited = changeLedger.isInlineStyleEdited(ctrl.property);
            ctrl.dot.style.display = edited ? 'inline-block' : 'none';
            ctrl.resetBtn.style.display = edited ? 'inline-block' : 'none';
            if (ctrl.ruleEditSlot) ruleEditPanel.populateRuleEditSlot(ctrl.ruleEditSlot, ctrl.property);
            if (!edited && state.selectedElement) {
              // Re-render control with restored computed value
              var liveValue = stylesheets.rowStyle(state.selectedElement).getPropertyValue(ctrl.property);
              var mInfo = styleEdits.inspectMultiProperty(ctrl.property);
              if (mInfo.mixed) ctrl.row.setAttribute('data-mixed', '1');
              else ctrl.row.removeAttribute('data-mixed');
              ctrl.controlContainer.innerHTML = '';
              var freshControl = valueControls.renderControlForRow(ctrl.property, liveValue, (function(prop, dot, resetBtn) {
                return function(newValue, opts) {
                  editFromField(prop, newValue, opts);
                  dot.style.display = 'inline-block';
                  resetBtn.style.display = 'inline-block';
                  section.updateChanged(changeLedger.countCategoryChanges(entries));
                };
              })(ctrl.property, ctrl.dot, ctrl.resetBtn), mInfo);
              ctrl.controlContainer.appendChild(freshControl);
            }
          }
          section.updateChanged(changeLedger.countCategoryChanges(entries));
        };

        sections.push(section);
      })(CATEGORY_ORDER[ci]);
    }

    return sections;
  }

  return {
    ALWAYS_SLIDER_PROPERTIES: ALWAYS_SLIDER_PROPERTIES,
    extractComputedStyles: extractComputedStyles,
    refreshRowForProperty: refreshRowForProperty,
    disclosure: disclosure,
    renderComputedStylesSections: renderComputedStylesSections
  };
});
