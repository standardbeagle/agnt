// Fernway checkout and order confirmation (replay-testing demo).
const $ = (s) => document.querySelector(s);
const money = (c) => '$' + (c / 100).toFixed(2);

async function getJSON(url, init) {
  const r = await fetch(url, init);
  if (!r.ok) {
    let why = '';
    try { why = (await r.json()).error || ''; } catch { /* not JSON */ }
    throw new Error(`${r.status}${why ? ' · ' + why : ''}`);
  }
  return r.json();
}

// The shipping price of one rate option, in cents.
function shippingCents(opt) {
  return opt.price_cents;
}

let items = [];
let options = [];

function updateTotals() {
  const picked = options.find((o) => o.id === new FormData($('#order')).get('shipping'));
  const sub = items.reduce((s, it) => s + it.qty * it.price_cents, 0);
  $('#subtotal').textContent = money(sub);
  if (!picked) return;
  const ship = shippingCents(picked);
  $('#shipping').textContent = money(ship);
  $('#total').textContent = money(sub + ship);
  $('#place').disabled = false;
}

function checkout() {
  const cart = $('#cart');
  getJSON('/api/cart').then((c) => {
    items = c.items;
    cart.innerHTML = items.map((it) => `<li><span class="qty">${it.qty}×</span><span class="name">${it.name}</span><span class="price">${money(it.qty * it.price_cents)}</span></li>`).join('');
    cart.removeAttribute('aria-busy');
    updateTotals();
  }).catch((e) => {
    cart.removeAttribute('aria-busy');
    cart.innerHTML = '';
    const b = $('#banner');
    b.textContent = `We couldn't load your cart (${e.message}).`;
    b.hidden = false;
  });

  fetch(`${window.RATES}/v1/rates?zip=97201&grams=2300`).then((r) => r.json()).then((r) => {
    options = r.options;
    $('#rates').innerHTML = options.map((o) => `<label class="rate"><input type="radio" name="shipping" value="${o.id}" data-testid="ship-${o.id}">` +
      `<span class="label">${o.label}</span><span class="days">${o.days}</span><span class="price">${money(o.price_cents)}</span></label>`).join('');
    $('#rates').removeAttribute('aria-busy');
  }).catch(() => {
    $('#rates').innerHTML = '<p class="muted">Shipping rates are unavailable.</p>';
    $('#rates').removeAttribute('aria-busy');
  });

  $('#rates').addEventListener('change', updateTotals);
  $('#order').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    $('#place').disabled = true;
    $('#place').textContent = 'Placing order…';
    const shipping = new FormData($('#order')).get('shipping');
    const total = $('#total').textContent;
    const o = await getJSON('/api/orders', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({shipping, total_cents: Math.round(parseFloat(total.slice(1)) * 100)})});
    location.href = `/orders/${o.id}`;
  });
}

function confirmation() {
  const id = location.pathname.split('/').pop();
  getJSON(`/api/orders/${id}`).then((o) => {
    $('#title').textContent = `Order #${o.id} confirmed`;
    $('#receipt').innerHTML = `<p class="eta">${o.shipping === 'express' ? 'Express · arrives in 2 days' : 'Ground · arrives in 5–7 days'}</p>` +
      `<ul class="lines">${o.items.map((it) => `<li><span class="qty">${it.qty}×</span><span class="name">${it.name}</span></li>`).join('')}</ul>` +
      `<p class="paid">Paid <b>${money(o.total_cents)}</b></p>`;
    $('#receipt').removeAttribute('aria-busy');
  });
}

if (document.getElementById('order')) checkout(); else confirmation();
