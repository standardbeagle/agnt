// Tidewell Ferries: an overnight crossing booked in six screens. What the
// passenger picks lives in S, in this page. There is no address for a screen,
// so a reload starts at screen 1 again.
const STEPS = ['Crossing', "Who's coming", 'Cabin and extras', 'Names', 'Review', 'Pay'];
const DAYS = [['thu', 'Thu 18 Jun'], ['fri', 'Fri 19 Jun'], ['sat', 'Sat 20 Jun'], ['sun', 'Sun 21 Jun']];
const SAILINGS = [['day', '09:15', 'Day boat, arrives 16:40'], ['night', '21:30', 'Night boat, arrives 08:00']];
const CABINS = [
  {id: 'seat', name: 'Reclining seat', hint: 'Deck 7, window rows', price: 0},
  {id: 'inside', name: 'Inside cabin', hint: 'Sleeps four', price: 64},
  {id: 'sea', name: 'Sea view cabin', hint: 'Sleeps four', price: 92},
  {id: 'suite', name: 'Captain’s suite', hint: 'Balcony, breakfast in bed', price: 180},
];
const MEALS = [
  {id: 'dinner', name: 'Buffet dinner', price: 29, min: 0},
  {id: 'kids', name: 'Kids’ dinner', price: 12, min: 0},
  {id: 'breakfast', name: 'Breakfast', price: 14},
  {id: 'lunch', name: 'Packed lunch', price: 9, min: 0},
];
const EXTRAS = [
  {id: 'wifi', name: 'Fast Wi-Fi', price: 8},
  {id: 'priority', name: 'First off the boat', price: 15},
  {id: 'charge', name: 'Charge the car', price: 22},
  {id: 'dog', name: 'Bring the dog', price: 25},
];

const S = {
  step: 1, day: '', sailing: '', adults: 1, kids: 0, by: '', plate: '',
  cabin: 'seat', deck: '8', quiet: false, wake: 420, text: false, promo: null,
  meals: {dinner: 0, kids: 0, breakfast: 0, lunch: 0}, extras: {}, fees: {},
};

const $ = (sel) => document.querySelector(sel);
const eur = (n) => (n < 0 ? '−€' : '€') + Math.abs(n);
const clock = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

// --- the fare ---------------------------------------------------------------
function fare() {
  const lines = [[`${S.adults} adult${S.adults > 1 ? 's' : ''}`, S.adults * 48]];
  if (S.kids) lines.push([`${S.kids} child${S.kids > 1 ? 'ren' : ''}`, S.kids * 24]);
  if (S.by === 'car') lines.push(['Car', 85]);
  if (S.by === 'van') lines.push(['Camper van', 130]);
  const cabin = CABINS.find((c) => c.id === S.cabin);
  if (S.step >= 3 && cabin.price) lines.push([cabin.name, cabin.price]);
  for (const m of MEALS) if (S.meals[m.id]) lines.push([`${S.meals[m.id]} × ${m.name}`.replace('-', '−'), S.meals[m.id] * m.price]);
  for (const x of EXTRAS) if (S.fees[x.id]) lines.push([x.name, S.fees[x.id]]);
  const sum = lines.reduce((n, [, v]) => n + v, 0);
  if (S.promo) lines.push([S.promo.code, -Math.round(sum * S.promo.percent / 100)]);
  return {lines, total: lines.reduce((n, [, v]) => n + v, 0)};
}

// --- changes ----------------------------------------------------------------
function changeMeal(id, by) {
  const meal = MEALS.find((m) => m.id === id);
  const next = S.meals[id] + by;
  if (next < meal.min) return;
  S.meals[id] = next;
}
function setExtra(id, on) {
  S.extras[id] = on;
  if (id === 'dog') return setDog(on);
  S.fees[id] = on ? EXTRAS.find((x) => x.id === id).price : 0;
}
// A dog pays the cleaning fee.
function setDog(on) {
  if (on) S.fees.dog = 25;
}
async function applyPromo() {
  const code = $('#promo').value.trim().toUpperCase();
  const r = await fetch('api/promo?code=' + encodeURIComponent(code)).then((x) => x.json());
  S.promo = r.percent ? {code, percent: r.percent} : null;
  $('#promo-note').textContent = r.percent ? `${r.percent}% off` : 'That code is not valid';
  update();
}

