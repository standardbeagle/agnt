// Tidewater Ferries: pick a crossing, book it.
const TRIPS = [
  {id: 'am-610', time: '6:10', vessel: 'MV Samish', cents: 6840},
  {id: 'am-740', time: '7:40', vessel: 'MV Chelan', cents: 6840},
  {id: 'am-925', time: '9:25', vessel: 'MV Samish', cents: 7420},
  {id: 'pm-1210', time: '12:10', vessel: 'MV Yakima', cents: 7420},
];
const money = (c) => '$' + (c / 100).toFixed(2);
const wide = window.matchMedia('(min-width: 601px)');
let picked = TRIPS[1];

function renderTrips() {
  const ul = document.getElementById('trips');
  ul.innerHTML = TRIPS.map((t) => `<li data-id="${t.id}" class="${t === picked ? 'on' : ''}">` +
    `<span class="t">${t.time}</span><span class="v">${t.vessel}</span><span class="p">${money(t.cents)}</span></li>`).join('');
  for (const li of ul.children) li.onclick = () => { picked = TRIPS.find((t) => t.id === li.dataset.id); render(); };
}

// The summary panel exists only on wide screens.
function renderSummary() {
  const s = document.getElementById('summary');
  if (!wide.matches) { s.hidden = true; s.innerHTML = ''; return; }
  s.hidden = false;
  s.innerHTML = `<h2>Your trip</h2><div>${picked.time} · ${picked.vessel}</div>` +
    `<div class="total" data-cents="${picked.cents}">${money(picked.cents)}</div><button type="button" id="book">Book</button>`;
  document.getElementById('book').onclick = () => book(picked.cents);
}

// On narrow screens a sticky bar carries Book instead.
function renderBar() {
  const bar = document.getElementById('mbar');
  bar.hidden = wide.matches;
  bar.querySelector('.mtrip').textContent = `${picked.time} · ${money(picked.cents)}`;
  const btn = document.getElementById('mbook');
  btn.dataset.cents = picked.cents;
  btn.onclick = () => {
    const cents = Number(document.querySelector('#summary .total').dataset.cents);
    book(cents);
  };
}

async function book(cents) {
  const r = await fetch('/api/book', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({trip: picked.id, cents})});
  const j = await r.json();
  const done = document.getElementById('done');
  done.hidden = false;
  done.textContent = r.ok ? `Booked: ${picked.time} ${picked.vessel} · ${money(j.cents)} · ${j.confirmation}` : `Booking failed: ${j.error}`;
}

function render() { renderTrips(); renderSummary(); renderBar(); }
wide.addEventListener('change', render);
render();
