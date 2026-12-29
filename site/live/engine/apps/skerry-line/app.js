const $ = (s) => document.querySelector(s);
const board = $('#board'), ticket = $('#ticket');

function boat(s) {
  const row = document.createElement('div');
  row.className = 'boat';
  const free = s.seats_left > 0;
  row.innerHTML = `<time>${s.leaves}</time><span>${s.vessel}<br><small>${free ? s.seats_left + ' seats left' : 'No seats left'}</small></span>`;
  if (free) {
    const hold = document.createElement('button');
    hold.className = 'hold';
    hold.id = 'hold-' + s.id;
    hold.textContent = 'Hold a seat';
    hold.onclick = () => book(s);
    row.append(hold);
  } else {
    row.insertAdjacentHTML('beforeend', '<span class="full">Full</span>');
  }
  return row;
}

async function show(to) {
  for (const b of document.querySelectorAll('.routes button')) b.setAttribute('aria-pressed', b.dataset.to === to);
  ticket.hidden = true;
  board.innerHTML = '<p class="quiet">Asking the harbour…</p>';
  const r = await fetch('/api/sailings?to=' + encodeURIComponent(to));
  if (!r.ok) { board.innerHTML = '<p class="quiet">The harbour isn’t answering. Try again in a minute.</p>'; return; }
  const { sailings } = await r.json();
  board.replaceChildren(...sailings.map(boat));
}

async function book(s) {
  const r = await fetch('/api/holds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sailing: s.id }) });
  if (!r.ok) { ticket.textContent = 'We couldn’t hold that seat. Nothing was booked.'; ticket.hidden = false; return; }
  const h = await r.json();
  ticket.textContent = `Seat held on the ${h.leaves} to ${h.to}. Your code is ${h.code}.`;
  ticket.hidden = false;
}

for (const b of document.querySelectorAll('.routes button')) b.onclick = () => show(b.dataset.to);
