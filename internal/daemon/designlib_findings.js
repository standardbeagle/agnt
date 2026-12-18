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
  let ancestors = [], bytes = 0;
  const path = [];
  for (let n = el; n; n = parent(n)) {
    if (path.length >= 128) return result;
    path.push(n);
    if (n === el || !names.length) continue;
    const r = n.getBoundingClientRect();
    if (r.bottom < rect.top-pad || r.top > rect.bottom+pad ||
        r.right < rect.left-pad || r.left > rect.right+pad) continue;
    const style = getComputedStyle(n);
    const values = names.map(name => style.getPropertyValue(name));
    bytes += values.reduce((total,v) => total + v.length, 0);
    if (bytes > 65536) return result;
    ancestors.push(values);
  }
  if (names.length) result.ancestors = ancestors;
  const text = Array.from(el.childNodes).filter(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
  if (text.length !== 1 || el.children.length) return result;
  const range = document.createRange();
  range.selectNodeContents(text[0]);
  const lines = range.getClientRects();
  if (lines.length !== 1) return result;
  const r = lines[0];
  if (r.width < 2 || r.height < 2 || r.left < rect.left || r.right > rect.right ||
      r.top < rect.top || r.bottom > rect.bottom) return result;
  if (style.webkitTextFillColor !== style.color || style.textShadow !== 'none') return result;
  const transparent = 'rgba(0, 0, 0, 0)';
  let bg;
  for (const n of path) {
    const s = getComputedStyle(n);
    if (s.opacity !== '1' || s.filter !== 'none' || s.backdropFilter !== 'none' ||
        s.mixBlendMode !== 'normal' || s.maskImage !== 'none') return result;
    for (const pseudo of ['::before','::after']) {
      const p = getComputedStyle(n,pseudo);
      if (p.content === 'none' || p.content === 'normal' || p.display === 'none') continue;
      // CSSOM does not expose a reliable rect for generated content.
      if (p.backgroundImage !== 'none' || p.backgroundColor !== transparent ||
          ['Top','Right','Bottom','Left'].some(side => parseFloat(p['border'+side+'Width']))) return result;
    }
    if (!bg) {
      if (s.backgroundImage !== 'none' || s.boxShadow.includes('inset') || s.backgroundClip === 'text') return result;
      if (s.backgroundColor === transparent) continue;
      if (!s.backgroundColor.startsWith('rgb(')) return result;
      const box = n.getBoundingClientRect();
      if (r.left < box.left || r.top < box.top || r.right > box.right || r.bottom > box.bottom) return result;
      bg = s.backgroundColor;
    }
  }
  if (bg) Object.assign(result,{bg, fg:style.color, x:r.left-rect.left, y:r.top-rect.top, w:r.width,h:r.height});
  return result;
};
