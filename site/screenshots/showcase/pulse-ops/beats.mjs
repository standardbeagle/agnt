// The story beats as source edits, in order. Each beat is the edit a scripted
// agent makes after agnt shows it the problem: a list of [file, old, new]
// exact-string replacements against the live app/ sources (old must match
// once), or {copy: 'amazing'} to swap in the finished files from app/amazing/.
// make-stages.mjs applies them cumulatively to produce stages/NN-name/;
// a demo script can import BEATS and apply one beat per scene.
export const BEATS = [
  {
    id: '01-layout',
    title: 'Layout diagnostics: drawer trapped, pins covered, z-index ignored',
    edits: [
      // The drawer is position:fixed inside .main, whose transform makes .main its
      // containing block: portal it to <body>.
      ['index.html', `
    <!-- Incident drawer -->
    <div id="drawer" class="drawer" aria-hidden="true">
      <div class="drawer-head">Open incidents <button id="close-drawer" class="btn btn-link" type="button">Close</button></div>
      <div id="incident-list"></div>
    </div>
  </main>`, `
  </main>`],
      ['index.html', `<script type="module" src="app.js"></script>`, `<!-- Incident drawer: a direct child of <body>, so position:fixed means the viewport -->
<div id="drawer" class="drawer" aria-hidden="true">
  <div class="drawer-head">Open incidents <button id="close-drawer" class="btn btn-link" type="button">Close</button></div>
  <div id="incident-list"></div>
</div>

<script type="module" src="app.js"></script>`],
      ['styles.css', `/* force a GPU layer so the charts scroll smoothly */
.main { transform: translateZ(0); min-width: 0; }`, `.main { min-width: 0; }`],
      // The edge-fade overlay sits on top of every site pin and eats the clicks.
      ['styles.css', `.map-vignette { position: absolute; inset: 0; background:`, `.map-vignette { position: absolute; inset: 0; pointer-events: none; background:`],
      // z-index on a static element is discarded.
      ['styles.css', `.trend { z-index: 2; color: #6d8799; font-size: 14px; }`, `.trend { color: #6d8799; font-size: 14px; }`],
    ],
  },
  {
    id: '02-resilience',
    title: 'Chaos: the swallowed telemetry failure becomes a visible, retried, recovered state',
    edits: [
      ['app.js', `// ---- live data ------------------------------------------------------------
async function poll() {
  try {
    const r = await fetch(\`/api/telemetry?tick=\${tick}\${tick === 0 ? '&hist=1' : ''}\`);
    const d = await r.json();`, `// ---- live data ------------------------------------------------------------
let failures = 0;
const LINK = {live: '● LIVE', stale: '● RECONNECTING', recovered: '● RECOVERED'};
function setLink(state) {
  document.body.dataset.link = state;
  $('#live').className = 'live ' + state;
  $('#live').textContent = LINK[state];
}
async function poll() {
  try {
    const r = await fetch(\`/api/telemetry?tick=\${tick}\${series.load.length ? '' : '&hist=1'}\`);
    if (!r.ok) throw new Error(\`HTTP \${r.status} from /api/telemetry\`);
    const d = await r.json();`],
      ['app.js', `    placePins(d.sites);
    drawCharts();
  } catch (e) {
    // transient — the next poll will catch up
  }
  $('#updated').textContent = 'updated ' + new Date().toLocaleTimeString();
  tick++;
}`, `    placePins(d.sites);
    drawCharts();
    if (failures) {
      console.info(\`telemetry recovered after \${failures} failed attempt(s)\`);
      failures = 0;
      setLink('recovered');
      setTimeout(() => setLink('live'), 2400);
    }
    $('#updated').textContent = 'updated ' + new Date().toLocaleTimeString();
    tick++;
    setTimeout(poll, 1000);
  } catch (e) {
    failures++;
    const wait = Math.min(8000, 1000 * 2 ** (failures - 1));
    console.error(\`telemetry fetch failed: \${e.message} (retrying with backoff)\`);
    console.info(\`telemetry retry \${failures} in \${wait / 1000}s\`);
    setLink('stale');
    setTimeout(poll, wait);
  }
}`],
      ['app.js', `setInterval(poll, 1000);
`, ``],
      ['styles.css', `.events time { color: #6d8799; font-size: 13px; float: right; }`, `.events time { color: #6d8799; font-size: 13px; float: right; }

/* telemetry link states */
.live.stale { color: #ffb547; }
.live.recovered { color: #06101a; background: #6fe3a4; border-radius: 10px; padding: 2px 8px; }
body[data-link="stale"] .chart, body[data-link="stale"] #topo { opacity: .3; }
body[data-link="stale"] .charts .card-head::after { content: " — telemetry interrupted, retrying"; color: #ff9aa0; font-weight: 500; }
body[data-link="recovered"] .card, body[data-link="recovered"] .tile { animation: recovered 1.6s ease-out; }
@keyframes recovered { from { box-shadow: 0 0 0 3px #6fe3a4; } to { box-shadow: 0 0 0 0 transparent; } }`],
    ],
  },
  {
    id: '03-responsive',
    title: 'Responsive mode: the three-column shell, the 4-up tiles and the fixed canvases stack at phone width',
    edits: [
      ['styles.css', `/* telemetry link states */`, `/* narrow screens */
@media (max-width: 1100px) {
  .brand-sub, .avatar { display: none; }
  .shell { grid-template-columns: minmax(0, 1fr); }
  .sidebar { display: none; }
}
@media (max-width: 700px) {
  .topbar { flex-wrap: wrap; height: auto; padding: 10px 14px; gap: 10px; }
  .topnav, .updated { display: none; }
  .shell { padding: 12px; gap: 12px; }
  .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .charts { grid-template-columns: minmax(0, 1fr); }
  .chart { width: 100%; }
  .map { height: 200px; }
  .pin { font-size: 12px; padding: 2px 4px; }
  #topo text { display: none; }
  .drawer { width: 100%; }
}

/* telemetry link states */`],
    ],
  },
  {
    id: '04-amazing',
    title: 'Design pass: the command-centre theme, the streaming renderer and the topology view',
    copy: 'amazing',
  },
];
