// The panel's header and the menus that open from it.
window.__devtool_part('indicator/header-menus', ['indicator/tabs', 'indicator/panel'], function(tabs, panel) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var ICONS = I.ICONS;
  var state = I.state;
  var panelLayout = I.panelLayout;

  // Closes every header / composer dropdown except `keep`.
  function closeHeaderMenus(keep) {
    if (!state.panel) return;
    Array.prototype.forEach.call(state.panel.querySelectorAll('.__devtool-hmenu-pop'), function(m) {
      if (m !== keep) hideHeaderMenu(m);
    });
    Array.prototype.forEach.call(state.panel.querySelectorAll('.__devtool-hmenu > button'), function(b) {
      if (!keep || b.parentNode !== keep.parentNode) b.setAttribute('aria-expanded', 'false');
    });
  }

  // Panel header — a single row: title (also the drag handle for detach /
  // move / re-dock), the tab strip, persona chip, the layout menu, close.
  function createPanelHeader() {
    var header = document.createElement('div');
    header.className = '__devtool-panel-header';
    header.title = 'Drag to move or detach';

    var title = document.createElement('div');
    title.className = '__devtool-panel-title';
    title.innerHTML = '<span class="__devtool-panel-mark" aria-hidden="true">' + ICONS.logo + '</span><span>agnt</span>';
    header.appendChild(title);

    header.appendChild(tabs.createTabBar());

    var spacer = document.createElement('div');
    spacer.className = '__devtool-panel-spacer';
    header.appendChild(spacer);

    // Dev OIDC persona chip (persona-chip.js). It renders nothing when the
    // project declares no dev-oidc block.
    if (window.__devtool_personaChip) {
      header.appendChild(window.__devtool_personaChip.create());
    }

    header.appendChild(createLayoutMenu());

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = '__devtool-icon-btn';
    closeBtn.innerHTML = ICONS.close;
    closeBtn.setAttribute('aria-label', 'Close panel');
    closeBtn.title = 'Close panel (Ctrl+Y)';
    closeBtn.onclick = function(e) { e.stopPropagation(); panel.togglePanel(false); };
    header.appendChild(closeBtn);

    if (typeof ResizeObserver === 'function') new ResizeObserver(tabs.fitTabs).observe(header);
    return header;
  }

  // A small menu button in the header; the panel-position buttons
  // (popover / dock left / dock right / float) live in its dropdown.
  function createLayoutMenu() {
    var wrap = document.createElement('div');
    wrap.className = '__devtool-hmenu';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = '__devtool-icon-btn __devtool-layout-btn';
    btn.innerHTML = ICONS.layout;
    btn.setAttribute('aria-label', 'Panel position');
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
    btn.title = 'Panel position';
    var menu = document.createElement('div');
    menu.className = '__devtool-hmenu-pop __devtool-layout-menu';
    menu.hidden = true;
    var sw = panelLayout.createModeSwitch();
    // Each position button carries its name beside the icon in the menu.
    Array.prototype.forEach.call(sw.querySelectorAll('button'), function(b) {
      var label = document.createElement('span');
      label.textContent = b.getAttribute('aria-label');
      b.appendChild(label);
      b.addEventListener('click', function() { setHeaderMenu(menu, btn, false); });
    });
    menu.appendChild(sw);
    btn.onclick = function(e) { e.stopPropagation(); setHeaderMenu(menu, btn, menu.hidden); };
    wrap.appendChild(btn);
    wrap.appendChild(menu);
    return wrap;
  }

  // Opens or closes one header dropdown; opening one closes the others.
  function setHeaderMenu(menu, btn, open) {
    if (open) closeHeaderMenus(menu);
    if (open) showHeaderMenu(menu, btn); else hideHeaderMenu(menu);
    btn.setAttribute('aria-expanded', String(!!open));
  }

  // A dropdown opens in the browser's top layer (a manual popover), placed
  // beside its button. The message card and the tab content both clip their
  // overflow, so an absolutely positioned menu lost every entry that did not
  // fit inside the card. Without popover support it stays absolute.
  function showHeaderMenu(menu, btn) {
    menu.hidden = false;
    if (typeof menu.showPopover !== 'function') return;
    menu.setAttribute('popover', 'manual');
    try { menu.showPopover(); } catch (e) { menu.removeAttribute('popover'); return; }
    placeHeaderMenu(menu, btn);
  }

  function hideHeaderMenu(menu) {
    menu.hidden = true;
    if (!menu.hasAttribute('popover')) return;
    try { menu.hidePopover(); } catch (e) { /* already closed, or detached */ }
  }

  // placeHeaderMenu opens the composer's menu upward and the header's menus
  // downward, takes the other side when that one is too small, and keeps the
  // whole menu inside the viewport.
  function placeHeaderMenu(menu, btn) {
    var edge = 8, gap = 6;
    var z = cssZoom(menu);
    var st = menu.style;
    st.position = 'fixed';
    st.margin = '0';
    st.right = 'auto';
    st.bottom = 'auto';
    st.maxHeight = (window.innerHeight - 2 * edge) / z + 'px';
    st.overflowY = 'auto';
    // Measured in window pixels; written back in the menu's own, which CSS
    // zoom on the page (or an ancestor) scales again.
    var b = btn.getBoundingClientRect();
    var mr = menu.getBoundingClientRect();
    var w = mr.width, h = mr.height;
    var above = b.top - gap - h;
    var below = b.bottom + gap;
    var up = !!btn.closest('.__devtool-compose-bar');
    if (up && above < edge) up = false;
    else if (!up && below + h > window.innerHeight - edge && above >= edge) up = true;
    var top = Math.min(up ? above : below, window.innerHeight - edge - h);
    var left = menu.classList.contains('__devtool-layout-menu') ? b.right - w : b.left;
    left = Math.min(left, window.innerWidth - edge - w);
    st.top = Math.max(edge, top) / z + 'px';
    st.left = Math.max(edge, left) / z + 'px';
  }

  // cssZoom is the CSS zoom el is drawn at (1 where the browser cannot say).
  function cssZoom(el) {
    var z = el && el.currentCSSZoom;
    return typeof z === 'number' && z > 0 ? z : 1;
  }

  // An open dropdown follows its button when the window or the panel moves it.
  function replaceOpenHeaderMenus() {
    if (!state.panel) return;
    Array.prototype.forEach.call(state.panel.querySelectorAll('.__devtool-hmenu-pop[popover]'), function(m) {
      var btn = m.parentNode && m.parentNode.querySelector('button');
      if (!m.hidden && btn) placeHeaderMenu(m, btn);
    });
  }

  return {
    closeHeaderMenus: closeHeaderMenus,
    createPanelHeader: createPanelHeader,
    setHeaderMenu: setHeaderMenu,
    cssZoom: cssZoom,
    replaceOpenHeaderMenus: replaceOpenHeaderMenus
  };
});
