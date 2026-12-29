// The story beats as source edits, in order (see ../make-stages.mjs). Each is
// what a scripted agent writes after agnt shows it the problem: exact-string
// [file, old, new] replacements (old must match once), '*' to replace a whole
// file ('@amazing/x' = the finished file), or {copy:'amazing'}.
const RECOLOURED_HERO = `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="460" viewBox="0 0 560 460">
  <defs>
    <linearGradient id="tube" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#6f4c1f"/><stop offset=".35" stop-color="#f7d49a"/><stop offset=".6" stop-color="#d9a65e"/><stop offset="1" stop-color="#5d3f19"/></linearGradient>
    <linearGradient id="dome" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#5d3f19"/><stop offset=".3" stop-color="#f3c987"/><stop offset=".6" stop-color="#d9a65e"/><stop offset="1" stop-color="#4b3213"/></linearGradient>
    <linearGradient id="beam" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#ffe2b0" stop-opacity=".62"/><stop offset=".7" stop-color="#ffc880" stop-opacity=".2"/><stop offset="1" stop-color="#ffc880" stop-opacity=".08"/></linearGradient>
    <radialGradient id="pool"><stop offset="0" stop-color="#ffdca4" stop-opacity=".85"/><stop offset=".5" stop-color="#e9ad62" stop-opacity=".32"/><stop offset="1" stop-color="#d9a65e" stop-opacity="0"/></radialGradient>
    <radialGradient id="room"><stop offset="0" stop-color="#d9a65e" stop-opacity=".3"/><stop offset=".55" stop-color="#d9a65e" stop-opacity=".09"/><stop offset="1" stop-color="#d9a65e" stop-opacity="0"/></radialGradient>
  </defs>
  <ellipse cx="330" cy="240" rx="225" ry="215" fill="url(#room)"/>
  <ellipse cx="378" cy="400" rx="178" ry="38" fill="url(#pool)"/>
  <path d="M296 226 L446 208 L512 400 Q378 432 240 400 Z" fill="url(#beam)"/>
  <ellipse cx="250" cy="410" rx="112" ry="17" fill="#080605" opacity=".6"/>
  <path d="M160 392v9c0 10 40 18 90 18s90-8 90-18v-9z" fill="url(#tube)"/>
  <ellipse cx="250" cy="392" rx="90" ry="17" fill="#e6b56f"/>
  <ellipse cx="250" cy="392" rx="90" ry="17" fill="none" stroke="#ffe0ac" stroke-width="1.2"/>
  <rect x="242" y="250" width="16" height="144" rx="8" fill="url(#tube)"/>
  <rect x="242" y="250" width="16" height="150" rx="8" fill="url(#tube)" transform="rotate(228 250 250)"/>
  <circle cx="250" cy="250" r="15" fill="#d9a65e"/><circle cx="246" cy="245" r="6" fill="#ffe9c6"/>
  <g transform="rotate(-7 361 150)">
    <ellipse cx="361" cy="222" rx="76" ry="13" fill="#fff3da"/>
    <path d="M285 222C287 176 318 146 361 146s74 30 76 76c-14 9-42 13-76 13s-62-4-76-13z" fill="url(#dome)"/>
    <path d="M285 222c14 9 42 13 76 13s62-4 76-13" fill="none" stroke="#fff0cf" stroke-width="3" stroke-linecap="round"/>
  </g>
  <circle cx="361" cy="149" r="13" fill="#d9a65e"/><circle cx="357" cy="145" r="5" fill="#ffe9c6"/>
</svg>
`;

