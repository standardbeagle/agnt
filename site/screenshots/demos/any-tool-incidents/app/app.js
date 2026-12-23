// Hollow Row Seeds: a small synthetic catalog with a live search box.
const SEEDS = [
  {name: 'Sungold cherry tomato', notes: 'Full sun, 57 days. Sweet orange fruit.', art: 'tomato'},
  {name: 'Lacinato kale', notes: 'Part shade, 60 days. Cut and come again.', art: 'kale'},
  {name: 'Dragon tongue bean', notes: 'Full sun, 58 days. Bushy, no poles.', art: 'bean'},
  {name: 'Bright Lights chard', notes: 'Part shade, 55 days. Rainbow stems.', art: 'chard'},
  {name: 'Genovese basil', notes: 'Full sun, 68 days. Classic pesto leaf.', art: 'basil'},
  {name: 'Cosmos Sensation mix', notes: 'Full sun, 75 days. Flowers for cutting.', art: 'cosmos'},
];

function search(q) {
  const re = new RegExp(q, 'i');
  return SEEDS.filter((s) => re.test(s.name) || re.test(s.notes));
}

function render(items) {
  const list = document.getElementById('list');
  list.innerHTML = '';
  for (const s of items) {
    const li = document.createElement('li');
    li.className = s.art;
    li.innerHTML = `<div class="packet"><strong></strong>${ART[s.art]}<span></span></div>`;
    li.querySelector('strong').textContent = s.name;
    li.querySelector('span').textContent = s.notes;
    list.appendChild(li);
  }
  document.getElementById('count').textContent =
    items.length ? `${items.length} of ${SEEDS.length} seeds` : 'No seeds match your search.';
}

document.getElementById('q').addEventListener('input', (e) => {
  render(search(e.target.value));
});

render(SEEDS);
document.getElementById('catalog').dataset.ready = '1';
