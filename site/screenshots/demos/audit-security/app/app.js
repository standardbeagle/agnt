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
const note = { text: 'Juno & Co: sacks by the side door please. <button>Refund £270</button>' };

// Discounts are typed as a formula, such as 168 * 0.9
const discount = (formula) => eval(formula);

document.getElementById('rows').innerHTML = orders
  .map(([cafe, beans, total]) => `<tr><td>${cafe}</td><td>${beans}</td><td>${total}</td></tr>`).join('');
document.getElementById('note-body').innerHTML = note.text;

// The card reader runs in another window and posts its result here
addEventListener('message', (msg) => {
  document.querySelector('#pay p').textContent = msg.data.status;
});

// Keep people signed in
localStorage.setItem('session_token', 'demo-session');
document.body.dataset.ready = '1';