// --- the screens ------------------------------------------------------------
const pick = (name, list, on) => `<div class="picks">${list.map(([id, big, small]) =>
  `<button type="button" id="${name}-${id}" data-pick="${name}" data-value="${id}" aria-pressed="${on === id}"><b>${big}</b>${small ? `<span>${small}</span>` : ''}</button>`).join('')}</div>`;
const stepper = (kind, id, name, note) => `<div class="stepper"><span class="what">${name}${note ? `<small class="hint">${note}</small>` : ''}</span>
  <button type="button" id="${id}-minus" data-${kind}="${id}" data-by="-1" aria-label="One less: ${name}">−</button><output id="${id}-count"></output><button type="button" id="${id}-plus" data-${kind}="${id}" data-by="1" aria-label="One more: ${name}">+</button></div>`;
const toggle = (id, name, note, attr = '') => `<label class="toggle" for="${id}"><input type="checkbox" role="switch" id="${id}" ${attr}><span class="what">${name}${note ? `<small class="hint">${note}</small>` : ''}</span></label>`;
const nav = (next = 'Next') => `<nav class="move">${S.step > 1 ? '<button type="button" id="back">Back</button>' : ''}<button type="button" id="next">${next}</button></nav>`;

const SCREENS = {
  1: () => `<h1>Pick your crossing</h1><p class="lead">Skarvik to Port Ellery, one way</p>
    <h2>Day</h2>${pick('day', DAYS, S.day)}<h2>Sailing</h2>${pick('sail', SAILINGS, S.sailing)}${nav()}`,
  2: () => `<h1>Who's coming?</h1>
    <h2>Passengers</h2><div class="pair">${stepper('people', 'adults', 'Adults', '€48 each')}${stepper('people', 'kids', 'Children', '€24 each')}</div>
    <h2>Travelling</h2>${pick('by', [['foot', 'On foot'], ['car', 'By car', '€85'], ['van', 'Camper van', '€130']], S.by)}
    <div id="plate-row" class="field" hidden><label for="plate">Number plate</label><input id="plate" name="plate" autocomplete="off"></div>${nav()}`,
  3: () => `<h1>Cabin and extras</h1>
    <div class="cols"><div>
      <fieldset class="cabins"><legend>Cabin</legend>${CABINS.map((c) =>
    `<label for="cabin-${c.id}"><input type="radio" name="cabin" id="cabin-${c.id}" value="${c.id}"><span class="what">${c.name}<small class="hint">${c.hint}</small></span><b>${c.price ? eur(c.price) : 'Free'}</b></label>`).join('')}</fieldset>
      <div class="pair"><div class="field"><label for="deck">Deck</label><select id="deck" name="deck"><option value="8">Deck 8</option><option value="9">Deck 9</option><option value="10">Deck 10</option></select></div>
      ${toggle('quiet', 'Quiet side')}</div>
      <div class="field wake"><span>Wake-up call</span><input type="range" id="wake" name="wake" min="330" max="480" step="15"><output id="wake-time"></output></div>
      ${toggle('text', 'Text me if we sail late')}
    </div><div>
      <h2>Meals</h2>${MEALS.map((m) => stepper('meal', m.id, m.name, eur(m.price))).join('')}
      <h2>Extras</h2><div class="extras">${EXTRAS.map((x) => toggle(x.id, x.name, eur(x.price), 'data-extra')).join('')}</div>
    </div></div>${nav()}`,
  4: () => `<h1>Names on the tickets</h1>${Array.from({length: S.adults + S.kids}, (_, i) =>
    `<div class="field"><label for="name-${i}">Passenger ${i + 1}</label><input id="name-${i}" name="name-${i}" autocomplete="off"></div>`).join('')}${nav()}`,
  5: () => `<h1>Check your booking</h1><p class="lead">${DAYS.find(([id]) => id === S.day)[1]}, ${SAILINGS.find(([id]) => id === S.sailing)[1]}, Skarvik to Port Ellery</p>${nav('Go to payment')}`,
  6: () => '<h1>Pay</h1><div class="field"><label for="card">Card number</label><input id="card" name="card" autocomplete="off" inputmode="numeric"></div><nav class="move"><button type="button" id="back">Back</button></nav>',
};

