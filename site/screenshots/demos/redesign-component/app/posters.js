// The January posters. Each is one ink on one paper, set to a 356-unit
// measure on a 400 x 560 sheet; `wood` lines are sized to fill it.
const wood = (text, size, y, extra = '') => `<text class="wood" x="22" y="${y}" style="font-size:${size}px" ${extra}>${text}</text>`;
const art = (name, x, y, w, h) => `<image href="art/${name}.svg" x="${x}" y="${y}" width="${w}" height="${h}"/>`;
const wave = (y, rise, weight) => {
  let d = `M-10 ${y}`;
  for (let x = -10; x < 410; x += 42) d += `q10.5 ${-rise} 21 0t21 0`;
  return `<path class="line" d="${d}" stroke-width="${weight}"/>`;
};
const print = (gig, tone = '') => `
  <text x="22" y="30">${gig.date}</text><text x="378" y="30" text-anchor="end">Doors 7:30</text>
  <text x="22" y="546" ${tone}>${gig.note}</text>`;

const sheets = {
  'low-tide-choir': (gig) => art('low-tide-choir', 0, 48, 400, 139) +
    wood('LOW TIDE', 93, 258) + wood('CHOIR', 139, 357) +
    [386, 410, 436, 465, 497].map((y, i) => wave(y, 9 + i * 2, 5 + i * 3)).join('') + print(gig),

  'moth-parade': (gig) => art('moth', -8, 44, 416, 292) +
    wood('MOTH', 145, 440) + wood('PARADE', 108.5, 519) + print(gig),

  'ada-marl': (gig) => art('spade', 214, 52, 110, 236) + '<circle cx="92" cy="118" r="50"/>' +
    '<path d="M0 262Q60 236 130 256T270 262T400 246V560H0z"/>' +
    wood('ADA', 206, 412, 'fill="var(--stock)"') + wood('MARL', 155, 520, 'fill="var(--stock)"') +
    print(gig, 'fill="var(--stock)"'),

  'the-fuse-box': (gig) => art('fuses', 22, 52, 356, 262) +
    wood('THE FUSE', 94, 386) + wood('BOX', 203, 524) + print(gig),

  'slow-ferry': (gig) => {
    const name = wood('SLOW', 157, 146) + wood('FERRY', 138.5, 241);
    const ripples = Array.from({length: 11}, (_, i) => `<rect class="bare" y="${345 + i * 17}" width="400" height="${3 + i * 0.9}"/>`).join('');
    return `${name}${art('ferry', 40, 254, 320, 78)}<g transform="translate(0 576) scale(1 -1)">${name}</g>${ripples}` + print(gig);
  },

  understudies: (gig) => `<g transform="translate(0 522) rotate(-90)">` +
    `<text class="wood" x="0" y="133" style="font-size:166px">UNDER</text><text class="wood" x="0" y="236" style="font-size:138px">STUDIES</text></g>` +
    art('bells', 258, 52, 120, 470) + print(gig),
};

const gigs = await (await fetch('/api/gigs')).json();
document.getElementById('posters').innerHTML = gigs.map((gig) => `
  <figure class="poster" id="${gig.id}" style="--stock: var(--${gig.stock})">
    <svg viewBox="0 0 400 560" role="img" aria-label="${gig.band}, ${gig.date}">${sheets[gig.id](gig)}</svg>
    <figcaption>One ink on ${gig.stock}</figcaption>
  </figure>`).join('');
