// The pages the engine renders itself: title and closing cards, the band's
// wordmark, cold-open type. Pure HTML builders; render-ffmpeg.mjs records them.
import {LOOK, markSVG} from './look.mjs';

// The wordmark on a card. spec.cardBrand ({name, sub}) sets it for demos of
// other products; without one it stays agnt's.
export const DEFAULT_CARD_BRAND = {name: 'agnt'};
const escapeHTML = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Four corners around a box, drawn `gap` px outside it. Each corner is its own
// element so it can close in from outside.
const corners = (w, h, {gap = 16, len = 52, stroke = 9} = {}) => {
  const L = len, s = stroke / 2;
  const at = [[-gap, -gap, `M${s} ${L}V${s}H${L}`, 'tl'], [w + gap - L, -gap, `M0 ${s}H${L - s}V${L}`, 'tr'],
    [w + gap - L, h + gap - L, `M${L - s} 0V${L - s}H0`, 'br'], [-gap, h + gap - L, `M${s} 0V${L - s}H${L}`, 'bl']];
  return at.map(([x, y, d, k]) => `<svg class="corner ${k}" style="left:${x}px;top:${y}px" width="${L}" height="${L}" fill="none" stroke="${LOOK.mark}" stroke-width="${stroke}"><path d="${d}"/></svg>`).join('');
};

// A card shorter than this has time for its headline and its command only.
export const SUB_MIN_SEC = 4;

