// Buttons, chips, keys and status rows.
window.__devtool_part('ui-kit/controls', ['ui-kit/icons', 'ui-kit/kit-styles'], function(icons, kitStyles) {
  'use strict';

    function isMac() {
    var nav = window.navigator || {};
    return /Mac|iPhone|iPad|iPod/i.test(nav.platform || nav.userAgent || '');
  }
  var KEY_MAC = { mod: '⌘', shift: '⇧', alt: '⌥', option: '⌥', ctrl: '⌃', enter: '↵', return: '↵' };
  var KEY_ANY = { mod: 'Ctrl', shift: 'Shift', alt: 'Alt', option: 'Alt', ctrl: 'Ctrl', enter: 'Enter', return: 'Enter',
    escape: 'Esc', esc: 'Esc', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
    backspace: '⌫', delete: 'Del', tab: 'Tab', space: 'Space' };

  // keyLabels('Mod+Enter') -> ['⌘', '↵'] on macOS, ['Ctrl', 'Enter'] elsewhere.
  function keyLabels(combo) {
    var mac = isMac();
    return String(combo || '').split('+').filter(Boolean).map(function(k) {
      var low = k.trim().toLowerCase();
      if (mac && KEY_MAC[low]) return KEY_MAC[low];
      if (KEY_ANY[low]) return KEY_ANY[low];
      return k.trim().length === 1 ? k.trim().toUpperCase() : k.trim();
    });
  }

  function kbd(combo) {
    var group = document.createElement('span');
    group.className = 'agnt-kbd-group';
    var labels = keyLabels(combo);
    group.setAttribute('data-keys', String(combo || ''));
    group.setAttribute('aria-label', labels.join(' '));
    labels.forEach(function(l) {
      var k = document.createElement('kbd');
      k.className = 'agnt-kbd';
      k.textContent = l;
      group.appendChild(k);
    });
    return group;
  }

  // ---------------------------------------------------------------------------
  // Button / chip / status row
  // ---------------------------------------------------------------------------
  var VARIANTS = { primary: 1, secondary: 1, ghost: 1, danger: 1 };

  // button({ label, variant, size, icon, iconOnly, kbd, title, onClick,
  //          disabled, pressed, type }) -> <button class="agnt-btn">
  function button(o) {
    o = o || {};
    var b = document.createElement('button');
    b.type = o.type || 'button';
    b.className = 'agnt-btn';
    b.setAttribute('data-variant', VARIANTS[o.variant] ? o.variant : 'secondary');
    if (o.size === 'sm' || o.size === 'lg') b.setAttribute('data-size', o.size);
    var label = o.label == null ? '' : String(o.label);
    if (o.icon) b.appendChild(icons.icon(o.icon, o.iconSize || 16));
    if (o.iconOnly) {
      b.setAttribute('data-icon-only', '');
      if (!label) console.warn('[DevTool] ui-kit: icon-only button needs a label for its accessible name');
      b.setAttribute('aria-label', label);
      b.title = o.title || (label + (o.kbd ? ' (' + keyLabels(o.kbd).join('+') + ')' : ''));
    } else {
      var span = document.createElement('span');
      span.className = 'agnt-btn-label';
      span.textContent = label;
      b.appendChild(span);
      if (o.title) b.title = o.title;
      if (o.kbd) b.appendChild(kbd(o.kbd)).setAttribute('aria-hidden', 'true');
    }
    if (o.kbd) b.setAttribute('aria-keyshortcuts', String(o.kbd).replace(/\bMod\b/, isMac() ? 'Meta' : 'Control'));
    if (o.pressed !== undefined) b.setAttribute('aria-pressed', o.pressed ? 'true' : 'false');
    if (o.disabled) b.disabled = true;
    if (typeof o.onClick === 'function') b.addEventListener('click', o.onClick);
    return b;
  }

  // chip({ label, tone, icon, mono, title, onRemove }) -> <span class="agnt-chip">
  function chip(o) {
    o = typeof o === 'string' ? { label: o } : (o || {});
    var c = document.createElement('span');
    c.className = 'agnt-chip';
    if (kitStyles.TONES.indexOf(o.tone) !== -1) c.setAttribute('data-tone', o.tone);
    if (o.mono) c.setAttribute('data-mono', '');
    if (o.icon) c.appendChild(icons.icon(o.icon, 12));
    var l = document.createElement('span');
    l.className = 'agnt-chip-label';
    l.textContent = o.label == null ? '' : String(o.label);
    c.appendChild(l);
    c.title = o.title || l.textContent;
    if (typeof o.onRemove === 'function') {
      var x = document.createElement('button');
      x.type = 'button';
      x.className = 'agnt-chip-remove';
      x.setAttribute('aria-label', 'Remove ' + l.textContent);
      x.appendChild(icons.icon('x', 12));
      x.addEventListener('click', function(e) { e.stopPropagation(); o.onRemove(c); });
      c.appendChild(x);
    }
    return c;
  }

  var TONE_ICON = { success: 'checkCircle', warning: 'alert', danger: 'alertCircle', info: 'info', agent: 'agent', chaos: 'bolt', accent: 'info' };

  // statusRow({ tone, icon, text, detail, action: { label, onClick, variant } })
  //   -> { el, update(partial) }
  // One whole sentence plus an optional action. The sentence wraps and is
  // never truncated; only the detail line clamps to two lines.
  function statusRow(o) {
    var el = document.createElement('div');
    el.className = 'agnt-status';
    el.setAttribute('role', 'status');
    var iconWrap = document.createElement('span');
    iconWrap.className = 'agnt-status-icon';
    var body = document.createElement('div');
    body.className = 'agnt-status-body';
    var text = document.createElement('div');
    text.className = 'agnt-status-text';
    var detail = document.createElement('div');
    detail.className = 'agnt-status-detail';
    body.appendChild(text);
    body.appendChild(detail);
    var actionWrap = document.createElement('div');
    actionWrap.className = 'agnt-status-action';
    el.appendChild(iconWrap);
    el.appendChild(body);
    el.appendChild(actionWrap);
    var cur = {};
    function update(p) {
      cur = Object.assign({}, cur, p || {});
      if (kitStyles.TONES.indexOf(cur.tone) !== -1) el.setAttribute('data-tone', cur.tone);
      else el.removeAttribute('data-tone');
      iconWrap.textContent = '';
      var ic = cur.icon || TONE_ICON[cur.tone];
      if (ic) iconWrap.appendChild(icons.icon(ic, 16));
      iconWrap.hidden = !ic;
      text.textContent = cur.text == null ? '' : String(cur.text);
      detail.textContent = cur.detail == null ? '' : String(cur.detail);
      detail.hidden = !cur.detail;
      if (cur.detail) detail.title = String(cur.detail);
      actionWrap.textContent = '';
      if (cur.action && cur.action.label) {
        actionWrap.appendChild(button({ label: cur.action.label, variant: cur.action.variant || 'secondary', size: 'sm',
          icon: cur.action.icon, onClick: cur.action.onClick }));
      }
      actionWrap.hidden = !(cur.action && cur.action.label);
    }
    update(o);
    return { el: el, update: update };
  }

  return {
    isMac: isMac,
    keyLabels: keyLabels,
    kbd: kbd,
    button: button,
    chip: chip,
    statusRow: statusRow
  };
});