function show(step) {
  S.step = step;
  $('#route').innerHTML = STEPS.map((s, i) => `<li${i + 1 === step ? ' aria-current="step"' : i + 1 < step ? ' class="done"' : ''}><i>${i + 1}</i><span>${s}</span></li>`).join('');
  $('#screen').innerHTML = SCREENS[step]();
  document.body.dataset.step = step;
  if (step === 2) $('#plate').value = S.plate;
  if (step === 3) {
    $('#cabin-' + S.cabin).checked = true;
    $('#deck').value = S.deck;
    for (const id of ['quiet', 'text']) $('#' + id).checked = S[id];
    for (const x of EXTRAS) $('#' + x.id).checked = !!S.extras[x.id];
    $('#wake').value = S.wake;
  }
  update();
}

// Everything that depends on S, redrawn in place.
function update() {
  const {lines, total} = fare();
  $('#fare').innerHTML = lines.map(([name, v]) => `<li><span>${name}</span><b>${eur(v)}</b></li>`).join('');
  $('#total').textContent = eur(total);
  for (const b of document.querySelectorAll('[data-pick]')) {
    b.setAttribute('aria-pressed', String(b.dataset.value === {day: S.day, sail: S.sailing, by: S.by}[b.dataset.pick]));
  }
  for (const [id, n] of Object.entries({adults: S.adults, kids: S.kids, ...(S.step === 3 ? S.meals : {})})) {
    const o = $(`#${id}-count`);
    if (o) o.textContent = String(n).replace('-', '−');
  }
  if (S.step === 2) $('#plate-row').hidden = !['car', 'van'].includes(S.by);
  if (S.step === 3) $('#wake-time').textContent = clock(S.wake);
  const next = $('#next');
  if (next) next.disabled = (S.step === 1 && !(S.day && S.sailing)) || (S.step === 2 && !(S.by && (S.by === 'foot' || S.plate.trim())));
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const {pick: what, value, people, meal, by} = b.dataset;
  if (what === 'day') S.day = value;
  if (what === 'sail') S.sailing = value;
  if (what === 'by') S.by = value;
  if (people) S[people] = Math.max(people === 'adults' ? 1 : 0, S[people] + Number(by));
  if (meal) changeMeal(meal, Number(by));
  if (b.id === 'help') {
    const open = $('#help-chat').classList.toggle('open');
    b.setAttribute('aria-expanded', String(open));
  }
  if (b.id === 'next') {
    b.disabled = true;
    await fetch('api/hold?step=' + S.step); // the harbour holds the places
    return show(S.step + 1);
  }
  if (b.id === 'back') return show(S.step - 1);
  if (b.type === 'button') update();
});
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'plate') S.plate = t.value;
  if (t.name === 'cabin') S.cabin = t.value;
  if (t.id === 'deck') S.deck = t.value;
  if (t.id === 'quiet' || t.id === 'text') S[t.id] = t.checked;
  if (t.id === 'wake') S.wake = Number(t.value);
  if ('extra' in t.dataset) setExtra(t.id, t.checked);
  update();
});
$('#promo-form').addEventListener('submit', (e) => { e.preventDefault(); applyPromo(); });

show(1);
