// Larkspur Seeds: a small synthetic catalog with a live search box.
const SEEDS = [
  {name: 'Sungold cherry tomato', notes: 'Full sun · 57 days · sweet orange fruit'},
  {name: 'Lacinato kale', notes: 'Part shade · 60 days · cut-and-come-again'},
  {name: 'Dragon tongue bean', notes: 'Full sun · 58 days · bush habit'},
  {name: 'Bright Lights chard', notes: 'Part shade · 55 days · rainbow stems'},
  {name: 'Genovese basil', notes: 'Full sun · 68 days · classic pesto leaf'},
  {name: 'Cosmos Sensation mix', notes: 'Full sun · 75 days · cut flowers'},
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
    li.innerHTML = '<strong></strong><span></span>';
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
