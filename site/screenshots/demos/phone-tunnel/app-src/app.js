// Tidewater Ferries: pick a crossing, book it.
const TRIPS = [
  {id: 'am-610', time: '6:10', vessel: 'MV Samish', cents: 6840},
  {id: 'am-740', time: '7:40', vessel: 'MV Chelan', cents: 6840},
  {id: 'am-925', time: '9:25', vessel: 'MV Samish', cents: 7420},
  {id: 'pm-1210', time: '12:10', vessel: 'MV Yakima', cents: 7420},
];
const money = (c) => '$' + (c / 100).toFixed(2), CROSSING = 64;
const wide = window.matchMedia('(min-width: 601px)');
let picked = TRIPS[1], booked = null;

function renderTrips() {
  const ul = document.getElementById('trips');
  ul.innerHTML = TRIPS.map((t) => `<li data-id="${t.id}" class="${t === picked ? 'on' : ''}">` +
    `<span class="t">${t.time}</span><span class="v">${t.vessel}<small>arrives ${clock(t.time, CROSSING)}</small></span><span class="p">${money(t.cents)}</span></li>`).join('');
  for (const li of ul.children) li.onclick = () => { picked = TRIPS.find((t) => t.id === li.dataset.id); booked = null; render(); };
}

// The summary panel exists only on wide screens.
function renderSummary() {
  const s = document.getElementById('summary'); s.className = booked ? 'booked' : '';
  if (!wide.matches) { s.hidden = true; s.innerHTML = ''; return; } else s.hidden = false;
  if (booked) return showBooked(s);
  s.innerHTML = `<h2>Your trip</h2><div>${picked.time} · ${picked.vessel}</div>` +
    `<div class="total" data-cents="${picked.cents}">${money(picked.cents)}</div><button type="button" id="book">Book</button>`;
  document.getElementById('book').onclick = () => book(picked.cents);
}

// On narrow screens a sticky bar carries Book instead.
function renderBar() {
  const bar = document.getElementById('mbar');
  bar.hidden = wide.matches || !!booked;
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
  booked = r.ok ? j.confirmation : null;
  render();
  done.hidden = false;
  done.textContent = r.ok ? `Booked: ${picked.time} ${picked.vessel} · ${money(j.cents)} · ${j.confirmation}` : `Booking failed: ${j.error}`;
}

// A 12-hour clock time, some minutes later.
function clock(time, mins) {
  const [h, m] = time.split(':').map(Number), at = h * 60 + m + mins;
  return `${(Math.floor(at / 60) + 11) % 12 + 1}:${String(at % 60).padStart(2, '0')}`;
}

// The course line on the chart, with the ferry's place at each quarter of the
// crossing, the way a navigator plots fixes: a ring and the time.
function plotCourse() {
  const track = document.getElementById('track'), length = track.getTotalLength();
  document.getElementById('fixes').innerHTML = [0, 0.25, 0.5, 0.75, 1].map((part, i) => {
    const p = track.getPointAtLength(length * part), end = part === 0 || part === 1;
    const [dx, dy] = [[-46, -18], [-14, -16], [4, -14], [-58, 14], [-14, -20]][i];
    return `<circle cx="${p.x}" cy="${p.y}" r="${end ? 9 : 6}"/><text class="${end ? 'end' : ''}" x="${p.x + dx}" y="${p.y + dy}">${clock(picked.time, CROSSING * part)}</text>`;
  }).join('');
}

// Once booked, Book gives way to the reference and the boarding pass.
function showBooked(s) {
  s.innerHTML = `<h2>Booked</h2><div>${picked.time} · ${picked.vessel}, paid</div><div class="ref">${booked}</div>` +
    `<button type="button">Print boarding pass</button>`;
  s.querySelector('button').onclick = () => window.print();
}
document.getElementById('pass').onclick = () => window.print();

function render() {
  renderTrips(); renderSummary(); renderBar(); plotCourse();
  document.getElementById('done').hidden = !booked;
  document.getElementById('pass').hidden = !booked || wide.matches;
}
// Another screen size starts a new booking.
wide.addEventListener('change', () => { booked = null; render(); });
render();