// A card. The film's last picture (`fromImg`, a data URL) fills the frame, then
// recedes into agnt's selection frame; the wordmark and headline open behind
// its trailing edge, so neither is ever half covered by it, and the result
// docks under the frame. Nothing sits in the bottom caption band.
// `still` (seg.animate:false) and dissolve:false start with the picture already
// in its frame. All motion is CSS, keyed off `.go`.
// A frame taller than wide is laid out on a narrower page, so its type comes
// out larger, with the picture above the words instead of beside them.
export const cardMotionHTML = (seg, view, brand = DEFAULT_CARD_BRAND, {fromImg = null, still = seg.animate === false} = {}) => {
  const tall = view.height > view.width;
  const W = tall ? 1080 : 1440;
  const H = Math.round(view.height * W / view.width);
  const bandPx = Math.round((view.band || 0) * W / view.width);
  const S = H - bandPx;                       // the picture area above the band
  const cta = seg.cta || null;
  const slab = cta?.cmd || cta?.url ? 104 : 0, foot = slab ? slab + 40 : 0;  // the command bar, and the room it takes
  const picW = tall ? (seg.chip ? 480 : 580) : 700, picH = Math.round(picW * S / W);
  const picX = tall ? 88 : W - picW - 92, picY = tall ? 64 : Math.round((S - foot - picH) / 2) - (seg.chip ? 40 : 0);
  const k = picW / W;
  // Where the words may stand: under the picture, or left of it.
  const wordsTop = tall && fromImg ? picY + picH + (seg.chip ? 160 : 24) : 0;
  const wordsW = tall || !fromImg ? W - 144 : picX - 72 - 56;
  // An address alone in the bar is what the card is for: it is set as large as a command, or as the bar allows
  // (about half an em a letter in this face).
  const urlPx = cta?.url && !cta.cmd ? Math.min(58, Math.floor((W - 164 - 80) / (.53 * cta.url.length))) : 24;
  const n = seg.title.length;
  const size = fromImg ? (n <= 20 ? 96 : n <= 34 ? 78 : 62) : (n <= 34 ? 116 : 92);
  const moves = !still && seg.dissolve !== false && fromImg;
  // Beside a picture a card has four things to read: whose it is, the line,
  // the command and the result.
  const kicker = fromImg ? '' : (seg.kicker || '').replace(new RegExp(`^${brand.name}\\s*(·\\s*|$)`, 'i'), '') || brand.sub || '';
  const tick = '<svg width="34" height="34" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="square"><path d="M6 17l7 7L26 9"/></svg>';
  // 'what was fixed · the measured result': the cause left, the result right.
  const [cause, ...result] = (seg.chip || '').split(' · ');
  const chipHTML = seg.chip ? `<div class="chip">${tick}${result.length === 1 ? `<span>${escapeHTML(cause)}</span><b>${escapeHTML(result[0])}</b>` : escapeHTML(seg.chip)}</div>` : '';
  const chipPx = Math.min(50, Math.floor(1160 / Math.max(1, (seg.chip || '').length)));
  const sub = seg.sub && (seg.dur || 3) >= SUB_MIN_SEC;
  return `<!DOCTYPE html><html style="zoom:${(view.width / W).toFixed(4)}"><head><meta charset="utf-8"><style>
  * { box-sizing:border-box; }
  body { margin:0; width:${W}px; height:${H}px; overflow:hidden; background:${LOOK.deep}; color:${LOOK.pine}; font-family:${LOOK.ui}; }
  .stage { position:absolute; left:0; right:0; top:0; bottom:${bandPx}px; overflow:hidden; background:${LOOK.mint}; }
  .copy { position:absolute; left:72px; top:${wordsTop}px; bottom:${foot}px; width:${wordsW}px;
          display:flex; flex-direction:column; justify-content:center; }
  .brand { display:flex; align-items:center; gap:16px; font:800 70px/1 ${LOOK.display}; letter-spacing:-.03em; }
  .brand small { font:600 25px/1.15 ${LOOK.ui}; letter-spacing:0; color:${LOOK.fern}; margin:10px 0 0 6px; }
  h1 { margin:34px 0 0; font:800 ${size}px/.98 ${LOOK.display}; font-stretch:88%; letter-spacing:-.03em; text-wrap:balance; }
  .sub { margin:24px 0 0; font-size:${seg.large ? 32 : 27}px; line-height:1.32; font-weight:500; color:${LOOK.fern}; }
  .slab { position:absolute; left:72px; right:92px; bottom:40px; height:${slab}px; padding:0 40px; background:${LOOK.pine};
          display:flex; align-items:center; justify-content:space-between; gap:32px; white-space:nowrap; }
  .cmd { font:700 ${cta?.url && !fromImg ? 48 : 58}px/1 ${LOOK.mono}; letter-spacing:-.035em; color:#fff; }
  .cmd b { color:${LOOK.mark}; margin-right:.45em; }
  .url { font-size:${urlPx}px; font-weight:600; color:${LOOK.mint}; }
  .pic { position:absolute; left:0; top:0; width:${W}px; height:${S}px; overflow:hidden; z-index:2; transform-origin:0 0; box-shadow:0 0 0 ${(3 / k).toFixed(1)}px ${LOOK.pine};
         transform:translate(${picX}px,${picY}px) scale(${k.toFixed(5)}); }
  .pic img { position:absolute; left:0; top:0; width:${W}px; height:${H}px; }
  .frame { position:absolute; left:${picX}px; top:${picY}px; width:${picW}px; height:${picH}px; z-index:3; }
  .corner { position:absolute; display:block; }
  .chip { position:absolute; left:0; top:${picH + 36}px; width:${picW}px; height:92px; display:flex; align-items:center; gap:18px; padding:0 26px 3px 22px; background:${LOOK.tones.good.fill}; color:#fff;
          font-size:${chipPx}px; line-height:1; font-weight:700; word-spacing:.12em; white-space:nowrap; }
  .chip b { margin-left:auto; font:800 1.16em/1 ${LOOK.display}; letter-spacing:-.02em; word-spacing:0; }
  .chip svg { flex:none; }
  .copy .chip { position:static; width:auto; align-self:flex-start; margin-top:34px; }
  ${moves ? `
  .pic { transform:none; }
  .corner, .frame .chip { visibility:hidden; }
  .go .pic { animation:recede .44s cubic-bezier(.7,0,.15,1) both; }
  .go .corner { animation:snap .26s cubic-bezier(.2,.9,.25,1) .4s forwards; }
  .go .frame .chip { transform-origin:0 50%; animation:land .18s cubic-bezier(.2,.9,.25,1) .52s forwards; }
  /* Plates land with their words on them; no frame shows one empty. */
  .copy > *, .slab { visibility:hidden; }
  .go .slab { transform-origin:0 50%; animation:land .18s cubic-bezier(.2,.9,.25,1) .4s forwards; }
  .go .copy > * { animation:show .01s linear .3s forwards; }
  .go .copy > * + * { animation-delay:.38s; }
  @keyframes land { from { visibility:visible; transform:scale(.95); } to { visibility:visible; transform:none; } }
  .tl { --x:-70px; --y:-44px } .tr { --x:70px; --y:-44px } .br { --x:70px; --y:44px } .bl { --x:-70px; --y:44px }
  @keyframes recede { from { transform:none; } to { transform:translate(${picX}px,${picY}px) scale(${k.toFixed(5)}); } }
  @keyframes snap { from { visibility:visible; transform:translate(var(--x),var(--y)); } to { visibility:visible; transform:none; } }
  @keyframes show { to { visibility:visible; } }` : ''}
  ${still ? '' : `.go .pic img { transform-origin:50% 45%; animation:lean ${seg.dur || 3}s linear ${moves ? '.44s' : '0s'} both; }
  @keyframes lean { to { transform:scale(${seg.drift ? 1.09 : 1.05}); } }`}
</style></head><body>
  <div class="stage">
    <div class="copy">
      <div class="brand">${markSVG(64, LOOK.mark)}<span class="name">${escapeHTML(brand.name)}</span>${kicker ? `<small>${escapeHTML(kicker)}</small>` : ''}</div>
      <h1>${escapeHTML(seg.title)}</h1>
      ${sub ? `<p class="sub">${escapeHTML(seg.sub)}</p>` : ''}
      ${fromImg ? '' : chipHTML}
    </div>
    ${slab ? `<div class="slab">${cta.cmd ? `<div class="cmd"><b>$</b>${escapeHTML(cta.cmd)}</div>` : ''}${cta.url && !(cta.cmd && fromImg) ? `<div class="url">${escapeHTML(cta.url)}</div>` : ''}</div>` : ''}
    ${fromImg ? `<div class="pic"><img src="${fromImg}" alt=""></div>
    <div class="frame">${corners(picW, picH)}${chipHTML}</div>` : ''}
  </div>
<script>
  // A long result is set smaller until it fits the plate, once the fonts are in.
  const fit = () => { for (const c of document.querySelectorAll('.frame .chip')) {
    const words = document.createRange(); words.selectNodeContents(c);
    const over = () => { const r = c.getBoundingClientRect(); return words.getBoundingClientRect().right > r.right - 25 * r.width / c.offsetWidth; };
    for (let px = parseFloat(getComputedStyle(c).fontSize); px > 24 && over(); px--) c.style.fontSize = px - 1 + 'px'; } };
  fit(); document.fonts?.ready.then(fit);
  window.__go = () => { fit(); document.body.classList.add('go'); };</script></body></html>`;
};

