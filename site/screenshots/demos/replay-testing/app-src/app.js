// Fernway checkout and order confirmation (replay-testing demo).
const $ = (s) => document.querySelector(s);
const money = (c) => '$' + (c / 100).toFixed(2);

// The picture of each thing on the shelf, by the start of its sku.
const ART = {
  MON: '<path d="M120 240Q112 190 66 166" fill="none" stroke="#0b5238" stroke-width="7"/><path d="M122 240Q130 190 178 170" fill="none" stroke="#0b5238" stroke-width="7"/><path d="M120 240Q118 180 120 132" fill="none" stroke="#0b5238" stroke-width="7"/><path d="M118 240Q96 160 56 96" fill="none" stroke="#0b5238" stroke-width="7"/><path d="M122 240Q150 160 188 92" fill="none" stroke="#0b5238" stroke-width="7"/><g transform="translate(56 100) rotate(-30) scale(0.76)"><path d="M0 2C-16-14-40-16-52-34L-22-34L-60-46C-62-56-60-64-56-72L-20-56L-52-84C-46-94-38-102-28-108L-13-78L-18-114C-12-119-6-122 0-124C6-122 12-119 18-114L13-78L28-108C38-102 46-94 52-84L20-56L56-72C60-64 62-56 60-46L22-34L52-34C40-16 16-14 0 2Z" fill="#0a6b45"/><path d="M0 0V-112M0-18L-34-30M0-18L34-30M0-44L-46-58M0-44L46-58M0-70L-34-92M0-70L34-92" fill="none" stroke="#7fd08c" stroke-width="3" stroke-linecap="round"/></g><g transform="translate(188 96) rotate(30) scale(0.76)"><path d="M0 2C-16-14-40-16-52-34L-22-34L-60-46C-62-56-60-64-56-72L-20-56L-52-84C-46-94-38-102-28-108L-13-78L-18-114C-12-119-6-122 0-124C6-122 12-119 18-114L13-78L28-108C38-102 46-94 52-84L20-56L56-72C60-64 62-56 60-46L22-34L52-34C40-16 16-14 0 2Z" fill="#0a6b45"/><path d="M0 0V-112M0-18L-34-30M0-18L34-30M0-44L-46-58M0-44L46-58M0-70L-34-92M0-70L34-92" fill="none" stroke="#7fd08c" stroke-width="3" stroke-linecap="round"/></g><g transform="translate(120 136) rotate(2) scale(1.04)"><path d="M0 2C-16-14-40-16-52-34L-22-34L-60-46C-62-56-60-64-56-72L-20-56L-52-84C-46-94-38-102-28-108L-13-78L-18-114C-12-119-6-122 0-124C6-122 12-119 18-114L13-78L28-108C38-102 46-94 52-84L20-56L56-72C60-64 62-56 60-46L22-34L52-34C40-16 16-14 0 2Z" fill="#0b5238"/><path d="M0 0V-112M0-18L-34-30M0-18L34-30M0-44L-46-58M0-44L46-58M0-70L-34-92M0-70L34-92" fill="none" stroke="#7fd08c" stroke-width="3" stroke-linecap="round"/></g><g transform="translate(64 170) rotate(-62) scale(0.56)"><path d="M0 2C-16-14-40-16-52-34L-22-34L-60-46C-62-56-60-64-56-72L-20-56L-52-84C-46-94-38-102-28-108L-13-78L-18-114C-12-119-6-122 0-124C6-122 12-119 18-114L13-78L28-108C38-102 46-94 52-84L20-56L56-72C60-64 62-56 60-46L22-34L52-34C40-16 16-14 0 2Z" fill="#128a55"/><path d="M0 0V-112M0-18L-34-30M0-18L34-30M0-44L-46-58M0-44L46-58M0-70L-34-92M0-70L34-92" fill="none" stroke="#c2f0b0" stroke-width="3" stroke-linecap="round"/></g><g transform="translate(180 172) rotate(62) scale(0.56)"><path d="M0 2C-16-14-40-16-52-34L-22-34L-60-46C-62-56-60-64-56-72L-20-56L-52-84C-46-94-38-102-28-108L-13-78L-18-114C-12-119-6-122 0-124C6-122 12-119 18-114L13-78L28-108C38-102 46-94 52-84L20-56L56-72C60-64 62-56 60-46L22-34L52-34C40-16 16-14 0 2Z" fill="#128a55"/><path d="M0 0V-112M0-18L-34-30M0-18L34-30M0-44L-46-58M0-44L46-58M0-70L-34-92M0-70L34-92" fill="none" stroke="#c2f0b0" stroke-width="3" stroke-linecap="round"/></g><path fill="#ffffff" d="M74 246H166L153 318H87Z"/><path fill="#f3e4cf" d="M68 234h105v18h-105Z"/>',
  SNK: '<g transform="translate(66 318) scale(1)"><g transform="translate(-22 -66) rotate(-15)"><path fill="#ffe14d" d="M-9 0C-15 -51 -14 -102 0 -128C14 -102 15 -51 9 0Z"/><path fill="#0b5238" d="M-4 0C-9 -51 -8 -96 0 -119C8 -96 9 -51 4 0Z"/><path fill="none" stroke="#5cb574" stroke-width="3.500" d="M-6 -20l6 7 6-7M-6 -38l6 7 6-7M-6 -56l6 7 6-7M-6 -74l6 7 6-7M-5 -90l5 7 5-7"/></g><g transform="translate(24 -66) rotate(16)"><path fill="#ffe14d" d="M-9 0C-15 -47 -14 -94 0 -118C14 -94 15 -47 9 0Z"/><path fill="#0b5238" d="M-4 0C-9 -47 -8 -88 0 -110C8 -88 9 -47 4 0Z"/><path fill="none" stroke="#5cb574" stroke-width="3.500" d="M-6 -19l6 7 6-7M-6 -35l6 7 6-7M-6 -52l6 7 6-7M-6 -68l6 7 6-7M-5 -83l5 7 5-7"/></g><g transform="translate(0 -64) rotate(-2)"><path fill="#ffe14d" d="M-10 0C-17 -69 -15 -138 0 -172C15 -138 17 -69 10 0Z"/><path fill="#0b5238" d="M-5 0C-10 -69 -8 -129 0 -160C8 -129 10 -69 5 0Z"/><path fill="none" stroke="#5cb574" stroke-width="3.500" d="M-7 -28l7 7 7-7M-7 -52l7 7 7-7M-7 -76l7 7 7-7M-7 -100l7 7 7-7M-6 -120l6 7 6-7"/></g><path fill="#6a3fc4" d="M-41 -60H41L30 0H-30Z"/><path fill="#8a63dd" d="M-47 -71h93v17h-93Z"/></g><g transform="translate(178 318) scale(0.86)"><g transform="translate(-22 -66) rotate(-15)"><path fill="#ffe14d" d="M-9 0C-15 -51 -14 -102 0 -128C14 -102 15 -51 9 0Z"/><path fill="#0b5238" d="M-4 0C-9 -51 -8 -96 0 -119C8 -96 9 -51 4 0Z"/><path fill="none" stroke="#5cb574" stroke-width="3.500" d="M-6 -20l6 7 6-7M-6 -38l6 7 6-7M-6 -56l6 7 6-7M-6 -74l6 7 6-7M-5 -90l5 7 5-7"/></g><g transform="translate(24 -66) rotate(16)"><path fill="#ffe14d" d="M-9 0C-15 -47 -14 -94 0 -118C14 -94 15 -47 9 0Z"/><path fill="#0b5238" d="M-4 0C-9 -47 -8 -88 0 -110C8 -88 9 -47 4 0Z"/><path fill="none" stroke="#5cb574" stroke-width="3.500" d="M-6 -19l6 7 6-7M-6 -35l6 7 6-7M-6 -52l6 7 6-7M-6 -68l6 7 6-7M-5 -83l5 7 5-7"/></g><g transform="translate(0 -64) rotate(-2)"><path fill="#ffe14d" d="M-10 0C-17 -69 -15 -138 0 -172C15 -138 17 -69 10 0Z"/><path fill="#0b5238" d="M-5 0C-10 -69 -8 -129 0 -160C8 -129 10 -69 5 0Z"/><path fill="none" stroke="#5cb574" stroke-width="3.500" d="M-7 -28l7 7 7-7M-7 -52l7 7 7-7M-7 -76l7 7 7-7M-7 -100l7 7 7-7M-6 -120l6 7 6-7"/></g><path fill="#6a3fc4" d="M-41 -60H41L30 0H-30Z"/><path fill="#8a63dd" d="M-47 -71h93v17h-93Z"/></g>',
  POT: '<path fill="#b7401f" d="M45 194H195L174 318H66Z"/><path fill="#cf5630" d="M35 170h171v30h-171Z"/><path fill="#9a3115" d="M50 200l4 12h132l4-12Z"/>',
};
const picture = (it) => `<svg viewBox="0 0 240 318" preserveAspectRatio="xMidYMax" aria-hidden="true">${ART[it.sku.slice(0, 3)] || ''}</svg>`;

