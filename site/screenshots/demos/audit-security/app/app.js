// Payments
const PAYMENTS = { api_key: 'copperline-demo-not-a-real-key' };

const orders = [
  ['Harbour Lane Cafe', 'House blend, 12 kg', '£168'],
  ['Juno & Co', 'Guji, 6 kg', '£114'],
  ['The Print Room', 'Decaf, 4 kg', '£58'],
  ['Mill Street Bakery', 'House blend, 20 kg', '£270'],
  ['North Pier Kiosk', 'Guji, 3 kg', '£57'],
  ['Oak & Ember', 'House blend, 8 kg', '£112'],
  ['Station Books', 'Decaf, 2 kg', '£29'],
];

// Discounts are typed as a formula, such as 168 * 0.9
const discount = (formula) => eval(formula);

document.getElementById('rows').innerHTML = orders
  .map(([cafe, beans, total]) => `<tr><td>${cafe}</td><td>${beans}</td><td>${total}</td></tr>`).join('');
// One bean for every kilo, in the colour of its roast
for (const row of document.getElementById('rows').rows) {
  const [, roast, kilos] = row.cells[1].textContent.match(/^(\w+).* (\d+) kg$/);
  row.cells[1].dataset.roast = roast;
  row.cells[1].style.setProperty('--kilos', kilos);
  // The cafe's name picks the order the card reader charges
  const pick = document.createElement('button');
  pick.type = 'button';
  pick.append(row.cells[0].firstChild);
  row.cells[0].append(pick);
  row.addEventListener('click', () => choose(row));
}
function choose(row) {
  for (const r of document.getElementById('rows').rows) {
    r.className = r === row ? 'chosen' : '';
    r.querySelector('button').setAttribute('aria-pressed', r === row);
  }
  document.getElementById('pay-cafe').textContent = row.cells[0].textContent;
  document.getElementById('pay-total').textContent = row.cells[2].textContent;
}
choose(document.getElementById('rows').rows[0]);
// The latest delivery note from a customer
fetch('/api/notes').then((r) => r.json()).then((notes) => {
  const note = notes[notes.length - 1];
  document.getElementById('note-body').innerHTML = note.cafe + ': ' + note.text;
  document.body.dataset.ready = '1';
});

// The card reader runs in another window and posts its result here
addEventListener('message', (msg) => {
  document.querySelector('#pay p').textContent = msg.data.status;
});

// Keep people signed in
localStorage.setItem('session_token', 'demo-session');
