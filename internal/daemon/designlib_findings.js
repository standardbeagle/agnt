// Runs in the sealed content frame. Refuse ambiguous text ownership, paint
// and pseudo-element coverage rather than guessing a background colour.
globalThis.statePaint = (names, pad, checks) => {
  const el = renderState.element, rect = el.getBoundingClientRect();
  const parent = n => n.assignedSlot || n.parentElement || n.getRootNode().host;
  const style = getComputedStyle(el);
  const result = {
    disabledStyle: [style.background, style.textDecoration],
    enabled: !el.matches(':disabled') && !el.closest('[aria-disabled="true"],[inert],[hidden]'),
    interactive: el.matches('button,input,select,textarea,a[href],summary,[role=button],[role=link],[role=switch],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=slider],[role=option]'),
    missing: checks.filter(c => !el.matches(c.candidate)).map(c => c.reason)
  };
  const refuse = reason => Object.assign(result, {contrastReason: reason});
  let ancestors = [], bytes = 0;
  const path = [];
  for (let n = el; n; n = parent(n)) {
    if (path.length >= 128) return refuse('ancestor depth limit');
    path.push(n);
    if (n === el || !names.length) continue;
    const r = n.getBoundingClientRect();
    if (r.bottom < rect.top-pad || r.top > rect.bottom+pad ||
        r.right < rect.left-pad || r.left > rect.right+pad) continue;
    const style = getComputedStyle(n);
    const values = names.map(name => style.getPropertyValue(name));
    bytes += values.reduce((total,v) => total + v.length, 0);
    if (bytes > 65536) return refuse('ancestor style limit');
    ancestors.push(values);
  }
  if (names.length) result.ancestors = ancestors;
  let range;
  if (el instanceof HTMLInputElement && el.type === 'text') {
    // A native editor's text lives in the UA shadow tree. Ask Chrome for
    // its actual range. Neither the value nor its length leaves this world.
    if (!el.value.length || el.matches(':autofill')) return refuse('empty or autofilled field');
    if (!el.createValueRange) return refuse('native text geometry unavailable');
    range = el.createValueRange(0, el.value.length);
  } else {
    const text = Array.from(el.childNodes).filter(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
    if (text.length !== 1 || el.children.length) return refuse('no single direct text node');
    range = document.createRange();
    range.selectNodeContents(text[0]);
  }
  const lines = range.getClientRects();
  if (lines.length !== 1) return refuse('no single line of text');
  const r = lines[0];
  if (r.width < 2 || r.height < 2 || r.left < rect.left || r.right > rect.right ||
      r.top < rect.top || r.bottom > rect.bottom) return refuse('text outside element');
  // In forced colours Chrome returns the adjusted system colour for
  // color, but can still serialize the original currentColor for fill.
  const forced = matchMedia('(forced-colors: active)').matches && style.forcedColorAdjust === 'auto';
  if (style.textShadow !== 'none') return refuse('text shadow');
  if (!forced && style.webkitTextFillColor !== style.color) return refuse('different text fill colour');
  if (!style.color.startsWith('rgb(')) return refuse('non-opaque or unsupported text colour');
  // Computed transparent colours can retain nonzero RGB channels.
  const transparent = color => /^rgba\(\d+, \d+, \d+, 0\)$/.test(color);
  // The canvas is painted even outside the root box. HTML propagates
  // the body's background only when the root lacks a colour and image
  // and neither element has containment. Never assume a white canvas.
  const root = document.documentElement, canvas = getComputedStyle(root);
  const paintsCanvas = (n, s) => n === root ||
    (n === document.body && n.localName === 'body' && root.localName === 'html' &&
     transparent(canvas.backgroundColor) && canvas.backgroundImage === 'none' &&
     canvas.contain === 'none' && s.contain === 'none');
  let bg;
  for (const n of path) {
    const s = getComputedStyle(n);
    if (s.opacity !== '1') return refuse('opacity below 1');
    if (s.filter !== 'none' || s.backdropFilter !== 'none' ||
        s.mixBlendMode !== 'normal' || s.maskImage !== 'none') return refuse('filter, blend or mask');
    for (const pseudo of ['::before','::after']) {
      const p = getComputedStyle(n,pseudo);
      if (p.content === 'none' || p.content === 'normal' || p.display === 'none') continue;
      // CSSOM does not expose a reliable rect for generated content.
      if (p.backgroundImage !== 'none' || !transparent(p.backgroundColor) ||
          ['Top','Right','Bottom','Left'].some(side => parseFloat(p['border'+side+'Width']))) return refuse('generated content may cover text');
    }
    if (!bg) {
      if (s.backgroundImage !== 'none' || s.boxShadow.includes('inset') || s.backgroundClip === 'text') return refuse('background image, inset shadow or text clip');
      if (transparent(s.backgroundColor)) continue;
      if (!s.backgroundColor.startsWith('rgb(')) return refuse('non-opaque or unsupported background');
      const box = n.getBoundingClientRect();
      if (!paintsCanvas(n,s) && (r.left < box.left || r.top < box.top || r.right > box.right || r.bottom > box.bottom)) return refuse('background does not cover text');
      bg = s.backgroundColor;
    }
  }
  if (!bg) return refuse('no opaque background');
  Object.assign(result,{bg, fg:style.color, x:r.left-rect.left, y:r.top-rect.top, w:r.width,h:r.height});
  return result;
};
