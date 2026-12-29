// lumenfold configurator — the live preview is the same renderer as the hero.
import {createLamp} from './lamp.js';

const $ = (s) => document.querySelector(s);
const state = {finish: 'graphite', shade: 'dome', arm: 'short', light: 2700};
let catalog;

const hero = createLamp($('#hero-lamp'), {cx: 0.66, cy: 0.84, scale: 1.4, yaw: -0.62});
const preview = createLamp($('#preview-lamp'), {cx: 0.36, cy: 0.78, scale: 1.5, yaw: -0.4, interactive: true});

// Frame the hero lamp for the viewport: beside the copy on desktop, above it on phones.
function frameHero() {
  const narrow = innerWidth <= 1000;
  Object.assign(hero.view, narrow ? {cx: 0.5, cy: 0.8, scale: 1.0} : {cx: 0.66, cy: 0.84, scale: 1.4});
}
frameHero();
addEventListener('resize', frameHero);

function price() {
  const f = catalog.finishes.find((x) => x.id === state.finish);
  const s = catalog.shades.find((x) => x.id === state.shade);
  const a = catalog.arms.find((x) => x.id === state.arm);
  return catalog.base + (f.add || 0) + (s.add || 0) + (a.add || 0);
}

function render() {
  const f = catalog.finishes.find((x) => x.id === state.finish);
  const s = catalog.shades.find((x) => x.id === state.shade);
  const a = catalog.arms.find((x) => x.id === state.arm);
  $('#finishes').innerHTML = catalog.finishes.map((x) =>
    `<button class="swatch ${x.id === state.finish ? 'on' : ''}" style="background:${x.hex}" data-finish="${x.id}" title="${x.name}" aria-label="${x.name}" aria-pressed="${x.id === state.finish}"></button>`).join('');
  $('#shades').innerHTML = catalog.shades.map((x) => `<button class="${x.id === state.shade ? 'on' : ''}" data-shade="${x.id}" aria-pressed="${x.id === state.shade}">${x.name}</button>`).join('');
  $('#arms').innerHTML = catalog.arms.map((x) => `<button class="${x.id === state.arm ? 'on' : ''}" data-arm="${x.id}" aria-pressed="${x.id === state.arm}">${x.name} · ${x.cm} cm</button>`).join('');
  $('#finish-name').textContent = f.name;
  $('#light-val').textContent = state.light + 'K';
  $('#sum-line').textContent = `${f.name} · ${s.name} · ${a.name} arm · ${state.light}K`;
  $('#sum-price').textContent = '$' + price();
  preview.set({finish: f, shade: state.shade, arm: state.arm, kelvin: state.light});
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-finish],[data-shade],[data-arm]');
  if (!b) return;
  Object.assign(state, {...(b.dataset.finish && {finish: b.dataset.finish}), ...(b.dataset.shade && {shade: b.dataset.shade}), ...(b.dataset.arm && {arm: b.dataset.arm})});
  render();
});
$('#light').addEventListener('input', (e) => { state.light = +e.target.value; render(); });

// The hero lamp slowly walks the colour-temperature range.
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const FROZEN = new URLSearchParams(location.search).get('t');
function heroCycle(t) {
  const k = Math.round((2700 + 1300 * (0.5 - 0.5 * Math.cos(t / 4200))) / 100) * 100;
  hero.set({kelvin: k});
  $('#hero-k').textContent = k + 'K';
  if (!REDUCED && !FROZEN) requestAnimationFrame(heroCycle);
}

catalog = await (await fetch('/api/catalog')).json();
hero.set({finish: catalog.finishes[2], shade: 'dome', arm: 'long', kelvin: 2700});
render();
heroCycle(FROZEN ? +FROZEN * 1000 : 0);
