// The audit menu: choosing audits, running them and showing how they went.
window.__devtool_part('indicator/audit-menu', [
  'indicator/panel-styles', 'indicator/header-menus', 'indicator/audit-actions'
], function(
  panelStyles, headerMenus, auditActions
) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var TOKENS = I.TOKENS;
  var STYLES = I.STYLES;
  var ICONS = I.ICONS;
  var mountRoot = I.mountRoot;
  var getInMount = I.getInMount;

  // Create the Actions dropdown
  function createActionsDropdown() {
    // Baseline (April 2026): Chrome 114+, Edge 114+, Firefox 125+, Safari 17+.
    // Older browsers fall through to the legacy absolute-positioning code
    // path further down. Keep the legacy block byte-for-byte identical to
    // its pre-migration implementation so we don't regress.
    var supportsPopover = typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype;

    // Progressive enhancement: CSS Anchor Positioning API. When both
    // `anchor-name` and `position-anchor` are supported, the browser
    // places the popover relative to the button via the stylesheet
    // rules emitted by injectAuditMenuStyles(). The JS `repositionMenu`
    // dance (getBoundingClientRect + rAF + resize listener) is skipped
    // entirely on this path, which also fixes the upper-left-corner
    // race that bit pre-anchor implementations.
    var supportsAnchorPositioning =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('anchor-name: --x') &&
      CSS.supports('position-anchor: --x');

    // Inject the popover transition + anchor positioning rules
    // (no-op for legacy browsers; anchor rules only emitted when the
    // feature is detected above inside injectAuditMenuStyles).
    panelStyles.injectAuditMenuStyles();

    var container = document.createElement('div');
    container.style.cssText = STYLES.dropdownContainer;

    var btn = document.createElement('button');
    // The id is required so the #__devtool-audit-btn { anchor-name: ... }
    // rule injected by injectAuditMenuStyles() can target this element.
    // It also makes the button easy to inspect in devtools when triaging
    // positioning regressions.
    btn.id = '__devtool-audit-btn';
    btn.style.cssText = STYLES.dropdownBtn;
    btn.style.borderColor = 'transparent';
    btn.innerHTML = ICONS.audit + ' Audit ' + ICONS.chevronDown;
    container.appendChild(btn);

    var menu = document.createElement('div');
    menu.style.cssText = STYLES.megaMenu;
    menu.id = '__devtool-audit-menu';

    // Modern path: visibility (opacity / transform / pointer-events) is owned
    // by the stylesheet rules from injectAuditMenuStyles() via :popover-open.
    // STYLES.megaMenu still includes the "hidden" defaults so the legacy path
    // can toggle them inline, but inline styles beat stylesheet rules — so
    // when the popover opens, the inline opacity:0 wins and the menu renders
    // invisible. Clear the visibility properties from inline on the modern
    // path so the stylesheet can take over.
    if (supportsPopover) {
      menu.style.opacity = '';
      menu.style.transform = '';
      menu.style.pointerEvents = '';
    }

    // Anchor-positioning path: the `inset: unset` inline expansion from
    // STYLES.megaMenu sets top/right/bottom/left to auto at inline
    // specificity, which would beat the stylesheet's
    // `top: anchor(bottom); left: anchor(left);` rules and leave the
    // menu at the top-layer containing-block origin (viewport 0,0).
    // Clear those four longhands so the stylesheet cascade can apply
    // the anchor() values unopposed.
    //
    // Note: we clear the individual longhands (not the `inset`
    // shorthand) because browsers expand shorthand assignments into
    // longhand inline declarations, and setting `inset = ''` only
    // removes a pending shorthand value — the already-expanded
    // longhands would persist. Clearing the longhands directly is the
    // only reliable way to drop them from the inline style map.
    if (supportsAnchorPositioning) {
      menu.style.top = '';
      menu.style.right = '';
      menu.style.bottom = '';
      menu.style.left = '';
    }

    // Group actions by category
    var sections = [
      { label: 'Quality Audits', ids: ['fullAudit', 'accessibility', 'security', 'securityApi', 'seo'] },
      { label: 'Layout & Visual', ids: ['layoutIssues', 'textFragility', 'responsiveRisk'] },
      { label: 'Debug Context', ids: ['lastClick', 'recentMutations'] },
      { label: 'State & Network', ids: ['captureState', 'networkSummary'] },
      { label: 'Technical', ids: ['domComplexity', 'css', 'performance'] }
    ];

    // Helper: build a menu item with label + description blurb
    function buildMenuItem(action) {
      var item = document.createElement('button');
      item.style.cssText = STYLES.megaMenuItem;
      var labelSpan = document.createElement('span');
      labelSpan.style.cssText = STYLES.megaMenuItemLabel;
      labelSpan.textContent = action.label;
      var descSpan = document.createElement('span');
      descSpan.style.cssText = STYLES.megaMenuItemDesc;
      descSpan.textContent = action.description;
      item.appendChild(labelSpan);
      item.appendChild(descSpan);

      item.onmouseenter = function() {
        item.style.cssText = STYLES.megaMenuItem + ';' + STYLES.megaMenuItemHover;
      };
      item.onmouseleave = function() {
        item.style.cssText = STYLES.megaMenuItem;
      };

      item.onclick = function(e) {
        e.stopPropagation();
        dismissMenu();
        auditActions.runAuditAction(action);
      };

      return item;
    }

    // Legacy close handle. Assigned inside the legacy branch below; the
    // `dismissMenu` helper reads this so the shared scope can invoke the
    // block-scoped closeDropdown defined inside the legacy path.
    var legacyClose = null;

    // Unified dismissal: hide the popover on the modern path, fall through
    // to the legacy close routine otherwise. Safe to call before
    // legacyClose is assigned because this wrapper is only invoked in
    // response to a click on an already-open menu item, by which time
    // one of the two paths has wired itself up.
    function dismissMenu() {
      if (supportsPopover) {
        try {
          if (menu.matches && menu.matches(':popover-open')) {
            menu.hidePopover();
          }
        } catch (_e) {
          // hidePopover() can throw InvalidStateError if the menu was
          // already dismissed by a light-dismiss race. Swallow it — the
          // menu is closed either way.
        }
      } else if (legacyClose) {
        legacyClose();
      }
    }

    // Top row: first 4 sections as columns
    var topSections = sections.slice(0, 4);
    var topRow = document.createElement('div');
    topRow.style.cssText = STYLES.megaMenuTopRow;

    topSections.forEach(function(section, colIndex) {
      var col = document.createElement('div');
      col.style.cssText = STYLES.megaMenuColumn;
      if (colIndex === topSections.length - 1) {
        col.style.cssText = STYLES.megaMenuColumn + ';' + STYLES.megaMenuColumnLast;
      }

      var header = document.createElement('div');
      header.style.cssText = STYLES.megaMenuColumnHeader;
      header.textContent = section.label;
      col.appendChild(header);

      section.ids.forEach(function(actionId) {
        var action = auditActions.AUDIT_ACTIONS.find(function(a) { return a.id === actionId; });
        if (!action) return;
        col.appendChild(buildMenuItem(action));
      });

      topRow.appendChild(col);
    });

    menu.appendChild(topRow);

    // Bottom row: Technical section spanning full width
    var techSection = sections[4];
    var bottomRow = document.createElement('div');
    bottomRow.style.cssText = STYLES.megaMenuBottomRow;

    var techHeader = document.createElement('div');
    techHeader.style.cssText = STYLES.megaMenuTechnicalHeader;
    techHeader.textContent = techSection.label;
    bottomRow.appendChild(techHeader);

    var techGrid = document.createElement('div');
    techGrid.style.cssText = STYLES.megaMenuTechnicalGrid;

    techSection.ids.forEach(function(actionId) {
      var action = auditActions.AUDIT_ACTIONS.find(function(a) { return a.id === actionId; });
      if (!action) return;
      techGrid.appendChild(buildMenuItem(action));
    });

    bottomRow.appendChild(techGrid);
    menu.appendChild(bottomRow);

    // -----------------------------------------------------------------
    // Path split: modern (native Popover API) vs legacy (JS-positioned
    // position:fixed). Both paths are shown the same DOM, differ only in
    // how the menu is mounted and how it's toggled + positioned.
    //
    // The hover handlers and the scheduleReposition/repositionMenu helpers
    // are shared between both paths because they only read/write local
    // closure state (`isOpen`, `rafPositionId`) which each path manages.
    // -----------------------------------------------------------------

    // Toggle state — read by shared helpers (repositionMenu guard,
    // btn.onmouseenter/leave) and written by both paths' open/close flows.
    var isOpen = false;
    // rAF handle for resize-coalesced reposition. Cancelled in closeDropdown
    // (legacy) and in the 'closed' branch of beforetoggle (modern) to avoid
    // a ghost reposition after the menu is closed.
    var rafPositionId = 0;

    // Reposition the menu relative to the audit button. Uses position: fixed
    // coordinates so ancestor overflow boxes (.tabContent) cannot clip us.
    // Opens upward by default; falls back to opening below when the upward
    // slot would clip the top of the viewport. Used by both paths.
    function repositionMenu() {
      var btnRect = btn.getBoundingClientRect();
      var z = headerMenus.cssZoom(menu);
      var menuRect = menu.getBoundingClientRect();
      var menuW = menuRect.width;
      var menuH = menuRect.height;
      var vw = window.innerWidth;
      var vh = window.innerHeight;

      // Prefer opening above the button (matches previous bottom: 100% behavior).
      var top = btnRect.top - menuH - 4;
      if (top < 8) {
        // Not enough room above; open below the button instead.
        top = btnRect.bottom + 4;
        // Clamp bottom edge to viewport.
        if (top + menuH > vh - 8) {
          top = Math.max(8, vh - menuH - 8);
        }
      }

      var left = btnRect.left;
      if (left + menuW > vw - 8) {
        left = vw - menuW - 8;
      }
      if (left < 8) {
        left = 8;
      }

      menu.style.top = top / z + 'px';
      menu.style.left = left / z + 'px';
    }

    // Stable handler reference so removeEventListener matches addEventListener.
    // Declared once in the closure (NOT recreated per open) so open/close
    // flows always reference the same function identity. Shared by both paths.
    function scheduleReposition() {
      if (rafPositionId) {
        cancelAnimationFrame(rafPositionId);
      }
      rafPositionId = requestAnimationFrame(function() {
        rafPositionId = 0;
        if (isOpen) {
          repositionMenu();
        }
      });
    }

    // Hover affordance on the audit button. Shared by both paths.
    btn.onmouseenter = function() {
      if (!isOpen) {
        btn.style.background = 'color-mix(in srgb, ' + TOKENS.colors.text + ' 8%, transparent)';
        btn.style.borderColor = 'transparent';
        btn.style.color = TOKENS.colors.primary;
      }
    };
    btn.onmouseleave = function() {
      if (!isOpen) {
        btn.style.background = 'transparent';
        btn.style.borderColor = 'transparent';
        btn.style.color = TOKENS.colors.textMuted;
      }
    };

    if (!supportsPopover) {
      // ==================== LEGACY PATH ====================
      // Byte-for-byte the pre-migration behavior: menu appended to the
      // dropdownContainer, manual outside-click/scroll close, manual open
      // and close helpers. Kept intact for pre-baseline browsers.

      container.appendChild(menu);

      function handleScrollClose() {
        closeDropdown();
      }

      // Iter 13 migration: prefer composedPath() over Node.contains() so
      // outside-click detection is O(1) relative to the event path length
      // instead of walking the entire subtree.
      function handleOutsideClick(e) {
        var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
        if (path) {
          if (path.indexOf(container) === -1) closeDropdown();
          return;
        }
        if (!container.contains(e.target)) {
          closeDropdown();
        }
      }

      function openDropdown() {
        isOpen = true;
        // Apply visible styles FIRST so offsetWidth/offsetHeight are accurate
        // when repositionMenu() measures the menu.
        menu.style.cssText = STYLES.megaMenu + ';' + STYLES.megaMenuVisible;

        // Responsive: reduce columns on narrow viewports. Must happen BEFORE
        // repositionMenu() so width/height are measured at final column count.
        var vw = window.innerWidth;
        if (vw < 360) {
          topRow.style.gridTemplateColumns = '1fr 1fr';
          techGrid.style.gridTemplateColumns = '1fr 1fr';
        } else if (vw < 480) {
          topRow.style.gridTemplateColumns = '1fr 1fr';
        } else {
          topRow.style.gridTemplateColumns = '1fr 1fr 1fr 1fr';
          techGrid.style.gridTemplateColumns = '1fr 1fr 1fr';
        }

        // Initial positioning: sync (not rAF) so the menu never flashes at 0,0.
        repositionMenu();

        btn.style.background = 'color-mix(in srgb, ' + TOKENS.colors.text + ' 8%, transparent)';
        btn.style.borderColor = 'transparent';
        btn.style.color = TOKENS.colors.primary;

        // Lifecycle listeners. scroll uses capture:true so it catches scrolls
        // on any ancestor (including .tabContent) since scroll events do not
        // bubble.
        window.addEventListener('resize', scheduleReposition);
        document.addEventListener('scroll', handleScrollClose, { capture: true, passive: true });
        document.addEventListener('click', handleOutsideClick);
      }

      function closeDropdown() {
        isOpen = false;
        menu.style.cssText = STYLES.megaMenu;
        // Clear the dynamic positions so a stale top/left from this open does
        // not flicker into view on the next open before repositionMenu() runs.
        menu.style.top = '';
        menu.style.left = '';

        // Cancel any pending rAF reposition to avoid a ghost update after close.
        if (rafPositionId) {
          cancelAnimationFrame(rafPositionId);
          rafPositionId = 0;
        }

        btn.style.background = 'transparent';
        btn.style.borderColor = 'transparent';
        btn.style.color = TOKENS.colors.textMuted;

        // Remove with the same function references and option flags used in open.
        window.removeEventListener('resize', scheduleReposition);
        document.removeEventListener('scroll', handleScrollClose, { capture: true, passive: true });
        document.removeEventListener('click', handleOutsideClick);
      }

      btn.onclick = function(e) {
        e.stopPropagation();
        isOpen ? closeDropdown() : openDropdown();
      };

      // Expose to shared-scope dismissMenu so item clicks can close us.
      legacyClose = closeDropdown;

      return container;
    }

    // ==================== MODERN PATH (Popover API) ====================
    // The native HTML Popover API renders the menu in the top layer so no
    // ancestor overflow/contain/transform stacking context can clip it. The
    // browser also handles light-dismiss (outside click) and Escape for us,
    // replacing the handleOutsideClick and keydown wiring from the legacy
    // path.
    //
    // Mount location: same mount root as the rest of the indicator (shadow
    // root if iter 15's shadow-root.js is active, else document.body). The
    // popover top layer is per-document, so visually the menu still floats
    // above every page element regardless of which tree it's attached to.
    // Mounting inside the same tree as btn is required so the native
    // `popovertarget` attribute can resolve menu.id via the containing
    // tree's getElementById — popovertarget does NOT cross shadow
    // boundaries, so if btn is inside the shadow root, menu must be too.
    menu.popover = 'auto';
    btn.setAttribute('popovertarget', menu.id);
    // Important: menu is NOT appended to `container` on the modern path.
    // It's a sibling of the rest of the indicator UI inside the mount root.
    // The audit button stays inside `container`; the popover is wired back
    // to it only by the popovertarget attribute.
    //
    // Because it lives outside the tab content, re-rendering the compose tab
    // (every panel open) does not remove the previous menu. Retire it here:
    // otherwise menus pile up and popovertarget resolves to the oldest one,
    // wired to a detached button. Hiding first runs its close handler, which
    // drops its window/document listeners.
    var staleMenu = getInMount(menu.id);
    if (staleMenu) {
      try { if (staleMenu.hidePopover) staleMenu.hidePopover(); } catch (_e) { /* not open */ }
      if (staleMenu.parentNode) staleMenu.parentNode.removeChild(staleMenu);
    }
    mountRoot().appendChild(menu);

    var resizeListener = null;
    var scrollListener = null;

    menu.addEventListener('beforetoggle', function(e) {
      if (e.newState === 'open') {
        isOpen = true;

        // Responsive column layout must happen BEFORE measuring so the
        // menu has its final dimensions when repositionMenu reads them.
        var vw = window.innerWidth;
        if (vw < 360) {
          topRow.style.gridTemplateColumns = '1fr 1fr';
          techGrid.style.gridTemplateColumns = '1fr 1fr';
        } else if (vw < 480) {
          topRow.style.gridTemplateColumns = '1fr 1fr';
        } else {
          topRow.style.gridTemplateColumns = '1fr 1fr 1fr 1fr';
          techGrid.style.gridTemplateColumns = '1fr 1fr 1fr';
        }

        if (!supportsAnchorPositioning) {
          // Legacy rAF path for engines with the Popover API but without
          // CSS Anchor Positioning (Firefox stable as of writing, older
          // Safari). Compute position AFTER the browser has laid out the
          // popover in the top layer.
          //
          // DOUBLE rAF is required: a single rAF callback runs after
          // style/layout for the current frame but BEFORE the popover's
          // top-layer promotion + display change has been committed in
          // some engines (the HTML spec dispatches beforetoggle before
          // the element is added to the top layer). In that race,
          // offsetWidth/offsetHeight still return 0 and repositionMenu
          // would place the menu at nonsensical coordinates, leaving
          // it at the viewport upper-left.
          //
          // The second rAF nested inside the first guarantees we run
          // AFTER the first post-beforetoggle paint, at which point
          // the popover is laid out in the top layer and the measure
          // call returns real pixel dimensions.
          requestAnimationFrame(function() {
            requestAnimationFrame(function() {
              if (isOpen) repositionMenu();
            });
          });

          // Reposition on window resize. Save the function reference in
          // a closure-scoped var so the matching removeEventListener call
          // in the 'closed' branch can find it.
          resizeListener = scheduleReposition;
          window.addEventListener('resize', resizeListener);
        }
        // Modern anchor-positioning path: the browser handles placement
        // and resize automatically via the stylesheet rules in
        // injectAuditMenuStyles(). No rAF, no resize listener.

        // Active button styling.
        btn.style.background = 'color-mix(in srgb, ' + TOKENS.colors.text + ' 8%, transparent)';
        btn.style.borderColor = 'transparent';
        btn.style.color = TOKENS.colors.primary;

        // Close on any ancestor scroll (matches legacy path behavior,
        // and satisfies the "scroll closes the menu" acceptance
        // criterion on both the anchor-positioning and rAF paths).
        scrollListener = function() {
          try {
            if (menu.matches && menu.matches(':popover-open')) {
              menu.hidePopover();
            }
          } catch (_e) {
            // Swallow InvalidStateError from a race with light-dismiss.
          }
        };
        document.addEventListener('scroll', scrollListener, { capture: true, passive: true });
      } else if (e.newState === 'closed') {
        isOpen = false;

        // Reset button styling.
        btn.style.background = 'transparent';
        btn.style.borderColor = 'transparent';
        btn.style.color = TOKENS.colors.textMuted;

        // Clear computed coordinates so stale top/left from this open does
        // not flicker into view on the next open before repositionMenu runs.
        menu.style.top = '';
        menu.style.left = '';

        // Cancel any pending rAF reposition to avoid a ghost update after close.
        if (rafPositionId) {
          cancelAnimationFrame(rafPositionId);
          rafPositionId = 0;
        }

        // Unregister lifecycle listeners. Must use the same references
        // and option flags we passed to addEventListener above.
        if (resizeListener) {
          window.removeEventListener('resize', resizeListener);
          resizeListener = null;
        }
        if (scrollListener) {
          document.removeEventListener('scroll', scrollListener, { capture: true, passive: true });
          scrollListener = null;
        }
      }
    });

    return container;
  }

  return {
    createActionsDropdown: createActionsDropdown
  };
});
