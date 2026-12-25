// Relay Dispatch board: the order queue, the order drawer and driver assignment.
let ORDERS = [];
let DRIVERS = [];
let current = null;

const $ = (id) => document.getElementById(id);
const short = (name) => name.split(' ')[0] + ' ' + name.split(' ')[1][0] + '.';

function renderRows() {
  $('rows').innerHTML = ORDERS.map((o) => `
    <tr data-id="${o.id}" class="${current && o.id === current.id ? 'sel' : ''}">
      <td class="id">${o.id}</td>
      <td>${o.customer}${o.priority === 'Rush' ? ' <span class="rush">Rush</span>' : ''}</td>
      <td>${o.to.split(',')[0]}<small>from ${o.from}</small></td>
      <td><b class="z">${o.zone[0]}</b>${o.zone}</td>
      <td>${o.window}</td>
      <td><span class="pill ${o.status.split(' ')[0]}">${o.status}</span></td>
      <td class="drv">${o.driver || '—'}</td>
    </tr>`).join('');
  $('k-open').textContent = ORDERS.filter((o) => o.status === 'Unassigned').length;
}

function openOrder(o) {
  current = o;
  $('d-id').textContent = 'ORD-' + o.id;
  $('d-customer').textContent = o.customer;
  $('d-priority').textContent = o.priority;
  $('d-from').textContent = o.from;
  $('d-to').textContent = o.to;
  $('d-window').textContent = o.window;
  $('d-items').textContent = o.items;
  $('d-zone').textContent = o.zone; $('d-mark').textContent = o.zone[0];
  $('d-status').textContent = o.status; showAction();
  // Drivers working the order's zone, nearest first.
  const nearby = DRIVERS.filter((d) => d.zone === o.zone);
  $('driver-select').innerHTML = nearby.map((d) => `<option value="${d.id}">${d.name}, ${d.eta} away</option>`).join('');
  $('drawer').classList.add('open');
  renderRows();
}

function toast(html) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.innerHTML = html;
  $('toasts').appendChild(t);
  setTimeout(() => t.remove(), 6000);
}

async function assignDriver() {
  const sel = $('driver-select');
  const driverId = sel.options[sel.selectedIndex].value;
  const btn = $('assign-driver');
  btn.disabled = true;
  btn.textContent = 'Assigning…';
  try {
    const res = await fetch(`/api/orders/${current.id}/assign`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({driver: driverId}),
    });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || res.statusText);
    current.status = out.status;
    current.driver = short(out.driver);
    $('d-status').textContent = out.status;
    renderRows();
    toast(`<b>Assigned</b> ORD-${current.id} to ${out.driver}, ${out.eta} away`);
  } catch (e) {
    toast(`Could not assign: ${e.message}`);
  } finally {
    btn.disabled = false;
    showAction();
  }
}

// An order that has a driver offers a change of driver, not a first assignment.
function showAction() {
  const has = Boolean(current.driver);
  $('assign-driver').textContent = has ? 'Reassign' : 'Assign driver';
  $('assign-driver').classList.toggle('has', has);
}

$('rows').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (!tr) return;
  const o = ORDERS.find((x) => x.id === tr.dataset.id);
  location.hash = 'order=' + o.id;
  openOrder(o);
});
$('assign-driver').addEventListener('click', assignDriver);

Promise.all([fetch('data/orders.json').then((r) => r.json()), fetch('data/drivers.json').then((r) => r.json())]).then(([o, d]) => {
  ORDERS = o;
  DRIVERS = d;
  const want = (/order=(\d+)/.exec(location.hash) || [])[1] || '2481';
  openOrder(ORDERS.find((x) => x.id === want) || ORDERS[0]);
  document.body.dataset.ready = '1';
});
