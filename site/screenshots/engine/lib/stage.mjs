// Stagecraft for recorded browser takes: UI zoom, a camera that pushes in on
// the action, and a visible cursor. Headless Chromium draws no pointer and
// records the whole viewport flat, which is what made the old takes read as
// "small text in a corner, things just happen" — these three fix that in the
// browser itself, so text stays vector-crisp at any zoom (no video upscaling).
//
// Everything here runs in the TOP frame (the proxy chrome). The camera
// transforms <body>, so the content iframe and everything the app draws in it
// (including product UI that lives in the content frame, e.g. design mode's
// panel) move together. agnt's own chrome (indicator, panel, responsive
// workbench) lives in a shadow root on <html>, outside the camera. The cursor,
// lane, badges and wipes also hang off <html>: they are drawn in viewport
// coordinates.

// --- pure geometry (unit-tested) -------------------------------------------

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Camera framing a viewport-space rect: scale s and translate t such that the
// rect's centre lands at the centre of `pane` (default: the whole viewport),
// without showing past the edge of `bounds` (the part of page space that has
// picture; default the whole viewport). Returns {s, tx, ty} in VIEWPORT px
// (p' = s*p + t). A pane is the part of the frame the app owns, e.g. beside an
// open agent lane; with a reflowed lane the bounds are that same pane.
export const cameraFor = (rect, view, {scale, pad = 48, min = 1, max = 2.6, pane, bounds} = {}) => {
  const P = pane || {x: 0, y: 0, width: view.width, height: view.height};
  const B = bounds || {x: 0, y: 0, width: view.width, height: view.height};
  const fit = Math.min(P.width / (rect.width + 2 * pad), P.height / (rect.height + 2 * pad));
  const s = Math.max(min, Math.min(max, scale ?? fit));
  const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  // Keep the bounds covering the pane: tx in [pane.end - s*bounds.end, pane.start - s*bounds.start].
  const axis = (pstart, plen, bstart, blen, c) => {
    const lo = pstart + plen - s * (bstart + blen), hi = pstart - s * bstart;
    return lo <= hi ? clamp(pstart + plen / 2 - s * c, lo, hi) : pstart + plen / 2 - s * (bstart + blen / 2);
  };
  return {s, tx: axis(P.x, P.width, B.x, B.width, cx), ty: axis(P.y, P.height, B.y, B.height, cy)};
};

// Map a rect measured under camera `cam` back to un-zoomed viewport space.
export const uncamera = (rect, cam) => ({
  x: (rect.x - cam.tx) / cam.s, y: (rect.y - cam.ty) / cam.s,
  width: rect.width / cam.s, height: rect.height / cam.s,
});

// The smallest rect holding every rect.
export const unionRect = (rects) => {
  const xs = rects.filter(Boolean);
  if (!xs.length) return null;
  const x0 = Math.min(...xs.map((r) => r.x)), y0 = Math.min(...xs.map((r) => r.y));
  const x1 = Math.max(...xs.map((r) => r.x + r.width)), y1 = Math.max(...xs.map((r) => r.y + r.height));
  return {x: x0, y: y0, width: x1 - x0, height: y1 - y0};
};

// Is rect r inside region g (with `margin` px to spare on every side)?
export const rectInside = (r, g, margin = 0) =>
  r.x >= g.x + margin && r.y >= g.y + margin &&
  r.x + r.width <= g.x + g.width - margin && r.y + r.height <= g.y + g.height - margin;

// Where the wipe's divider stops so it crosses `rect`: the progress p (0 =
// all BEFORE, 1 = all AFTER) that puts the divider (x = W*(1-p)) on the rect's
// centre. BEFORE is the left of the divider, AFTER the right.
export const wipeSplitFor = (rect, width) => clamp(1 - (rect.x + rect.width / 2) / width, 0.05, 0.95);
export const wipeDividerX = (p, width) => width * (1 - p);

// Tile layout for a full-frame two-up compare: two tiles side by side that
// fill the frame under a label row, and the image placement that shows
// `subject` (viewport px; default the whole frame) as large as it fits.
export const compareLayout = (view, subject, {gap = 48, labelH = 88, maxScale = 1.6, crop = false} = {}) => {
  // `gap` is the margin at the frame's edges as well as the space between: the
  // corner marks sit 24 px outside the AFTER tile and stay clear of both.
  const tw = (view.width - 3 * gap) / 2, th = view.height - labelH - 2 * gap;
  const r = subject || {x: 0, y: 0, width: view.width, height: view.height};
  const s = Math.min(maxScale, tw / r.width, th / r.height);
  const iw = view.width * s, ih = view.height * s;
  // crop: each tile is exactly the subject, so nothing beside it shows half cut.
  if (crop) {
    return {tile: {width: r.width * s, height: r.height * s, gap, labelH}, crop: true,
      img: {width: iw, height: ih, left: -r.x * s, top: -r.y * s}, scale: s};
  }
  // A tile is never larger than the picture in it, so nothing is letterboxed.
  const w = Math.min(tw, iw), h = Math.min(th, ih);
  const place = (tlen, ilen, c) => clamp(tlen / 2 - s * c, tlen - ilen, 0);
  return {
    tile: {width: w, height: h, gap, labelH},
    img: {width: iw, height: ih, left: place(w, iw, r.x + r.width / 2), top: place(h, ih, r.y + r.height / 2)},
    scale: s,
  };
};

// Eased points from a to b for a cursor glide (ease-in-out cubic).
export const glidePath = (a, b, steps) => {
  const pts = [];
  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    pts.push({x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e});
  }
  return pts;
};

// Smallest CSS font size that renders at >= `px` on the 1080p frame under
// the stage's UI zoom.
export const legiblePx = (z, px = 26) => Math.ceil((px / (z || 1)) * 2) / 2;

// --- in-page installers (serialized into the top frame) --------------------

// Applied as an init script: zoom the whole chrome (and so the content iframe)
// by z. The iframe lays out at viewport/z CSS px and Chromium rasterizes it at
// the zoomed size, so a 1920x1080 take of a 1280x720 layout is crisp.
export function installZoom(z) {
  if (window.top !== window) return;
  const apply = () => { document.documentElement.style.zoom = String(z); };
  if (document.documentElement) apply();
  else document.addEventListener('readystatechange', apply, {once: true});
}

// Re-apply the zoom (idempotent) — the proxy chrome resets <html>'s style.
export function applyZoom(z) {
  if (document.documentElement.style.zoom !== String(z)) document.documentElement.style.zoom = String(z);
}

// Hide indicator chrome that is noise in a recording (the "exec" micro-toast,
// the live agent output preview). Idempotent; the indicator lives in a
// shadow mount root.
export function quietIndicator() {
  const root = (typeof window.__devtoolGetMountRoot === 'function' && window.__devtoolGetMountRoot()) || document;
  if (root.getElementById && root.getElementById('__agnt_stage_quiet')) return;
  const st = document.createElement('style');
  st.id = '__agnt_stage_quiet';
  st.textContent = '#__devtool-micro-toast,#__devtool-output-preview{display:none!important}';
  (root.host ? root : document.head).appendChild(st);
}

// Hide (or restore) transient product chrome for a snapshot: toasts and the
// micro-toast always, the indicator too when `indicator` is set. Runs in any
// frame (the content frame has its own toast container).
export function productChrome([hide, indicator]) {
  const root = (typeof window.__devtoolGetMountRoot === 'function' && window.__devtoolGetMountRoot()) || document;
  const ids = ['__devtool-toast-container', '__devtool-micro-toast', '__devtool-output-preview'];
  if (indicator) ids.push('__devtool-indicator');
  for (const id of ids) {
    const e = (root.getElementById && root.getElementById(id)) || document.getElementById(id);
    if (!e) continue;
    if (hide) { e.dataset.agntVis = e.style.visibility; e.style.visibility = 'hidden'; }
    else if ('agntVis' in e.dataset) { e.style.visibility = e.dataset.agntVis; delete e.dataset.agntVis; }
  }
}

