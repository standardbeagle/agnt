// Draws the six one-ink listing pictures, and the larger cuts the posters use
// (synthetic, made for this film).
// Run: node make.mjs   (writes the .svg files beside this one)
import fs from 'node:fs';
const INK = '#1d1f5a', W = 300, H = 104, here = new URL('.', import.meta.url);
const save = (name, body, w = W, h = H) => fs.writeFileSync(new URL(name + '.svg', here),
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="${INK}">${body}</svg>\n`);
const f = (n) => +n.toFixed(1);

// Low Tide Choir: nine open mouths rising out of tide lines.
{
  let s = '';
  for (let i = 0; i < 9; i++) {
    const x = 18 + i * 33, y = 40 + Math.sin(i * 0.9) * 14, r = 14.5;
    s += `<path fill-rule="evenodd" d="M${x - r} ${f(y)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0zM${x - 6} ${f(y + 3)}a6 ${7 + (i % 3) * 1.5} 0 1 0 12 0a6 ${7 + (i % 3) * 1.5} 0 1 0 -12 0z"/>`;
  }
  for (let k = 0; k < 4; k++) {
    let d = `M0 ${72 + k * 9}`;
    for (let x = 0; x < W; x += 30) d += `q7.5 ${-6} 15 0t15 0`;
    s += `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${2 + k * 1.4}"/>`;
  }
  save('low-tide-choir', s);
}
// Moth Parade: three moths, wings banded, the middle one larger.
{
  const moth = (cx, cy, k) => {
    let g = '';
    for (const m of [1, -1]) {
      g += `<g transform="translate(${cx} ${cy}) scale(${m * k} ${k})">` +
        `<path fill-rule="evenodd" d="M3 -4C14 -34 44 -46 66 -40C66 -18 48 6 4 8zM30 -20a8 8 0 1 0 16 0a8 8 0 1 0 -16 0z"/>` +
        `<path d="M4 11C26 10 44 14 46 30C38 44 14 40 4 18z"/><circle cx="38" cy="-20" r="3.6"/>` +
        `<path d="M1 -12C4 -26 10 -34 18 -40" fill="none" stroke="${INK}" stroke-width="2"/></g>`;
    }
    return g + `<ellipse cx="${cx}" cy="${cy + 4 * k}" rx="${4 * k}" ry="${19 * k}"/>`;
  };
  save('moth-parade', moth(150, 54, 1.1) + moth(40, 60, 0.62) + moth(260, 60, 0.62));
  save('moth', moth(70, 47, 1), 140, 98);
}
// Ada Marl: layers of ground, with a small spade standing in the top one.
{
  let s = '';
  for (let k = 0; k < 5; k++) {
    const y = 38 + k * 13;
    let d = `M0 ${y}`;
    for (let x = 0; x <= W; x += 12) d += `L${x} ${f(y + Math.sin(x / (26 + k * 7) + k * 1.7) * (7 - k))}`;
    for (let x = W; x >= 0; x -= 12) d += `L${x} ${f(y + 4 + k * 1.2 + Math.sin(x / (26 + k * 7) + k * 1.7 + 0.25) * (7 - k))}`;
    s += `<path d="${d}z"/>`;
  }
  s += `<g transform="rotate(9 214 30)"><rect x="211" y="2" width="5" height="26"/><rect x="204" y="0" width="19" height="5" rx="2"/><path d="M203 24h21v14q-10 15 -10.5 15q-.5 0 -10.5 -15z"/></g>`;
  s += '<circle cx="62" cy="17" r="13"/>';
  save('ada-marl', s);
}
// The Fuse Box: a row of fuses, one blown.
{
  let s = '';
  for (let i = 0; i < 7; i++) {
    const x = 6 + i * 42, up = i === 4 ? -6 : 0;
    s += `<g transform="translate(${x} ${12 + up})${i === 4 ? ' rotate(8 18 40)' : ''}"><rect x="4" y="0" width="28" height="16" rx="2"/><rect x="4" y="64" width="28" height="16" rx="2"/>` +
      `<path d="M8 16v48M28 16v48" stroke="${INK}" stroke-width="3"/>` +
      (i === 4 ? `<path d="M18 16l-4 14 7 -2M18 64l4 -13 -8 3" fill="none" stroke="${INK}" stroke-width="3.4"/>`
        : `<path d="M18 16q-7 8 0 16t0 16t0 16" fill="none" stroke="${INK}" stroke-width="3.4"/>`) + '</g>';
  }
  save('the-fuse-box', s);
}
// Slow Ferry: a flat ferry, its reflection broken by the water.
{
  let s = '<path d="M62 44h176l-16 20h-144z"/><rect x="92" y="28" width="104" height="13"/><rect x="150" y="6" width="16" height="20"/><rect x="104" y="17" width="30" height="8"/>';
  for (let k = 0; k < 5; k++) {
    const y = 70 + k * 7.5, inset = k * 12;
    s += `<rect x="${[70, 92, 78, 110, 100][k]}" y="${y}" width="${[150, 100, 128, 84, 62][k]}" height="${4 - k * 0.3}" rx="2"/>`;
    s += `<rect x="${8 + inset}" y="${y + 1}" width="${44 - k * 4}" height="2.4" rx="1.2"/><rect x="${248 - inset / 2}" y="${y + 1}" width="${44 - k * 4}" height="2.4" rx="1.2"/>`;
  }
  save('slow-ferry', s);
}
// Understudies: a row of trumpet bells, one player waiting at the side.
{
  let s = '';
  for (let i = 0; i < 5; i++) {
    const x = 6 + i * 48, y = 14 + (i % 2) * 14;
    s += `<g transform="translate(${x} ${y})"><path d="M0 28h26q10 0 18 -20v52q-8 -20 -18 -20h-26z"/><rect x="6" y="14" width="4" height="12"/><rect x="13" y="14" width="4" height="12"/><rect x="20" y="14" width="4" height="12"/><path d="M4 42v10h20v-10" fill="none" stroke="${INK}" stroke-width="4"/></g>`;
  }
  s += '<circle cx="272" cy="30" r="13"/><path d="M250 104q0 -52 22 -54q22 2 22 54z"/>';
  save('understudies', s);
}