// The product wordmark for the band's left slot.
export const wordmarkHTML = (name) => `<div id="el" style="display:inline-flex;align-items:center;gap:13px;padding:4px;
  font:800 46px/1 ${LOOK.display};letter-spacing:-.03em;color:${LOOK.mint}">${markSVG(42, LOOK.mark)}<span style="margin-top:-5px">${escapeHTML(name)}</span></div>`;

// One line of cold-open type: a mint plate that lands with its line on it. `p` runs 0..1; assemble renders one transparent
// picture per frame of the move and holds the last.
export const coldOpenHTML = (text, p = 1) => {
  const land = 1 - Math.pow(1 - Math.min(1, p), 3);
  // Two sentences too long for one line break between them, and the plate hugs them.
  const lines = text.length > 34 ? escapeHTML(text).replace(/([.?!]) (?=\S)/, '$1<br>') : escapeHTML(text);
  return `<div id="el" style="display:inline-block;max-width:1800px;box-sizing:border-box">
    <div style="display:flex;align-items:stretch;border:4px solid ${LOOK.pine};transform-origin:0 100%;transform:scale(${(0.93 + 0.07 * land).toFixed(4)})">
      <div style="flex:none;display:flex;align-items:center;padding:0 30px;background:${LOOK.mark}">${markSVG(74, '#fff')}</div>
      <div style="padding:22px 46px 32px 38px;background:${LOOK.mint};color:${LOOK.pine};font:800 96px/1 ${LOOK.display};letter-spacing:-.035em;
        text-align:left;text-wrap:balance"><span>${lines}</span></div></div></div>`;
};
