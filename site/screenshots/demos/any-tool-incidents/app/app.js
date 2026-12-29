// Hollow Row Seeds: a small synthetic catalog with a live search box.
const SEEDS = [
  {name: 'Sungold cherry tomato', notes: 'Full sun, 57 days. Sweet orange fruit.', art: 'tomato', price: '$3.95'},
  {name: 'Lacinato kale', notes: 'Part shade, 60 days. Cut and come again.', art: 'kale', price: '$2.95'},
  {name: 'Dragon tongue bean', notes: 'Full sun, 58 days. Bushy, no poles.', art: 'bean', price: '$3.50'},
  {name: 'Bright Lights chard', notes: 'Part shade, 55 days. Rainbow stems.', art: 'chard', price: '$2.95'},
  {name: 'Genovese basil', notes: 'Full sun, 68 days. Classic pesto leaf.', art: 'basil', price: '$2.50'},
  {name: 'Cosmos Sensation mix', notes: 'Full sun, 75 days. Flowers for cutting.', art: 'cosmos', price: '$3.25'},
];

function search(q) {
  const re = new RegExp(q, 'i');
  return SEEDS.filter((s) => re.test(s.name) || re.test(s.notes));
}

const bag = new Set();
function label(button, s) {
  button.textContent = bag.has(s.art) ? 'In bag' : 'Add';
  button.setAttribute('aria-label', `${button.textContent}: ${s.name}`);
  button.className = bag.has(s.art) ? 'in' : '';
}

function render(items) {
  const list = document.getElementById('list');
  list.innerHTML = '';
  for (const s of items) {
    const li = document.createElement('li');
    li.className = s.art;
    li.innerHTML = `<div class="packet"><strong></strong>${ART[s.art]}<span></span></div>${growing(s.art)}
      <div class="buy"><b>${s.price}</b><button type="button" data-add="${s.art}"></button></div>`;
    li.querySelector('strong').textContent = s.name;
    li.querySelector('span').textContent = s.notes;
    label(li.querySelector('.buy button'), s);
    list.appendChild(li);
  }
  // Three packets or fewer have room for the back of the packet beside them.
  list.classList.toggle('few', items.length < 4);
  if (!items.length) list.innerHTML = NOTHING;
  document.getElementById('clear').hidden = !document.getElementById('q').value;
  document.getElementById('count').textContent =
    items.length ? `${items.length} of ${SEEDS.length} seeds` : 'No seeds match your search.';
}

document.getElementById('q').addEventListener('input', (e) => {
  render(search(e.target.value));
});
document.addEventListener('click', (e) => {
  const seed = SEEDS.find((s) => s.art === e.target.dataset.add);
  if (seed) {
    if (!bag.delete(seed.art)) bag.add(seed.art);
    label(e.target, seed);
  }
  const to = e.target.id === 'clear' ? '' : e.target.dataset.try;
  if (to === undefined) return;
  const q = document.getElementById('q');
  q.value = to;
  q.focus();
  render(search(to));
});

render(SEEDS);
document.getElementById('catalog').dataset.ready = '1';