// The posters' cuts.
save('spade', '<g transform="rotate(7 55 118)"><rect x="30" y="0" width="50" height="13" rx="5"/><rect x="48" y="6" width="14" height="120"/>' +
  '<path d="M25 116h60v58q-28 56 -30 56q-2 0 -30 -56z"/></g>', 110, 236);
{
  let s = '';
  for (let i = 0; i < 5; i++) {
    const x = i * 74, blown = i === 3;
    s += `<g transform="translate(${x} ${blown ? 10 : 0})${blown ? ' rotate(5 30 130)' : ''}"><rect width="60" height="46" rx="4"/><rect y="${blown ? 200 : 216}" width="60" height="46" rx="4"/>` +
      `<path d="M7 44v176M53 44v176" stroke="${INK}" stroke-width="6"/>` +
      `<path d="${blown ? 'M30 46l-9 46 17 -7M30 202l10 -44 -18 9' : 'M30 46q-20 21 0 42t0 42t0 42t0 46'}" fill="none" stroke="${INK}" stroke-width="8"/></g>`;
  }
  save('fuses', s, 356, 262);
}
save('ferry', '<path d="M0 44h320l-30 34h-260z"/><rect x="52" y="20" width="196" height="19"/><rect x="176" y="0" width="28" height="20"/><rect x="74" y="6" width="58" height="11"/>', 320, 78);
{
  let s = '';
  for (let i = 0; i < 4; i++) {
    s += `<g transform="translate(${(i % 2) * 14} ${i * 92}) scale(1.75)"><path d="M0 18h30q12 0 26 -18v44q-14 -18 -26 -18h-30z"/><rect x="7" y="3" width="4.5" height="14"/><rect x="15" y="3" width="4.5" height="14"/><rect x="23" y="3" width="4.5" height="14"/></g>`;
  }
  s += '<circle cx="74" cy="392" r="21"/><path d="M38 470q0 -52 36 -54q36 2 36 54z"/>';
  save('bells', s, 120, 470);
}
