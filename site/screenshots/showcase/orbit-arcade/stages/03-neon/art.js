// Procedural key art for each Kitebyte game: deterministic SVG scenes, no
// image assets. scene(game, w, h) returns an <svg> string.
export function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const hsl = (h, s, l, a = 1) => `hsl(${h} ${s}% ${l}% / ${a})`;
const seedOf = (id) => [...id].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0;

function stars(r, w, h, n, maxY = h) {
  let s = '';
  for (let i = 0; i < n; i++) {
    const x = r() * w, y = r() * maxY, z = r();
    s += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(z * 1.3 + 0.3).toFixed(2)}" fill="#fff" opacity="${(0.25 + z * 0.7).toFixed(2)}"/>`;
  }
  return s;
}

const MOTIFS = {
  halcyon(r, w, h, id) {
    const cx = w * 0.3, cy = h * 0.42, R = h * 0.3;
    let moons = '';
    for (let i = 0; i < 7; i++) {
      const a = Math.PI * (0.95 + i * 0.16);
      const mx = w * 0.52 + Math.cos(a) * w * 0.42, my = h * 0.98 + Math.sin(a) * h * 0.62;
      const mr = h * (0.03 + 0.012 * ((i * 5) % 3));
      moons += `<circle cx="${mx.toFixed(0)}" cy="${my.toFixed(0)}" r="${mr.toFixed(1)}" fill="url(#${id}-moon)"/>`;
    }
    let streaks = '';
    for (let i = 0; i < 26; i++) {
      const y = h * (0.55 + r() * 0.4), x = r() * w, len = 60 + r() * 220;
      streaks += `<line x1="${x.toFixed(0)}" y1="${y.toFixed(0)}" x2="${(x + len).toFixed(0)}" y2="${(y - len * 0.18).toFixed(0)}" stroke="${r() > 0.5 ? '#38f3ff' : '#ff3fd2'}" stroke-width="${(r() * 2 + 0.6).toFixed(1)}" stroke-linecap="round" opacity="${(0.25 + r() * 0.5).toFixed(2)}"/>`;
    }
    return `
      <circle cx="${cx}" cy="${cy}" r="${R * 1.9}" fill="url(#${id}-halo)"/>
      <ellipse cx="${cx}" cy="${cy}" rx="${R * 1.85}" ry="${R * 0.42}" fill="none" stroke="url(#${id}-ring)" stroke-width="${R * 0.12}" transform="rotate(-14 ${cx} ${cy})" opacity=".55"/>
      <circle cx="${cx}" cy="${cy}" r="${R}" fill="url(#${id}-planet)"/>
      <path d="M${cx - R} ${cy} a${R} ${R} 0 0 0 ${R * 2} 0" fill="rgba(6,4,26,.28)" transform="rotate(-30 ${cx} ${cy})"/>
      <path d="M${cx - R * 1.85} ${cy + R * 0.1} A ${R * 1.85} ${R * 0.42} 0 0 0 ${cx + R * 1.85} ${cy - R * 0.1}" fill="none" stroke="url(#${id}-ring)" stroke-width="${R * 0.12}" transform="rotate(-14 ${cx} ${cy})"/>
      ${moons}
      <path d="M-20 ${h * 0.86} C ${w * 0.25} ${h * 0.6}, ${w * 0.55} ${h * 1.02}, ${w + 20} ${h * 0.58}" fill="none" stroke="#38f3ff" stroke-width="5" opacity=".9" filter="url(#${id}-glow)"/>
      <path d="M-20 ${h * 0.93} C ${w * 0.25} ${h * 0.67}, ${w * 0.55} ${h * 1.09}, ${w + 20} ${h * 0.65}" fill="none" stroke="#ff3fd2" stroke-width="3" opacity=".8" filter="url(#${id}-glow)"/>
      ${streaks}
      <g transform="translate(${w * 0.36} ${h * 0.76}) rotate(-12)" filter="url(#${id}-glow)">
        <path d="M0 0 L46 -9 L58 0 L46 9 Z" fill="#f1f2ff"/><path d="M8 -4 L-60 -1 L-60 1 L8 4 Z" fill="#c8ff3a" opacity=".9"/>
      </g>`;
  },
  moth(r, w, h, id) {
    let moths = '';
    for (let i = 0; i < 9; i++) {
      const a = r() * 6.28, d = 30 + r() * w * 0.32, x = w * 0.5 + Math.cos(a) * d, y = h * 0.48 + Math.sin(a) * d * 0.55, s = 0.5 + r() * 0.8;
      moths += `<g transform="translate(${x.toFixed(0)} ${y.toFixed(0)}) scale(${s.toFixed(2)}) rotate(${(r() * 60 - 30).toFixed(0)})" fill="#1a0f05" opacity=".85"><path d="M0 0 C -14 -16 -26 -6 -18 6 C -12 12 -4 6 0 2 C 4 6 12 12 18 6 C 26 -6 14 -16 0 0Z"/></g>`;
    }
    return `
      <circle cx="${w * 0.5}" cy="${h * 0.5}" r="${h * 0.9}" fill="url(#${id}-halo)"/>
      <polygon points="0,${h} ${w * 0.18},${h * 0.62} ${w * 0.3},${h} " fill="#2a1406" opacity=".8"/>
      <polygon points="${w},${h} ${w * 0.8},${h * 0.55} ${w * 0.64},${h}" fill="#2a1406" opacity=".8"/>
      <rect x="${w * 0.47}" y="${h * 0.3}" width="${w * 0.06}" height="${h * 0.34}" rx="6" fill="#ffd27a"/>
      <rect x="${w * 0.455}" y="${h * 0.27}" width="${w * 0.09}" height="10" rx="3" fill="#3b1d06"/>
      <circle cx="${w * 0.5}" cy="${h * 0.47}" r="${h * 0.1}" fill="#fff6d8" filter="url(#${id}-glow)"/>
      ${moths}`;
  },
  reef(r, w, h, id) {
    let bubbles = '', coral = '';
    for (let i = 0; i < 26; i++) bubbles += `<circle cx="${(r() * w).toFixed(0)}" cy="${(r() * h).toFixed(0)}" r="${(r() * 5 + 1).toFixed(1)}" fill="none" stroke="#bff" stroke-width="1" opacity="${(r() * 0.6 + 0.2).toFixed(2)}"/>`;
    for (let i = 0; i < 7; i++) {
      const x = r() * w, hh = h * (0.2 + r() * 0.3);
      coral += `<path d="M${x.toFixed(0)} ${h} q ${-20 + r() * 40} ${-hh / 2} ${(-10 + r() * 20).toFixed(0)} ${-hh} q 18 ${hh * 0.3} 14 ${hh}" fill="${r() > 0.5 ? '#ff3fd2' : '#ff7a59'}" opacity=".85"/>`;
    }
    return `
      <circle cx="${w * 0.7}" cy="-20" r="${h * 1.1}" fill="url(#${id}-halo)"/>
      ${bubbles}
      <path d="M${w * 0.12} ${h * 0.25} L ${w * 0.48} ${h * 0.62} L ${w * 0.82} ${h * 0.3}" fill="none" stroke="#38f3ff" stroke-width="2.5" stroke-dasharray="6 7" filter="url(#${id}-glow)"/>
      <circle cx="${w * 0.82}" cy="${h * 0.3}" r="${h * 0.075}" fill="#f1f2ff" filter="url(#${id}-glow)"/>
      <circle cx="${w * 0.48}" cy="${h * 0.62}" r="${h * 0.11}" fill="none" stroke="#c8ff3a" stroke-width="4"/>
      <circle cx="${w * 0.48}" cy="${h * 0.62}" r="${h * 0.05}" fill="#c8ff3a"/>
      ${coral}`;
  },
  spindle(r, w, h, id) {
    let threads = '';
    for (let i = 0; i < 18; i++) {
      const x = (i + 0.5) * (w / 18);
      threads += `<path d="M${x.toFixed(0)} 0 C ${(x + 30 * Math.sin(i)).toFixed(0)} ${h * 0.4}, ${(x - 30 * Math.sin(i)).toFixed(0)} ${h * 0.6}, ${x.toFixed(0)} ${h}" stroke="${i % 3 ? '#9b86ff' : '#ff3fd2'}" stroke-width="${i % 3 ? 1.4 : 2.6}" fill="none" opacity=".75"/>`;
    }
    for (let j = 0; j < 6; j++) threads += `<path d="M0 ${(j + 0.5) * h / 6} L ${w} ${(j + 0.5) * h / 6 + 6}" stroke="#38f3ff" stroke-width="1" opacity=".35"/>`;
    const shield = (x, s, c) => `<path transform="translate(${x} ${h * 0.5}) scale(${s})" d="M0 -40 L30 -28 L26 12 Q 0 40 0 40 Q 0 40 -26 12 L -30 -28 Z" fill="${c}" stroke="#f1f2ff" stroke-width="2.5" filter="url(#${id}-glow)"/>`;
    return `<circle cx="${w * 0.5}" cy="${h * 0.5}" r="${h * 0.8}" fill="url(#${id}-halo)"/>${threads}${shield(w * 0.36, 1.2, '#2a1a6e')}${shield(w * 0.64, 1.2, '#5b1150')}`;
  },
  courier(r, w, h, id) {
    let rocks = '';
    for (let i = 0; i < 9; i++) {
      const x = r() * w, y = r() * h, s = 6 + r() * 20;
      rocks += `<path d="M${(x - s).toFixed(0)} ${y.toFixed(0)} l ${s * 0.6} ${-s * 0.8} l ${s * 0.9} ${s * 0.1} l ${s * 0.5} ${s * 0.8} l ${-s * 0.7} ${s * 0.7} z" fill="#1d3b33" stroke="#5fe3b0" stroke-width="1.2"/>`;
    }
    return `
      <circle cx="${w * 0.2}" cy="${h * 0.2}" r="${h}" fill="url(#${id}-halo)"/>
      ${rocks}
      <path d="M${w * 0.05} ${h * 0.85} Q ${w * 0.4} ${h * 0.75} ${w * 0.62} ${h * 0.42}" stroke="url(#${id}-ring)" stroke-width="10" fill="none" stroke-linecap="round" opacity=".8"/>
      <g transform="translate(${w * 0.66} ${h * 0.36}) rotate(-18)" filter="url(#${id}-glow)">
        <rect x="-22" y="-18" width="44" height="36" rx="4" fill="#ffb347"/><path d="M-22 -4 H22 M0 -18 V18" stroke="#6b3a00" stroke-width="3"/>
      </g>`;
  },
  choir(r, w, h, id) {
    let lanterns = '', waves = '';
    for (let i = 0; i < 16; i++) {
      const t = i / 15, x = w * (0.1 + t * 0.8), y = h * (0.78 - Math.sin(t * Math.PI) * 0.32) - 8;
      lanterns += `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${i % 4 === 0 ? 5 : 3.2}" fill="${i < 11 ? '#ffd27a' : '#5a2a1a'}" ${i < 11 ? `filter="url(#${id}-glow)"` : ''}/>`;
    }
    for (let k = 0; k < 4; k++) waves += `<path d="M0 ${h * (0.2 + k * 0.07)} ${Array.from({length: 12}, (_, i) => `Q ${(i + 0.5) * w / 12} ${h * (0.2 + k * 0.07) + (i % 2 ? 14 : -14)} ${(i + 1) * w / 12} ${h * (0.2 + k * 0.07)}`).join(' ')}" fill="none" stroke="#ff7a59" stroke-width="1.6" opacity="${0.6 - k * 0.12}"/>`;
    return `<circle cx="${w * 0.5}" cy="${h}" r="${h * 1.1}" fill="url(#${id}-halo)"/>${waves}
      <path d="M0 ${h} L0 ${h * 0.8} Q ${w * 0.5} ${h * 0.2} ${w} ${h * 0.8} L ${w} ${h} Z" fill="#200a14"/>${lanterns}`;
  },
};