export const BEATS = [
  {
    id: '01-audit',
    title: 'Design audit: one palette, one type scale, no layout shift',
    edits: [
      // 23 hard-coded colours and 13 font sizes -> 6 tokens and a 7-step scale.
      ['styles.css', '*', '@amazing/styles.css'],
      ['hero.svg', '*', RECOLOURED_HERO],
      ['index.html', '<h1 class="grad-text">', '<h1>'],
      ['index.html', '<div class="feature"><div class="icon-tile t1">◎</div>', '<div class="feature">'],
      ['index.html', '<div class="feature"><div class="icon-tile t2">◇</div>', '<div class="feature">'],
      ['index.html', '<div class="feature"><div class="icon-tile t3">☀</div>', '<div class="feature">'],
      ['index.html', '<section id="features" class="features">\n', '<section id="features" class="features">\n  <h2 class="features-title">Built to be rearranged</h2>\n'],
      // CLS: the late hero image gets its intrinsic size; the banner ships in the markup.
      ['index.html', '<img class="hero-img" src="hero.svg" alt="Fold One lamp">', '<img class="hero-img" src="hero.svg" width="560" height="460" alt="Fold One lamp">'],
      ['index.html', '<img class="preview-img" src="hero.svg" alt="Preview">', '<img class="preview-img" src="hero.svg" width="560" height="460" alt="Preview">'],
      ['index.html', '<div id="announce" class="announce"></div>', '<div id="announce" class="announce"><p>Launch week: early-bird pricing on every Fold One until Friday</p></div>'],
      ['app.js', `
// launch-week banner
setTimeout(() => { $('#announce').innerHTML = '<p>Launch week: early-bird pricing on every Fold One until Friday</p>'; }, 600);
`, '\n'],
      ['app.js', "$('#preview').style.background = f.hex + '33';\n", ''],
    ],
  },
  {
    id: '02-design-mode',
    title: 'Design mode: the order summary, three on-scheme alternatives, "split header" shipped',
    edits: [
      ['index.html', `      <div class="summary">
        <div class="summary-name" id="sum-name">Fold One</div>
        <div class="summary-line" id="sum-line">Graphite · Dome · Short arm</div>
        <div class="summary-price" id="sum-price">$289</div>
        <button class="btn btn-buy" type="button">Add to bag</button>
        <div class="summary-note">Free shipping · ships in March</div>
      </div>`, `      <div class="summary">
        <div class="summary-top"><div><div class="summary-name" id="sum-name">Fold One</div><div class="summary-line" id="sum-line">Graphite · Dome · Short arm</div></div><div class="summary-price" id="sum-price">$289</div></div>
        <button class="btn btn-buy" type="button">Reserve yours</button>
        <div class="summary-note">Free shipping · ships in March · 30-night trial</div>
      </div>`],
    ],
  },
  {
    id: '03-sketch-pricing',
    title: 'Sketch: three boxes drawn in the empty pricing slot become three tiers',
    edits: [
      ['index.html', `  <div class="todo">TODO: pricing tiers (waiting on final numbers from finance)</div>`, `  <div class="tiers">
    <article class="tier"><h3>Fold One</h3><div class="tier-price">$289</div><p>One lamp, one shade, the 2200–5000K light engine.</p><ul><li>Choice of finish</li><li>Dome shade</li><li>Short arm</li><li>2-year warranty</li></ul><a class="btn btn-outline" href="#configure">Configure</a></article>
    <article class="tier featured"><h3>Fold Pro</h3><div class="tier-price">$389</div><p>Every joint, every shade, app-tuned light.</p><ul><li>All three shades</li><li>Long arm</li><li>Circadian schedule</li><li>5-year warranty</li></ul><a class="btn btn-primary" href="#configure">Configure</a></article>
    <article class="tier"><h3>Studio Kit</h3><div class="tier-price">$689</div><p>Two lamps and a desk clamp for a shared bench.</p><ul><li>Two Fold Pro lamps</li><li>Steel desk clamp</li><li>Sync between lamps</li><li>5-year warranty</li></ul><a class="btn btn-outline" href="#configure">Configure</a></article>
  </div>`],
    ],
  },
  {
    id: '04-amazing',
    title: 'The motion hero: the lamp renderer component in the hero and the live configurator preview',
    copy: 'amazing',
  },
];
