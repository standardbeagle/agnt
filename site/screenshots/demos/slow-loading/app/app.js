// Tidewater Freight · night shift board.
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
    slot('shift').innerHTML = `<dl class="kv"><dt>Supervisor</dt><dd>${s.supervisor}</dd><dt>Started</dt><dd>${s.started}</dd>` +
      `<dt>Trailers in yard</dt><dd>${s.trailers}</dd><dt>Dock doors open</dt><dd>${s.doors}</dd></dl>`;
  },
  routes: (rs) => {
    slot('routes').innerHTML = '<ul class="rows">' + rs.map((r) =>
      `<li><span>${r.id} · ${r.to}</span><span class="tag ${r.state}">${r.label}</span></li>`).join('') + '</ul>';
  },
  drivers: (ds) => {
    slot('drivers').innerHTML = '<ul class="rows">' + ds.map((d) =>
      `<li><span>${d.name}</span><span>${d.route}</span></li>`).join('') + '</ul>';
  },
  alerts: (as) => {
    slot('alerts').innerHTML = as.map((a) => `<div class="alert ${a.level}">${a.text}</div>`).join('');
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
