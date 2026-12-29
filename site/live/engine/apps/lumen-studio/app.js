// lumenfold configurator
const $ = (s) => document.querySelector(s);
const state = {finish: 'graphite', shade: 'dome', arm: 'short', light: 2700};
let catalog;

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
    `<button class="swatch ${x.id === state.finish ? 'on' : ''}" style="background:${x.hex}" data-finish="${x.id}" title="${x.name}"></button>`).join('');
  $('#shades').innerHTML = catalog.shades.map((x) => `<button class="${x.id === state.shade ? 'on' : ''}" data-shade="${x.id}">${x.name}</button>`).join('');
  $('#arms').innerHTML = catalog.arms.map((x) => `<button class="${x.id === state.arm ? 'on' : ''}" data-arm="${x.id}">${x.name}</button>`).join('');
  $('#preview').style.background = f.hex + '33';
  $('#sum-line').textContent = `${f.name} · ${s.name} · ${a.name} arm`;
  $('#sum-price').textContent = '$' + price();
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-finish],[data-shade],[data-arm]');
  if (!b) return;
  Object.assign(state, {...(b.dataset.finish && {finish: b.dataset.finish}), ...(b.dataset.shade && {shade: b.dataset.shade}), ...(b.dataset.arm && {arm: b.dataset.arm})});
  render();
});
$('#light').addEventListener('change', (e) => { state.light = +e.target.value; });

catalog = await (await fetch('/api/catalog')).json();
render();
// launch-week banner
setTimeout(() => { $('#announce').innerHTML = '<p>Launch week: early-bird pricing on every Fold One until Friday</p>'; }, 600);
