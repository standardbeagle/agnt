// The story beats as source edits, in order (see ../make-stages.mjs). Each is
// what a scripted agent writes after agnt shows it the problem: exact-string
// [file, old, new] replacements (old must match once), '*' to replace a whole
// file ('@amazing/x' = the finished file), or {copy:'amazing'}.
const RECOLOURED_HERO = `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="460" viewBox="0 0 560 460">
  <rect width="560" height="460" rx="24" fill="#181511"/>
  <circle cx="420" cy="110" r="70" fill="#221e19"/>
  <ellipse cx="250" cy="400" rx="150" ry="22" fill="#221e19"/>
  <ellipse cx="250" cy="392" rx="90" ry="16" fill="#d9a65e"/>
  <rect x="242" y="250" width="16" height="142" rx="8" fill="#d9a65e"/>
  <rect x="242" y="250" width="16" height="150" rx="8" fill="#d9a65e" transform="rotate(48 250 250)"/>
  <circle cx="250" cy="250" r="14" fill="#f2eadd"/>
  <circle cx="361" cy="150" r="12" fill="#f2eadd"/>
  <path d="M352 140 L450 150 L420 230 L320 200 Z" fill="#d9a65e"/>
  <path d="M325 205 L418 232 L470 380 L230 380 Z" fill="#f2eadd" opacity=".12"/>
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
