// Colvin Freight · night shift board.
const board = document.getElementById('board');
const slot = (name) => document.querySelector(`#slot-${name} .body`);

function showLoader(where, text) {
  const el = document.createElement('div');
  el.className = 'spinner';
  el.setAttribute('role', 'status');
  el.innerHTML = `<span class="ring"></span><span>${text}</span>`;
  where.appendChild(el);
  return el;
}

async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

const render = {
  shift: (s) => {
    slot('shift').innerHTML = `<dl class="cards three"><div class="card white"><dt>Supervisor</dt><dd>${s.supervisor}</dd><dd class="from">from ${s.started}</dd></div>` +
      `<div class="card white"><dt>Trailers in yard</dt><dd class="big">${s.trailers}</dd></div>` +
      `<div class="card white"><dt>Doors open</dt><dd class="big">${s.doors}</dd></div></dl>`;
  },
  routes: (rs) => {
    slot('routes').innerHTML = '<ul class="cards">' + rs.map((r) =>
      `<li class="card ${r.id}"><b class="no">${r.id}</b><span class="to">${r.to}</span><span class="bay">Bay ${r.bay}</span><span class="tag ${r.state}">${r.label}</span></li>`).join('') + '</ul>';
  },
  drivers: (ds) => {
    slot('drivers').innerHTML = '<ul class="cards">' + ds.map((d) =>
      `<li class="card ${d.route}"><b class="no">${d.route}</b><span class="to">${d.name}</span><span class="bay">Truck ${d.unit}</span></li>`).join('') + '</ul>';
  },
  alerts: (as) => {
    slot('alerts').innerHTML = '<ul class="cards two">' + as.map((a) =>
      `<li class="card alert ${a.level || a.route}"><b class="no">${a.route || 'Fix now'}${a.route ? `<span class="tag late">${a.label}</span>` : ''}</b><span class="to">${a.text}</span></li>`).join('') + '</ul><span class="cord" aria-hidden="true"><i></i><i></i></span>';
  },
};

async function step(name, url, text) {
  const loader = showLoader(slot(name), text);
  const data = await get(url);
  loader.remove();
  render[name](data);
  return data;
}

async function loadBoard() {
  await step('shift', '/api/shift', 'Loading shift…');
  await step('routes', '/api/routes', 'Loading routes…');
  await step('drivers', '/api/drivers', 'Loading drivers…');
  await step('alerts', '/api/alerts', 'Loading alerts…');
  board.dataset.ready = '1';
}

window.addEventListener('load', () => {
  loadBoard().catch((e) => { board.dataset.error = e.message; });
});