// Install (idempotent) the cursor element and camera state in the top frame.
export function installStage({z, look}) {
  if (window.__agntStage) return;
  const ns = 'http://www.w3.org/2000/svg';
  const UI = look.ui, MONO = look.mono, DISPLAY = look.display, T = look.tones;
  const toneOf = (tone) => T[tone] || T.info;
  // Each tone has a shape as well as a colour: a cross, a warning, a tick, and
  // agnt's own mark for plain information.
  const ICONS = {bad: '<path d="M8 8l16 16M24 8L8 24"/>', warn: '<path d="M16 5v14M16 26v.5"/>', good: '<path d="M6 17l7 7L26 9"/>',
    info: '<path d="M4 10V4h6M22 4h6v6M28 22v6h-6M10 28H4v-6"/><circle cx="16" cy="16" r="3" fill="currentColor"/>'};
  // Drawn node by node: a page's Trusted Types policy refuses innerHTML.
  const icon = (tone, size, width = 5) => {
    const s = document.createElementNS(ns, 'svg');
    for (const [k, v] of Object.entries({width: size, height: size, viewBox: '0 0 32 32', fill: 'none', stroke: 'currentColor', 'stroke-width': width, 'stroke-linecap': 'square'})) s.setAttribute(k, v);
    s.style.cssText = 'flex:none;display:block;';
    for (const [, tag, attrs] of (ICONS[tone] || ICONS.info).matchAll(/<(\w+) ([^>]*)\/>/g)) {
      const e = document.createElementNS(ns, tag);
      for (const [, k, v] of attrs.matchAll(/([\w-]+)="([^"]*)"/g)) e.setAttribute(k, v);
      s.appendChild(e);
    }
    return s;
  };
  // The selection frame: four corners round `box`, `gap` px outside its edge.
  // A light edge inside a dark one keeps them readable on any page.
  const frameCorners = (box, color, {w, h, gap = 0, stroke = 4}) => {
    const len = Math.max(stroke * 2, Math.min(36 / z, w * .34, h * .42));
    return [['left', 'top'], ['right', 'top'], ['right', 'bottom'], ['left', 'bottom']].map(([sx, sy]) => {
      const e = document.createElement('i');
      e.style.cssText = `position:absolute;${sx}:${-gap}px;${sy}:${-gap}px;width:${len}px;height:${len}px;box-sizing:border-box;` +
        `border-${sx}:${stroke}px solid ${color};border-${sy}:${stroke}px solid ${color};` +
        // Amber is too light for a light edge: a dark one alone keeps it off white.
        `filter:${color === T.warn.fill ? `drop-shadow(0 0 1px ${look.deep}) drop-shadow(0 0 1px ${look.deep})` : `drop-shadow(0 0 .7px #fff) drop-shadow(0 0 .7px #fff) drop-shadow(0 0 1px ${look.deep})`};`;
      e.dataset.dx = sx === 'left' ? -1 : 1; e.dataset.dy = sy === 'top' ? -1 : 1;
      box.appendChild(e);
      return e;
    });
  };
  // The kit's one entrance: the corners close in, then what they hold is there.
  const closeIn = (els, from, ms = 220, delay = 0) => els.forEach((e) => e.animate(
    [{transform: `translate(${e.dataset.dx * from}px,${e.dataset.dy * from}px)`, opacity: 0}, {opacity: 1, offset: .2}, {transform: 'none', opacity: 1}],
    {duration: ms, delay, easing: 'cubic-bezier(.2,.9,.25,1)', fill: 'backwards'}));
  // A picture opens from its left edge.
  const openPlate = (e, ms = 180, delay = 0) => {
    e.animate([{clipPath: 'inset(-8px 100% -8px -8px)'}, {clipPath: 'inset(-8px -8px -8px -8px)'}],
      {duration: ms, delay, easing: 'cubic-bezier(.3,.8,.2,1)', fill: 'backwards'});
  };
  // A plate lands with its words on it: no frame shows it empty, or shows half
  // a letter.
  const landPlate = (e, ms = 180, delay = 0) => {
    e.style.transformOrigin = '0 50%';
    if (delay) e.animate([{visibility: 'hidden'}, {visibility: 'hidden'}], {duration: delay});
    e.animate([{transform: 'scale(.93)'}, {transform: 'none'}], {duration: ms, delay, easing: 'cubic-bezier(.2,.9,.25,1)', fill: 'backwards'});
  };
  // Type sizes on the 1080p frame, after the UI zoom. Films are watched in a
  // docs column and on phones, so a tag's words (TAG), its detail (SUB) and
  // the lane's current step (STEP) are large; the lane's bar and its earlier
  // steps are LANE, and nothing goes under LEG. EDGE keeps every tag and plate
  // off the frame's edges and the caption band.
  const at1080 = (px) => Math.ceil((px / z) * 2) / 2;
  const LEG = at1080(26), LANE = at1080(36), STEP = at1080(50), SUB = at1080(38), TAG = at1080(52);
  const EDGE = 28;
  // The kit's one tag: a plate with the tone's icon and a short head. Anything
  // after ' · ' in the text is detail, set smaller: under the head, or beside
  // it when `inline`. BEFORE/AFTER read as words.
  const tagEl = (text, {tone, fill, ink, px = TAG, max = 860 / z, inline = false, rim = 'rgba(255,255,255,.9)'}) => {
    const t = toneOf(tone), [head, ...rest] = String(text).split(' · ');
    const e = document.createElement('div');
    e.style.cssText = `display:flex;align-items:flex-start;gap:${px * .38}px;box-sizing:border-box;width:max-content;max-width:${max}px;background:${fill || t.fill};color:${ink || t.ink};` +
      `padding:${px * .24}px ${px * .5}px ${px * .3}px ${px * .4}px;box-shadow:0 0 0 1.5px ${rim};word-spacing:.12em;text-align:left;`;
    if (tone) { const i = icon(tone, px * .82, 5.5); i.style.marginTop = `${px * .18}px`; e.appendChild(i); }
    const words = document.createElement('div');
    words.className = 'words';
    words.style.cssText = inline ? `display:flex;align-items:baseline;gap:${px * .5}px;white-space:nowrap;` : 'min-width:0;text-wrap:balance;';
    const line = (s, css) => { const d = document.createElement('div'); d.textContent = s; d.style.cssText = css; words.appendChild(d); };
    line({BEFORE: 'Before', AFTER: 'After'}[head] || head, `font:700 ${px}px/1.16 ${UI};`);
    if (rest.length) line(rest.join(', '), `font:600 ${px * SUB / TAG}px/1.24 ${UI};`);
    e.appendChild(words);
    return e;
  };
  // Balanced lines leave the plate as wide as its limit; pull it in to them.
  const hug = (e) => {
    const w = e.querySelector('.words'), g = document.createRange();
    const k = w.offsetWidth / (w.getBoundingClientRect().width || 1);
    let text = 0;
    for (const d of w.children) { g.selectNodeContents(d); text = Math.max(text, g.getBoundingClientRect().width); }
    if (text) w.style.width = `${Math.ceil(text * k) + 1}px`;
  };
  // A snapshot as an element: an <img> for a data URL, or a <canvas> painted
  // from raw pixels ({w, h, rgba: base64}) when the page's CSP forbids data:
  // images (putImageData is not an image load). Sized and placed by the caller.
  const picture = (src) => {
    if (typeof src === 'string') { const im = document.createElement('img'); im.src = src; return im; }
    const c = document.createElement('canvas');
    c.width = src.w; c.height = src.h;
    const bin = atob(src.rgba), px = new Uint8ClampedArray(bin.length);
    for (let i = 0; i < bin.length; i++) px[i] = bin.charCodeAt(i);
    c.getContext('2d').putImageData(new ImageData(px, src.w, src.h), 0, 0);
    return c;
  };
  // The title bar of the lane and of its terminal.
  const BAR = `word-spacing:.14em;display:flex;align-items:center;gap:10px;height:${LANE * 1.72}px;box-sizing:border-box;padding:0 16px;background:${look.pine};` +
    `font:700 ${LANE * 0.9}px/1 ${UI};color:#fff;white-space:nowrap;overflow:hidden;`;
  // A long title steps its type down to be read whole.
  const fitTitle = (tt) => {
    for (let k = 1; tt.scrollWidth > tt.clientWidth && k > .7; k -= .05) tt.style.fontSize = `${k - .05}em`;
  };
  const barMark = () => { const m = icon('info', LANE * .92, 4); m.style.color = look.mark; return m; };
  const cur = document.createElement('div');
  cur.id = '__agnt_stage_cursor';
  cur.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;' +
    'transition:opacity .25s;opacity:0;';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '26'); svg.setAttribute('height', '30'); svg.setAttribute('viewBox', '0 0 26 30');
  svg.style.cssText = 'position:absolute;left:-3px;top:-2px;filter:drop-shadow(0 2px 3px rgba(0,0,0,.45));';
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M3 2 L3 24 L9 18.5 L13.2 27.5 L17 25.8 L12.8 17 L21 17 Z');
  p.setAttribute('fill', '#fff'); p.setAttribute('stroke', '#111'); p.setAttribute('stroke-width', '1.6');
  p.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(p);
  const ring = document.createElement('div');
  ring.style.cssText = 'position:absolute;left:-18px;top:-18px;width:36px;height:36px;border-radius:50%;' +
    `border:4px solid ${look.mark};opacity:0;transform:scale(.4);`;
  cur.appendChild(ring); cur.appendChild(svg);
  document.documentElement.appendChild(cur);

  // Break opportunities after punctuation, so a long tool call wraps at a
  // boundary ("{types:[" / "responsive_request]}") and never mid-token. An empty
  // pair stays whole ("audit()" never leaves its ")" on a line of its own), and
  // so do the start of a selector or path (".map", "/api"), a file's ending
  // ("styles.css") and a short aside: "(was 14)".
  const breakable = (text) => {
    const s = text.replace(/\(was (?=\S+\))/g, '(was\u00a0');
    const frag = document.createDocumentFragment();
    let buf = '';
    for (let i = 0; i < s.length; i++) {
      buf += s[i];
      if (',;/{}()[]:=|&>.'.includes(s[i]) && i + 1 < s.length && !/[\s\d]/.test(s[i + 1]) && !['()', '[]', '{}'].includes(s[i] + s[i + 1])
        && !(s[i] === '.' && /^[a-z]{1,5}(?![\w.(-])/.test(s.slice(i + 1)))
        && !('([{./'.includes(s[i]) && /^$|\s/.test(s[i - 1] || ''))) {
        frag.appendChild(document.createTextNode(buf)); frag.appendChild(document.createElement('wbr')); buf = '';
      }
    }
    if (buf) frag.appendChild(document.createTextNode(buf));
    return frag;
  };

  window.__agntStage = {
    z,
    laneW: 0,
    laneSide: 'left',
    move(x, y) { cur.style.opacity = '1'; cur.style.transform = `translate(${x / z}px, ${y / z}px)`; },
    hide() { cur.style.opacity = '0'; },
    press() {
      ring.animate([{opacity: .9, transform: 'scale(.4)'}, {opacity: 0, transform: 'scale(1.4)'}],
        {duration: 420, easing: 'ease-out'});
      svg.animate([{transform: 'scale(1)'}, {transform: 'scale(.86)'}, {transform: 'scale(1)'}], {duration: 200});
    },
    // Multiplier from getBoundingClientRect() values in this frame to
    // viewport px (Chromium reports zoomed or unzoomed px by version).
    rectScale() {
      if (this._rk) return this._rk;
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;left:0;top:0;width:100px;height:1px;visibility:hidden;';
      document.documentElement.appendChild(probe);
      const w = probe.getBoundingClientRect().width;
      probe.remove();
      this._rk = w > 0 ? (100 * z) / w : 1;
      return this._rk;
    },
    // The part of the frame the app owns (viewport px): everything but the
    // agent lane.
    pane() {
      const W = innerWidth, H = innerHeight;
      if (!this.laneW) return {x: 0, y: 0, width: W, height: H};
      return this.laneSide === 'right' ? {x: 0, y: 0, width: W - this.laneW, height: H}
        : {x: this.laneW, y: 0, width: W - this.laneW, height: H};
    },
    // --- overlays ----------------------------------------------------------
    // Labels live INSIDE the camera (on <body>) so they stay pinned to the
    // element they mark as the camera moves; the badge and HUD hang off
    // <html> in screen space. All coordinates are viewport px at camera 1.
    // The tag goes on the side with free room (above, below, right, left):
    // clear of the frame edge, the lane, and the other labels' tags.
    label(r, text, tone, only, side, spot, outline = true) {
      const tn = T[tone] ? tone : 'bad', c = T[tn].fill;
      let shown = 1;
      // One spotlight handing over to the next switches at once: fading the new
      // one in over a cleared layer would flash the whole page bright.
      const handover = only && spot && !!document.querySelector('#__agnt_stage_labels [data-spot]');
      // The outgoing label cuts: a plate never dissolves over the page.
      if (only) this.clearLabels();
      let layer = document.getElementById('__agnt_stage_labels');
      if (!layer) {
        layer = document.createElement('div');
        layer.id = '__agnt_stage_labels';
        layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483600;pointer-events:none;';
        document.body.appendChild(layer);
      }
      const box = document.createElement('div');
      // Place the box from where the layer's origin really is on screen, not
      // where it would be on an unscrolled, un-cameraed page: on a raw
      // top-level page that scrolls, or under a camera move (r is in
      // un-cameraed viewport px), that origin is elsewhere. On screen a layer
      // px sits at origin + s*z*px, and r maps back to the screen as r*s + t.
      const cam = this.liveCam();
      const L = layer.getBoundingClientRect();
      const lx = (vx) => (vx * cam.s + cam.tx - L.left) / (cam.s * z), ly = (vy) => (vy * cam.s + cam.ty - L.top) / (cam.s * z);
      box.style.cssText = `position:absolute;left:${lx(r.x - 4)}px;top:${ly(r.y - 4)}px;width:${(r.width + 8) / z}px;` +
        `height:${(r.height + 8) / z}px;${spot ? 'box-shadow:0 0 0 4000px rgba(6,37,28,.82);' : ''}` +
        (spot && !handover ? 'opacity:0;transition:opacity .3s;' : '');
      if (spot) box.dataset.spot = '1';
      layer.appendChild(box);
      if (outline && !spot) {
        const w = (r.width + 8) / z, h = (r.height + 8) / z;
        // The corners are the mark: they close on the element, then its tag opens.
        // On an element that touches the frame's edge they stay just inside it.
        const hold = document.createElement('div'), p = this.pane(), m = 8;
        const x0 = r.x * cam.s + cam.tx, y0 = r.y * cam.s + cam.ty, x1 = x0 + r.width * cam.s, y1 = y0 + r.height * cam.s;
        const inset = (over) => (over > 0 && over < 40 ? over / (cam.s * z) : 0);
        const il = inset(p.x + m + 8 - x0), it = inset(m + 8 - y0), ir = inset(x1 + m + 8 - p.x - p.width), ib = inset(y1 + m + 8 - p.height);
        hold.style.cssText = `position:absolute;left:${il}px;top:${it}px;right:${ir}px;bottom:${ib}px;`;
        box.appendChild(hold);
        closeIn(frameCorners(hold, c, {w: w - il - ir, h: h - it - ib, gap: 4, stroke: 5}), 40 / z, 220);
      }
      if (text) {
        // Pinned inside the camera but sized for the frame: the same type at
        // any zoom.
        const tag = tagEl(text, {tone: tn, px: TAG / cam.s, max: 860 / z / cam.s});
        tag.classList.add('agnt-tag');
        tag.style.position = 'absolute';
        box.appendChild(tag);
        hug(tag);
        const sides = [
          {bottom: '100%', left: '-3px', marginBottom: '18px'},
          {top: '100%', left: '-3px', marginTop: '18px'},
          {left: '100%', top: '-2px', marginLeft: '18px'},
          {right: '100%', top: '-2px', marginRight: '18px'},
        ];
        const apply = (o) => {
          for (const k of ['top', 'bottom', 'left', 'right', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight']) tag.style[k] = '';
          Object.assign(tag.style, o);
        };
        const k = this.rectScale();
        const pane = this.pane();
        const vp = (b) => ({left: b.left * k, right: b.right * k, top: b.top * k, bottom: b.bottom * k});
        const others = [...layer.querySelectorAll('.agnt-tag')].filter((t) => t !== tag).map((t) => vp(t.getBoundingClientRect()));
        const pill = document.getElementById('__agnt_stage_pill');
        if (pill) others.push(vp(pill.getBoundingClientRect()));
        const over = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        const frame = {left: pane.x, right: pane.x + pane.width, top: 0, bottom: pane.height};
        // A preferred side is tried first; it still yields to the pane's edge
        // and to other tags. When no side is free, the least covered wins.
        const k0 = ['top', 'bottom', 'right', 'left'].indexOf(side);
        if (k0 > 0) sides.unshift(...sides.splice(k0, 1));
        const M = EDGE, toCss = 1 / (cam.s * z);
        const safe = {left: frame.left + M, right: frame.right - M, top: M, bottom: frame.bottom - M};
        const target = {left: r.x * cam.s + cam.tx, right: (r.x + r.width) * cam.s + cam.tx, top: r.y * cam.s + cam.ty, bottom: (r.y + r.height) * cam.s + cam.ty};
        let chosen = null, least = Infinity;
        for (const o of sides) {
          apply(o);
          let q = vp(tag.getBoundingClientRect());
          // Above or below, a tag slides along its element to stay in the pane.
          let dx = 0;
          if (o.top === '100%' || o.bottom === '100%') {
            dx = Math.min(0, frame.right - M - q.right) || Math.max(0, frame.left + M - q.left);
            q = {...q, left: q.left + dx, right: q.right + dx};
          }
          const cost = 4 * ((q.right - q.left) * (q.bottom - q.top) - over(q, safe)) + others.reduce((n, t) => n + 2 * over(q, t), 0) + over(q, target);
          if (cost < least - 1) { least = cost; chosen = {...o, ...(dx ? {left: `${-3 + dx * toCss}px`} : {})}; }
          if (least < 1) break;
        }
        apply(chosen || sides[0]);
        let at = vp(tag.getBoundingClientRect());
        // No side had room, but enough of the element is in view to carry the
        // tag: over part of it reads better than cut by the pane's edge.
        const area = (at.right - at.left) * (at.bottom - at.top);
        if (over(at, safe) < area - 1 && over(target, frame) > area) {
          const into = (lo, hi, min, max) => (hi > max ? Math.max(max - hi, min - lo) : Math.max(0, min - lo));
          tag.style.translate = `${into(at.left, at.right, safe.left, safe.right) * toCss}px ${into(at.top, at.bottom, safe.top, safe.bottom) * toCss}px`;
          at = vp(tag.getBoundingClientRect());
        }
        shown = over(at, frame) / ((at.right - at.left) * (at.bottom - at.top) || 1);
        landPlate(tag, 180, outline && !spot ? 80 : 0);
      }
      if (spot && !handover) requestAnimationFrame(() => { box.style.opacity = '1'; });
      return shown; // how much of the tag is inside the app's pane, 0 to 1
    },
    clearLabels() { document.getElementById('__agnt_stage_labels')?.remove(); },
    // A verdict card. mode 'modal' (default): centred, the frame dimmed
    // behind it. mode 'stamp': a compact card that springs in at the top of
    // the app pane over an undimmed page and leaves after `holdMs`.
    badge(big, sub, tone, mode, holdMs, at = 'top') {
      this.unbadge(true);
      const {fill, ink} = toneOf(tone), plain = tone === 'info' || !T[tone];
      const stamp = mode === 'stamp';
      const wrap = document.createElement('div');
      wrap.id = '__agnt_stage_badge';
      const pane = this.pane();
      wrap.style.cssText = stamp
        ? `position:fixed;left:${pane.x / z}px;width:${pane.width / z}px;${at === 'bottom' ? `bottom:${44 / z}px` : at === 'middle' ? 'top:50%;transform:translateY(-50%)' : `top:${44 / z}px`};display:flex;justify-content:center;` +
          'z-index:2147483646;pointer-events:none;'
        : 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;' +
          'z-index:2147483646;pointer-events:none;background:rgba(6,37,28,0);transition:background .3s,opacity .2s;';
      const card = document.createElement('div');
      card.style.cssText = 'position:relative;display:flex;align-items:stretch;transition:opacity .2s;';
      const plate = document.createElement('div');
      // The plate and the corners outside it stay 48 px inside the app's pane.
      plate.style.cssText = `max-width:${(pane.width - 2 * 48) / z - 20}px;box-sizing:border-box;display:flex;align-items:stretch;background:${look.pine};box-shadow:0 0 0 1.5px rgba(216,243,227,.5);font-family:${UI};text-align:left;`;
      const key = document.createElement('div');
      key.style.cssText = `display:flex;align-items:center;padding:0 ${stamp ? 18 : 28}px;background:${plain ? look.deep : fill};color:${plain ? look.mark : ink};`;
      key.appendChild(icon(T[tone] ? tone : 'info', stamp ? 40 : 72));
      const words = document.createElement('div');
      words.className = 'words';
      words.style.cssText = `box-sizing:content-box;padding:${stamp ? '12px 28px 15px 22px' : '24px 48px 30px 36px'};`;
      const b = document.createElement('div');
      b.textContent = big;
      b.style.cssText = `color:#fff;font:800 ${stamp ? 50 : 84}px/1.02 ${DISPLAY};letter-spacing:-.025em;`;
      words.appendChild(b);
      if (sub) {
        const s = document.createElement('div');
        s.textContent = sub;
        s.style.cssText = `color:${look.mint};font-size:${at1080(stamp ? 42 : 46)}px;margin-top:${stamp ? 6 : 12}px;font-weight:500;max-width:${stamp ? 780 : 720}px;line-height:1.26;text-wrap:balance;`;
        words.appendChild(s);
      }
      plate.append(key, words);
      card.appendChild(plate);
      wrap.appendChild(card);
      document.documentElement.appendChild(wrap);
      hug(plate);
      const hudEl = document.getElementById('__agnt_stage_hud');
      if (hudEl && !stamp) hudEl.style.visibility = 'hidden';
      const box = card.getBoundingClientRect(), rk = this.rectScale() / z;
      closeIn(frameCorners(card, look.mark, {w: box.width * rk, h: box.height * rk, gap: 10, stroke: 5}), 26, 260);
      if (stamp) this.clearBug(card);
      landPlate(plate, 220);
      requestAnimationFrame(() => {
        if (!stamp) wrap.style.background = 'rgba(6,37,28,.78)';
      });
      if (stamp && holdMs) setTimeout(() => { if (document.getElementById('__agnt_stage_badge') === wrap) this.unbadge(); }, holdMs);
    },
    // agnt's floating button never peeks out from behind a plate.
    clearBug(plate) {
      const bug = window.__devtool_indicator?.state?.bug;
      if (!plate) { if (this._bugHid) { this._bugHid.style.visibility = ''; this._bugHid = null; } return; }
      if (!bug || !bug.getBoundingClientRect) return;
      const a = plate.getBoundingClientRect(), b = bug.getBoundingClientRect(), g = 40;
      if (a.left - g < b.right && a.right + g > b.left && a.top - g < b.bottom && a.bottom + g > b.top) { bug.style.visibility = 'hidden'; this._bugHid = bug; }
    },
    unbadge(now) {
      this.clearBug(null);
      const hudEl = document.getElementById('__agnt_stage_hud');
      if (hudEl) hudEl.style.visibility = '';
      const w = document.getElementById('__agnt_stage_badge');
      if (!w) return;
      if (now) { w.remove(); return; }
      w.style.background = 'rgba(6,37,28,0)'; w.firstChild.style.opacity = '0';
      setTimeout(() => w.remove(), 380);
    },
    // A terminal-style panel: what the agent is doing, as the tool calls it
    // makes. `lines` are [{t:'user'|'call'|'out'|'ok'|'err'|'warn'|'note'|'add'|'del'|'more', s}].
    // The lane shows one step at a time: the newest call and what came back, in
    // large type. The two steps before it stay as one line each, their call
    // under the sign of how they ended. `dim: false` keeps the whole log.
    // Lines wrap only at word or punctuation boundaries, with a hanging indent.
    hud(title, lines, pos, dim = true, size = 1) {
      let h = document.getElementById('__agnt_stage_hud');
      // A HUD still fading out from unhud() is taken back, not removed under
      // the new one.
      if (h) delete h.dataset.leaving;
      if (!h) {
        h = document.createElement('div');
        h.id = '__agnt_stage_hud';
        document.documentElement.appendChild(h);
      }
      const lane = pos === 'lane';
      const lw = (this.laneW || 640) / z;
      const side = this.laneSide === 'right' ? 'right' : 'left';
      const place = lane ? `${side}:0;top:0;bottom:0;border-width:0 ${side === 'left' ? '1px 0 0' : '0 0 1px'};width:${lw}px!important;`
        : pos === 'top-left' ? 'left:24px;top:76px;' : pos === 'bottom-left' ? 'left:24px;bottom:96px;'
        : pos === 'bottom-right' ? 'right:24px;bottom:24px;'
        : 'right:24px;top:96px;';
      h.style.cssText = `position:fixed;width:${lane ? lw : 430}px;${place}z-index:2147483645;pointer-events:none;` +
        `background:${look.deep};border:0 solid ${look.pine};box-shadow:0 0 0 1.5px rgba(255,255,255,.35);` +
        `font:${lane ? Math.max(LANE, LEG * size) : LEG}px/1.36 ${MONO};text-align:left;letter-spacing:0;color:${look.mint};overflow:hidden;` +
        'transition:opacity .3s;opacity:1;';
      // The lane ends in a line, so it never runs into the caption band.
      if (lane) h.style.boxShadow = `inset 0 -2px 0 ${look.fern}`;
      const col = {user: '#ffffff', call: '#ffffff', out: look.mint, ok: T.good.lit, err: T.bad.lit, note: look.moss, warn: T.warn.lit, add: T.good.lit, del: T.bad.lit, hot: T.bad.lit, more: look.moss};
      const pre = {user: '❯ ', call: '› ', out: '  ', ok: '✓ ', err: '✗ ', note: '  ', warn: '! ', add: '+ ', del: '- ', hot: '  ', more: '  '};
      h.innerHTML = '';
      const bar = document.createElement('div');
      bar.style.cssText = BAR;
      const tt = document.createElement('span'); tt.textContent = title; tt.style.cssText = 'overflow:hidden;text-overflow:ellipsis;';
      bar.append(barMark(), tt); h.appendChild(bar);
      const body = document.createElement('div');
      const barH = LANE * 1.72;
      body.style.cssText = lane
        ? `padding:12px 16px 14px;position:absolute;left:0;right:0;top:${barH}px;bottom:${this.termH ? this.termH / z + 8 : 76}px;overflow:hidden;`
        : 'padding:11px 15px 13px;';
      // The newest step starts at the last call/user line.
      const starts = lines.flatMap((ln, i) => (ln.t === 'call' || ln.t === 'user' ? [i] : []));
      const stepStart = starts.at(-1) ?? 0, steps = lane && dim;
      const past = [];
      // One step at a time is plain words in the interface face; a real call
      // keeps the code face.
      const face = (s) => (/[{}=_<>;]|\w\(/.test(s) ? MONO : UI);
      const hangs = [];
      if (steps) {
        for (const [n, from] of starts.slice(0, -1).entries()) {
          const end = lines.slice(from, starts[n + 1]).findLast((l) => ['ok', 'err', 'warn'].includes(l.t));
          past.push({t: end?.t || lines[from].t, s: lines[from].s});
        }
        for (const p of past.slice(-2)) {
          const row = document.createElement('div');
          row.textContent = pre[p.t] + p.s;
          row.style.cssText = `font:600 1em/1.3 ${face(p.s)};color:${p.t === 'err' || p.t === 'warn' ? col[p.t] : look.mint};white-space:pre;overflow:hidden;text-overflow:ellipsis;opacity:.82;margin-bottom:.3em;`;
          row.dataset.past = '1';
          body.appendChild(row);
        }
      }
      lines.forEach((ln, i) => {
        if (steps && i < stepStart && starts.length) return;
        const row = document.createElement('div');
        if (ln.t === 'note' && !ln.s) { row.style.height = '0.6em'; body.appendChild(row); return; }
        // A line that brought its own mark keeps one, not two.
        const said = (pre[ln.t] || '').trim() ? ln.s.replace(/^[+\-✓✗!]\s+/, '') : ln.s;
        // Runs of spaces line up columns in a full log; in large type they only open gaps.
        // A short hyphenated name ("z-index") stays on one line.
        const own = steps ? said.trim().replace(/ {2,}/g, ' ').replace(/\b\w{1,9}-\w{1,9}\b/g, (m) => m.replace('-', '-\u2060')) : said;
        const sign = steps ? (pre[ln.t] || '').trimStart() : pre[ln.t] || '';
        // The mark stays on its step's first line, however long the first word.
        row.appendChild(breakable(sign.replace(/(\S) $/, '$1\u00a0') + own));
        row.style.cssText = `color:${col[ln.t] || col.out};white-space:pre-wrap;overflow-wrap:normal;word-break:normal;` +
          `padding-left:2ch;text-indent:-2ch;${steps ? `font:600 var(--step)/1.24 ${face(own)};` : ''}` +
          (i === stepStart && (ln.t === 'call' || ln.t === 'user') && lane ? `box-shadow:inset 6px 0 0 ${look.mark};background:${look.lit};margin:4px -16px 8px;padding:6px 16px 8px calc(16px + 2ch);` : '');
        body.appendChild(row);
        if (steps) hangs.push(row);
      });
      h.appendChild(body);
      fitTitle(tt);
      // Wrapped lines start under the words, whatever the face makes of the mark.
      for (const row of hangs) {
        const first = row.firstChild, g = document.createRange();
        let em = 0;
        if (/^\S\u00a0/.test(first?.data || '')) {
          g.setStart(first, 0); g.setEnd(first, 2);
          em = g.getBoundingClientRect().width * this.rectScale() / z / parseFloat(getComputedStyle(row).fontSize);
        }
        row.style.paddingLeft = row.style.paddingLeft.replace('2ch', '1.2em');
        row.style.textIndent = `${-em}em`;
      }
      // A long step gives up the earlier ones, then its type size.
      if (steps) {
        // Words keep the lane's margin on the right as on the left.
        const wide = () => {
          const g = document.createRange(), edge = body.getBoundingClientRect().right * this.rectScale() / z - 14;
          return hangs.some((row) => { g.selectNodeContents(row); return g.getBoundingClientRect().right * this.rectScale() / z > edge; });
        };
        const full = () => body.scrollHeight > body.clientHeight + 1;
        h.style.setProperty('--step', `${STEP}px`);
        while (full() && body.firstChild?.dataset.past) body.firstChild.remove();
        for (let px = STEP; (full() || wide()) && px > LANE; px -= .5) h.style.setProperty('--step', `${px - .5}px`);
      }
      // Once the source is edited, a bad score describes the old code: its pill
      // goes quiet until the next measurement.
      if (steps && starts.length) {
        this.step = stepStart;
        if (this.pillStep !== stepStart && /^Edit\b/.test(lines[stepStart].s)) this.stalePill();
      }
      // Lane: top-aligned until full, then the oldest whole rows drop off so
      // the newest line shows. Scrolling instead would slice the top row in
      // half under the title bar; a row is either fully on screen or gone.
      if (lane) {
        while (body.scrollHeight > body.clientHeight + 1 && body.children.length > 1) body.firstChild.remove();
        while (body.firstChild && body.firstChild.style.height === '0.6em') body.firstChild.remove(); // no leading spacer
      }
    },
    // A persistent status pill, e.g. a live score. Updating it pulses it so
    // each change registers. A counted change keeps the old colour until the
    // number lands, so a frame never shows a mid-count number in the final tone.
    pill(text, tone, num) {
      const c = toneOf(tone).lit;
      let el = document.getElementById('__agnt_stage_pill');
      if (!el) {
        el = document.createElement('div');
        el.id = '__agnt_stage_pill';
        document.documentElement.appendChild(el);
      }
      // With an agent lane open the pill docks in the lane's reserved foot
      // row, clear of the app and of the log; otherwise bottom-right of the
      // frame (top-left sits on product toolbars; bottom-left is agnt's
      // indicator).
      const lw = this.laneW / z;
      const place = this.laneW ? (this.laneSide === 'right' ? `right:${16}px;bottom:16px;max-width:${lw - 32}px;` : `left:16px;bottom:16px;max-width:${lw - 32}px;`)
        : 'right:22px;bottom:20px;';
      const prev = el.dataset.tone || tone;
      this.pillStep = this.step;
      el.style.cssText = `position:fixed;${place}z-index:2147483646;pointer-events:none;box-sizing:border-box;display:flex;align-items:stretch;background:${look.pine};` +
        `color:#fff;white-space:nowrap;overflow:hidden;font:800 ${at1080(42)}px/1.1 ${DISPLAY};letter-spacing:-.01em;box-shadow:0 0 0 1.5px rgba(216,243,227,.6);` +
        'transition:color .25s;font-variant-numeric:tabular-nums;';
      const key = document.createElement('div'), words = document.createElement('div');
      words.style.cssText = `padding:${at1080(12)}px ${at1080(24)}px ${at1080(16)}px ${at1080(18)}px;`;
      const wear = (tn) => {
        const t = toneOf(tn);
        key.style.cssText = `display:flex;align-items:center;padding:0 ${at1080(14)}px;background:${T[tn] && tn !== 'info' ? t.fill : look.deep};color:${T[tn] && tn !== 'info' ? t.ink : look.mark};`;
        key.replaceChildren(icon(T[tn] ? tn : 'info', at1080(38), 5.5));
      };
      wear(prev);
      el.replaceChildren(key, words);
      // In a lane the whole line has to fit: step the type down to the floor.
      const fit = () => { for (let px = at1080(42); el.scrollWidth > el.clientWidth + 1 && px > LEG; px -= 1) el.style.fontSize = `${px}px`; };
      const land = () => {
        el.dataset.tone = tone;
        wear(tone);
        fit();
        el.animate([{boxShadow: `0 0 0 1.5px ${c}`}, {boxShadow: `0 0 0 9px ${c}`, offset: .3}, {boxShadow: '0 0 0 1.5px rgba(216,243,227,.6)'}], {duration: 460, easing: 'ease-out'});
      };
      // num = {from, to, ms}: count the number in `text` ("{n}") from `from`.
      if (num && typeof num.to === 'number' && typeof num.from === 'number' && num.from !== num.to) {
        const from = num.from, t0 = performance.now(), ms = num.ms || 600;
        const tick = (now) => {
          const u = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - u, 3);
          const shown = Math.round(from + (num.to - from) * e);
          words.textContent = text.replace('{n}', String(shown));
          // The easing rounds to the final number early: it lands then.
          if (u < 1 && shown !== num.to) requestAnimationFrame(tick);
          else { words.textContent = text.replace('{n}', String(num.to)); land(); }
        };
        requestAnimationFrame(tick);
      } else {
        words.textContent = text.replace('{n}', num && typeof num.to === 'number' ? String(num.to) : '');
        land();
      }
    },
    stalePill() {
      const el = document.getElementById('__agnt_stage_pill');
      if (!el || !['bad', 'warn'].includes(el.dataset.tone)) return;
      el.dataset.tone = 'stale';
      const [key, words] = el.children;
      key.style.background = look.deep; key.style.color = look.moss; words.style.color = look.moss;
      key.replaceChildren(icon('info', at1080(38), 5.5));
    },
    unpill() { document.getElementById('__agnt_stage_pill')?.remove(); },
    // Full-frame two-up before/after from two image data URLs. `L` is a
    // compareLayout() result: two tiles fill the frame, each showing the
    // subject as large as it fits, on the same mint as the cards. AFTER gets
    // the tick and agnt's corners.
    // `columns` heads equal columns of the subject in both tiles; compareLight
    // dims all of them but one.
    compare(before, after, lb, la, L, columns = []) {
      this.uncompare();
      const wrap = document.createElement('div');
      wrap.id = '__agnt_stage_compare';
      const {tile, img} = L;
      wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483646;pointer-events:none;background:' + look.mint + ';' +
        `display:flex;gap:${tile.gap / z}px;padding:0 ${tile.gap / z}px;align-items:center;justify-content:center;`;
      let result = null;
      [[before, lb], [after, la]].forEach(([src, lab], i) => {
        const col = document.createElement('div');
        col.style.cssText = `display:flex;flex-direction:column;gap:${18 / z}px;`;
        const tag = tagEl(lab, {...(i ? {tone: 'good'} : {fill: look.pine, ink: '#fff'}), px: at1080(42), max: tile.width / z, inline: true, rim: 'transparent'});
        const head = document.createElement('div');
        head.style.cssText = `height:${(tile.labelH - 14) / z}px;display:flex;align-items:flex-end;margin-left:${i ? -10 / z : 0}px;`;
        head.appendChild(tag);
        const hold = document.createElement('div');
        hold.style.cssText = `position:relative;width:${tile.width / z}px;height:${tile.height / z}px;`;
        const frame = document.createElement('div');
        frame.style.cssText = `position:absolute;inset:0;overflow:hidden;box-shadow:0 0 0 1.5px ${look.pine};background:${look.deep};`;
        hold.appendChild(frame);
        if (i) result = hold;
        const im = picture(src);
        im.style.cssText = `position:absolute;left:${img.left / z}px;top:${img.top / z}px;width:${img.width / z}px;height:${img.height / z}px;max-width:none;`;
        frame.appendChild(im);
        col.appendChild(head);
        if (columns.length) {
          const heads = document.createElement('div');
          heads.style.cssText = `display:flex;width:${tile.width / z}px;`;
          columns.forEach((c, n) => {
            const cell = document.createElement('div');
            cell.dataset.column = n;
            cell.textContent = c;
            cell.style.cssText = `flex:1;text-align:center;color:${look.pine};font:700 ${LANE}px ${UI};transition:opacity .3s;`;
            heads.appendChild(cell);
            const shade = document.createElement('div');
            shade.dataset.shade = n;
            shade.style.cssText = `position:absolute;z-index:1;top:0;bottom:0;left:${100 * n / columns.length}%;width:${100 / columns.length}%;background:${look.mint};opacity:0;transition:opacity .3s;`;
            frame.appendChild(shade);
          });
          col.appendChild(heads);
        }
        col.appendChild(hold); wrap.appendChild(col);
      });
      document.documentElement.appendChild(wrap);
      // BEFORE is there at once; AFTER opens beside it, and the corners close on it.
      openPlate(wrap.lastElementChild, 420, 300);
      const cs = frameCorners(result, look.mark, {w: tile.width / z, h: tile.height / z, gap: 10 / z, stroke: 6, keyline: ''});
      cs.forEach((e) => e.animate([{opacity: 0, transform: `translate(${e.dataset.dx * 26}px,${e.dataset.dy * 26}px)`}, {opacity: 1, transform: 'none'}], {duration: 260, delay: 700, easing: 'cubic-bezier(.2,.9,.25,1)', fill: 'backwards'}));
    },
    compareLight(n) {
      const wrap = document.getElementById('__agnt_stage_compare');
      wrap.querySelectorAll('[data-shade]').forEach((e) => { e.style.opacity = n === null || Number(e.dataset.shade) === n ? 0 : .72; });
      wrap.querySelectorAll('[data-column]').forEach((e) => { e.style.opacity = n === null || Number(e.dataset.column) === n ? 1 : .35; });
    },
    uncompare() { document.getElementById('__agnt_stage_compare')?.remove(); },
    // Full-frame wipe in reading order: BEFORE on the left of the divider,
    // AFTER (the live page) on the right. The `before` image covers the page;
    // progress p moves the divider from the right edge (p=0, all BEFORE) to
    // the left (p=1, all AFTER). Labels sit at the foot of the picture and ride
    // beside the divider while their side has room; reaching p=1 removes the whole
    // overlay, labels included.
    wipe(before, lb, la, ms, from = 0, to = 1, at = 'bottom', lead = 0) {
      // The wipe covers the app pane only: an open lane (assistant log,
      // terminal) stays live beside it. Progress p runs across the pane.
      let wrap = document.getElementById('__agnt_stage_compare');
      const H = innerHeight / z, pn = this.pane(), PX = pn.x / z, W = pn.width / z;
      if (before || !wrap || !wrap.dataset.wipe) {
        this.uncompare();
        wrap = document.createElement('div');
        wrap.id = '__agnt_stage_compare';
        wrap.dataset.wipe = '1';
        wrap.style.cssText = `position:fixed;top:0;bottom:0;left:${PX}px;width:${W}px;overflow:hidden;z-index:2147483646;pointer-events:none;`;
        const img = picture(before);
        img.className = 'w-img';
        img.style.cssText = `position:absolute;left:${-PX}px;top:0;width:${innerWidth / z}px;height:${H}px;object-fit:cover;clip-path:inset(0 0 0 0);`;
        const bar = document.createElement('div');
        bar.className = 'w-bar';
        bar.style.cssText = `position:absolute;top:0;bottom:0;left:${W - 3}px;width:6px;background:${look.mark};box-shadow:0 0 0 1.5px #fff;`;
        const knob = document.createElement('div');
        knob.style.cssText = 'position:absolute;left:50%;top:50%;width:52px;height:52px;margin:-26px 0 0 -26px;display:grid;place-items:center;' +
          `background:${look.mark};box-shadow:0 0 0 1.5px #fff;color:#fff;`;
        knob.appendChild(icon('info', 34, 4));
        bar.appendChild(knob);
        const tag = (t, o) => {
          const e = tagEl(t, o);
          e.classList.add('w-tag');
          e.style.position = 'absolute'; e.style.left = '0';
          e.style[at === 'top' ? 'top' : 'bottom'] = `${44 / z}px`;
          return e;
        };
        const tb = tag(lb, {fill: look.pine, ink: '#fff'}), ta = tag(la, {tone: 'good'});
        tb.dataset.side = 'before'; ta.dataset.side = 'after';
        wrap.append(img, bar, tb, ta);
        document.documentElement.appendChild(wrap);
        hug(tb); hug(ta);
      }
      const img = wrap.querySelector('.w-img'), bar = wrap.querySelector('.w-bar');
      const tags = [...wrap.querySelectorAll('.w-tag')];
      // A fresh wipe holds on Before for `lead` first.
      const t0 = performance.now() + lead;
      const step = (now) => {
        const u = Math.max(0, Math.min(1, (now - t0) / ms)), e = u < .5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
        const p = from + (to - from) * e;
        const x = W * (1 - p);
        img.style.clipPath = `inset(0 ${W - x}px 0 ${PX}px)`;
        bar.style.left = `${x - 3}px`;
        // The divider may start on the frame's edge; its handle stays whole.
        const half = 26 + EDGE / z;
        bar.firstChild.style.translate = `${Math.max(half, Math.min(W - half, x)) - x}px 0`;
        // Each label rides beside the divider on its own side, and shows only
        // while that side has room for all of it: the divider never crosses one.
        const M = EDGE / z, G = 34 / z;
        const tb = tags.find((t) => t.dataset.side === 'before'), ta = tags.find((t) => t.dataset.side === 'after');
        const bL = x - G - tb.offsetWidth, aL = x + G;
        tb.style.left = `${bL}px`; ta.style.left = `${aL}px`;
        tb.style.opacity = bL >= M ? '1' : '0';
        ta.style.opacity = aL + ta.offsetWidth <= W - M ? '1' : '0';
        if (u < 1) requestAnimationFrame(step);
        else if (to >= 1) setTimeout(() => { if (wrap.isConnected) wrap.remove(); }, 260);
      };
      requestAnimationFrame(step);
    },
    // The lane's own panel. It slides in as the app makes room, so a lane that
    // opens before its first line is never a blank strip; the log and the
    // terminal cover it. w = 0 slides it out.
    slab(w, ms, side = this.laneSide) {
      let el = document.getElementById('__agnt_stage_lane');
      const off = side === 'right' ? 'translateX(100%)' : 'translateX(-100%)';
      const slide = (from, to) => el.animate([{transform: from}, {transform: to}], {duration: ms || 0, easing: 'cubic-bezier(.65,0,.35,1)', fill: 'forwards'});
      if (!w) {
        if (el) { el.id = ''; slide('none', off).onfinish = () => el.remove(); }
        return;
      }
      const fresh = !el;
      if (fresh) {
        el = document.createElement('div');
        el.id = '__agnt_stage_lane';
        document.documentElement.appendChild(el);
      }
      el.style.cssText = `position:fixed;top:0;bottom:0;${side === 'right' ? 'right' : 'left'}:0;width:${w / z}px;z-index:2147483600;pointer-events:none;` +
        `background:${look.deep};box-shadow:inset 0 -2px 0 ${look.fern};display:flex;align-items:center;justify-content:center;`;
      const m = icon('info', at1080(150), 3); m.style.color = look.pine;
      el.replaceChildren(m);
      if (fresh) slide(off, 'none');
    },
    // Move agnt's button clear of a left lane `w` px wide, whatever the lane does
    // to the app; w = 0 puts it back where it was.
    clearButton(w, side, ms = 0) {
      const api = window.__devtool_indicator, ind = api && api.state;
      if (!ind || !ind.bug || !ind.position) return;
      const move = (x, minX) => {
        ind.bug.style.transition = `left ${ms || 0}ms cubic-bezier(.65,0,.35,1)`;
        // setHome also moves the spot the button's own placement returns to;
        // without it the button drifts back under the lane on the next pass.
        // minX keeps placement from sliding it left onto the lane.
        if (typeof api.setHome === 'function') { api.setHome(x, ind.position.y, minX); return; }
        ind.position = {x, y: ind.position.y};
        ind.bug.style.left = x + 'px';
      };
      if (!w) {
        if (this._bugX !== undefined) { move(this._bugX); delete this._bugX; }
        return;
      }
      if (side !== 'left') return;
      const lw = w / z;
      if (this._bugX === undefined) this._bugX = ind.position.x;
      if (this._bugX < lw + 8) move(lw + 16, lw + 8);
    },
    // Split screen: give the agent lane `w` viewport px on one side.
    //   fit 'reflow' — the app's iframe narrows to the remaining width.
    //   fit 'scale'  — the iframe keeps its full layout width and is scaled
    //                  to fit the pane (for apps that would clip when narrowed).
    // agnt's indicator is moved clear of a left lane rather than hidden, so
    // its receipts stay on screen, and its failure bar is centred on the app.
    // Returns what was applied.
    lane(w, ms, side = 'left', fit = 'reflow') {
      // The app's iframe: the segment's contentFrame name (default agnt's
      // content frame, or the page's first iframe). 'top': no iframe.
      const name = this.frameName || '__devtool_content_frame';
      const f = name === 'top' ? null
        : document.querySelector(`iframe[name="${name}"]`) || (name === '__devtool_content_frame' ? document.querySelector('iframe') : null);
      if (!f) return null;
      if (!f.dataset.agntLane) {
        f.dataset.agntLane = '1';
        f.dataset.agntOrig = f.getAttribute('style') || '';
      }
      const ease = 'cubic-bezier(.65,0,.35,1)';
      f.style.transition = ms ? `left ${ms}ms ${ease}, width ${ms}ms ${ease}, transform ${ms}ms ${ease}` : 'none';
      // agnt's failure bar centres on the whole window, or in the space left of
      // its error cards; a lane leaves neither wide enough. Give it a row of its
      // own, centred on the app, with the cards lifted above it.
      const centreBar = (shift, room) => {
        const root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
        let css = root.querySelector('#__agnt_stage_barcss');
        if (!css) { css = document.createElement('style'); css.id = '__agnt_stage_barcss'; root.appendChild(css); }
        const bar = '#__devtool-chaos-hud', low = `${bar}[data-slot="bottom-center"]`, cards = '#__devtool-agentloop';
        css.textContent = !shift ? '' :
          `${bar}[data-slot*="center"]{left:calc(50% + ${shift}px)!important;translate:-50% 0!important;max-width:calc(100% - ${room + 16}px)!important}` +
          // Its thin line marks the app, not the lane beside it.
          `#__devtool-chaos-line{${shift > 0 ? 'left' : 'right'}:${room}px!important}` +
          `${low} ~ ${cards},${cards}:has(~ ${low}){margin-bottom:52px}`;
      };
      if (!w) {
        centreBar(0);
        this.clearButton(0, side, ms);
        this.laneW = 0;
        this.slab(0, ms);
        f.style.left = '0px'; f.style.width = '100%'; f.style.transform = 'none';
        setTimeout(() => { f.setAttribute('style', f.dataset.agntOrig); delete f.dataset.agntLane; }, (ms || 0) + 40);
        return {fit: null};
      }
      document.documentElement.style.background = look.deep;
      this.laneSide = side;
      this.slab(w, ms, side);
      f.style.position = 'fixed'; f.style.top = '0px'; f.style.transformOrigin = '0 0';
      if (!f.style.left) { f.style.left = '0px'; f.style.width = '100%'; f.style.height = '100%'; f.getBoundingClientRect(); }
      const lw = w / z;
      centreBar(side === 'left' ? lw / 2 : -lw / 2, lw);
      if (fit === 'scale') {
        const k = (innerWidth - w) / innerWidth;
        f.style.width = '100%'; f.style.height = `${100 / k}%`;
        f.style.left = '0px';
        f.style.transform = `translateX(${side === 'left' ? lw : 0}px) scale(${k})`;
      } else {
        f.style.height = '100%'; f.style.transform = 'none';
        f.style.left = side === 'left' ? `${lw}px` : '0px';
        f.style.width = `calc(100% - ${lw}px)`;
      }
      this.clearButton(w, side, ms);
      this.laneW = w;
      return {fit};
    },
    // A terminal docked at the foot of the lane (e.g. `agnt monitor` output),
    // in the lane's type scale. The lane log above it stops at its top edge.
    term(title, h) {
      document.getElementById('__agnt_stage_term')?.remove();
      this.termH = h;
      const lw = (this.laneW || 640) / z;
      const side = this.laneSide === 'right' ? 'right' : 'left';
      const t = document.createElement('div');
      t.id = '__agnt_stage_term';
      t.style.cssText = `position:fixed;${side}:0;bottom:0;width:${lw}px;height:${h / z}px;z-index:2147483646;pointer-events:none;` +
        `background:${look.deep};overflow:hidden;font:${LANE}px/1.38 ${MONO};color:${look.mint};box-shadow:inset 0 -2px 0 ${look.fern};`;
      const bar = document.createElement('div');
      bar.style.cssText = BAR;
      const tt = document.createElement('span'); tt.textContent = title; tt.style.cssText = 'overflow:hidden;text-overflow:ellipsis;';
      bar.append(barMark(), tt); t.appendChild(bar);
      const body = document.createElement('div');
      body.id = '__agnt_stage_term_body';
      body.style.cssText = 'position:absolute;left:0;right:0;bottom:0;top:' + LANE * 1.72 + 'px;' +
        'padding:10px 16px;display:flex;flex-direction:column;justify-content:flex-end;gap:6px;overflow:hidden;';
      t.appendChild(body);
      document.documentElement.appendChild(t);
      fitTitle(tt);
      const hb = document.getElementById('__agnt_stage_hud')?.lastElementChild;
      if (hb) hb.style.bottom = (h / z + 8) + 'px';
    },
    termLine(text, tone, id, keep) {
      const body = document.getElementById('__agnt_stage_term_body');
      if (!body) return;
      const row = document.createElement('div');
      if (id) row.id = id;
      const col = {prompt: '#ffffff', bad: T.bad.lit, good: T.good.lit, mut: look.moss}[tone] || look.mint;
      row.style.cssText = `color:${col};white-space:pre-wrap;overflow-wrap:normal;padding-left:2ch;text-indent:-2ch;` +
        (tone === 'bad' || tone === 'good' ? `background:${look.pine};padding:4px 8px 4px calc(8px + 2ch);margin:0 -8px;` : '');
      row.appendChild(breakable(text));
      row.animate([{opacity: 0, transform: 'translateY(6px)'}, {opacity: 1, transform: 'none'}], {duration: 260});
      body.appendChild(row);
      // Keep the first (prompt) line and the newest `keep - 1`.
      while (body.children.length > (keep || 4)) body.removeChild(body.children[1]);
      this.termFit();
    },
    // The rows a terminal was given all have to be readable: step the type
    // down to the floor before any row runs under the title bar.
    termFit() {
      const body = document.getElementById('__agnt_stage_term_body');
      const full = () => [...body.children].reduce((n, e) => n + e.offsetHeight + 6, 14) > body.clientHeight;
      for (let px = parseFloat(body.style.fontSize) || LANE; full() && px > LEG; px -= .5) body.style.fontSize = `${Math.max(LEG, px - .5)}px`;
    },
    termMark(id, text, tone) {
      const row = document.getElementById(id);
      if (!row) return;
      const tn = tone === 'good' ? 'good' : 'bad';
      row.style.outline = `3px solid ${T[tn].fill}`; row.style.outlineOffset = '2px';
      const tag = tagEl(text, {tone: tn, px: LANE, rim: 'transparent'});
      tag.style.marginTop = '8px'; tag.style.textIndent = '0';
      row.appendChild(tag);
      this.termFit();
    },
    unterm() { document.getElementById('__agnt_stage_term')?.remove(); this.termH = 0; },
    unhud() {
      const h = document.getElementById('__agnt_stage_hud');
      if (!h) return;
      h.dataset.leaving = '1';
      h.style.opacity = '0';
      setTimeout(() => { if (h.dataset.leaving) h.remove(); }, 320);
    },
    // Where the camera is on screen now: `cam` once it has stopped, on the way
    // there while it moves.
    liveCam() {
      const t = getComputedStyle(document.body).transform;
      if (!t || t === 'none') return {s: 1, tx: 0, ty: 0};
      const m = new DOMMatrixReadOnly(t);
      return {s: m.a, tx: m.e * z, ty: m.f * z};
    },
    camera(s, tx, ty, ms, easing) {
      const still = !this.cam || (this.cam.s === 1 && this.cam.tx === 0 && this.cam.ty === 0);
      this.cam = {s, tx, ty};   // where labels find the camera (it is applied to <body>)
      const b = document.body;
      // Scale about the viewport's corner, where the camera maths puts its
      // origin, not the page's: on a scrolled raw page those are far apart.
      // Kept on the way back out, so the move retraces itself.
      if (still) {
        const h = document.documentElement.getBoundingClientRect();
        b.style.transformOrigin = `${-h.left / z - b.offsetLeft}px ${-h.top / z - b.offsetTop}px`;
      }
      b.style.transition = ms ? `transform ${ms}ms ${easing || 'cubic-bezier(.65,0,.35,1)'}` : 'none';
      // body's local px are viewport px / z (html carries the zoom).
      b.style.transform = s === 1 && tx === 0 && ty === 0 ? '' : `translate(${tx / z}px, ${ty / z}px) scale(${s})`;
    },
  };
}
