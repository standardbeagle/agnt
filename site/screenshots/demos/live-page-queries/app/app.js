// Trailhead checkout: a synthetic store page for the live-page-queries demo.
const money = (n) => '$' + n.toFixed(2);
const DELIVERY = {standard: {label: 'Standard · free', cost: 0}, express: {label: 'Express · $12', cost: 12}, pickup: {label: 'Store pickup · free', cost: 0}};
const state = {items: [], delivery: 'standard', discount: 0};

function render() {
  const sub = state.items.reduce((s, it) => s + it.price * it.qty, 0);
  const ship = DELIVERY[state.delivery].cost;
  const total = sub + ship - state.discount;
  document.getElementById('items').innerHTML = state.items.map((it) =>
    `<li><span>${it.name}${it.qty > 1 ? ' × ' + it.qty : ''}</span><span>${money(it.price * it.qty)}</span></li>`).join('');
  document.getElementById('subtotal').textContent = money(sub);
  document.getElementById('ship').textContent = ship ? money(ship) : 'Free';
  document.getElementById('total').textContent = money(total);
  document.getElementById('pay').textContent = 'Pay ' + money(total);
  document.getElementById('delivery-btn').textContent = DELIVERY[state.delivery].label;
}

// Delivery menu
const btn = document.getElementById('delivery-btn');
const menu = document.getElementById('delivery-menu');
const setOpen = (open) => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
btn.addEventListener('click', () => setOpen(menu.hidden));
menu.addEventListener('click', (e) => {
  const li = e.target.closest('li[data-v]');
  if (!li) return;
  state.delivery = li.dataset.v;
  for (const o of menu.querySelectorAll('li')) o.setAttribute('aria-selected', String(o === li));
  setOpen(false);
  render();
});
document.addEventListener('click', (e) => { if (!e.target.closest('.menu')) setOpen(false); });

// Promo codes
const promoRow = document.getElementById('promo-box');
document.getElementById('apply').addEventListener('click', async () => {
  const code = document.getElementById('promo').value.trim();
  if (!code) return;
  document.getElementById('promo-msg')?.remove();
  const res = await fetch('/api/promo', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({code})});
  const body = await res.json();
  const msg = document.createElement('p');
  msg.id = 'promo-msg';
  msg.className = 'promo-msg';
  if (res.ok) {
    state.discount = body.amount;
    msg.textContent = body.label;
    msg.style.color = '#24713d';
    render();
  } else {
    console.error('Promo rejected:', body.error);
    msg.textContent = body.error;
  }
  promoRow.append(msg);
});

fetch('/api/cart').then((r) => r.json()).then((cart) => {
  state.items = cart.items;
  render();
  document.body.dataset.ready = '1';
});