async function getJSON(url, init) {
  const r = await fetch(url, init);
  if (!r.ok) {
    let why = '';
    try { why = (await r.json()).error || ''; } catch { /* not JSON */ }
    throw new Error(`${r.status}${why ? ': ' + why : ''}`);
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
    cart.innerHTML = items.map((it) => `<li>${picture(it)}<span class="name">${it.name}</span><span class="qty">${it.qty}×</span><span class="price">${money(it.qty * it.price_cents)}</span></li>`).join('');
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
    const sub = o.items.reduce((s, it) => s + it.qty * it.price_cents, 0);
    const rows = [...o.items.map((it) => [`${it.qty}× ${it.name}`, it.qty * it.price_cents]),
      [o.shipping === 'express' ? 'Express shipping' : 'Ground shipping', o.total_cents - sub]];
    $('#receipt').innerHTML = `<p class="eta">${o.shipping === 'express' ? 'Express, arrives in 2 days' : 'Ground, arrives in 5–7 days'}</p>` +
      `<ul class="lines">${o.items.map((it) => `<li>${picture(it)}<span class="name">${it.name}</span><span class="qty">${it.qty}×</span></li>`).join('')}</ul>` +
      `<div class="slip"><h2>Receipt</h2><dl>${rows.map(([k, c]) => `<dt>${k}</dt><dd>${money(c)}</dd>`).join('')}</dl>` +
      `<p class="grand">Paid <b>${money(o.total_cents)}</b></p>` +
      `<p class="due">Delivery to 97201<b>${o.arrives}</b></p></div>`;
    $('#receipt').removeAttribute('aria-busy');
  });
}

if (document.getElementById('order')) checkout(); else confirmation();
