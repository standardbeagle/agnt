const $ = (s) => document.querySelector(s);
const stripe = Stripe('pk_test_quince_street');
let order, elements;

async function newOrder() {
  const r = await fetch('/api/checkout', { method: 'POST' });
  order = await r.json();
  elements = stripe.elements({ clientSecret: order.client_secret });
  elements.create('payment').mount('#card');
  $('#pay').disabled = false;
}

$('#buy').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('#pay').disabled = true;
  const { error } = await stripe.confirmPayment({ elements, redirect: 'if_required' });
  $('#said').textContent = error ? error.message : `Thank you. Order ${order.order} is paid, see you Saturday.`;
  if (error) $('#pay').disabled = false;
});

async function kitchen() {
  const list = await (await fetch('/api/orders')).json();
  const paid = list.filter((o) => o.status === 'paid').slice(0, 8);
  if (!paid.length) return;
  $('#list').replaceChildren(...paid.map((o) => {
    const tr = document.createElement('tr');
    tr.classList.toggle('over', o.boxes_sent > 1);
    for (const t of [o.order, o.status, o.boxes_sent]) tr.insertCell().textContent = t;
    return tr;
  }));
}

newOrder();
setInterval(kitchen, 1500);