export function scene(g, w = 600, h = 340) {
  const id = 'a-' + g.id + '-' + w;
  const r = rng(seedOf(g.id));
  const H = g.hue;
  const motif = (MOTIFS[g.id] || MOTIFS.halcyon)(r, w, h, id);
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="${id}-sky" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="${hsl(H + 40, 70, 9)}"/><stop offset=".6" stop-color="${hsl(H, 80, 16)}"/><stop offset="1" stop-color="${hsl(H - 30, 90, 26)}"/></linearGradient>
      <radialGradient id="${id}-halo"><stop offset="0" stop-color="${hsl(H, 100, 62, 0.55)}"/><stop offset=".45" stop-color="${hsl(H + 30, 100, 50, 0.16)}"/><stop offset="1" stop-color="${hsl(H, 100, 50, 0)}"/></radialGradient>
      <radialGradient id="${id}-planet" cx=".35" cy=".3"><stop offset="0" stop-color="#e9fdff"/><stop offset=".25" stop-color="${hsl(H, 95, 66)}"/><stop offset=".75" stop-color="${hsl(H + 60, 80, 34)}"/><stop offset="1" stop-color="${hsl(H + 80, 80, 14)}"/></radialGradient>
      <radialGradient id="${id}-moon" cx=".35" cy=".3"><stop offset="0" stop-color="#fff"/><stop offset=".6" stop-color="#b9b2ff"/><stop offset="1" stop-color="#3a2a8a"/></radialGradient>
      <linearGradient id="${id}-ring" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ff2e88"/><stop offset=".5" stop-color="#ffc23d"/><stop offset="1" stop-color="#d4ff3a"/></linearGradient>
      <filter id="${id}-glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    </defs>
    <rect width="${w}" height="${h}" fill="url(#${id}-sky)"/>
    ${stars(r, w, h, Math.round(w * h / 2600), h * 0.8)}
    ${motif}
  </svg>`;
}
