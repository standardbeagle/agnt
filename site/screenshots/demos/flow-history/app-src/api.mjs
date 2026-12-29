// Ledgerline's API (the demo's own backend). The upstream re-imports this file
// when it changes, so an edit lands without a restart.
const ORDERS = [
  {id: 1041, customer: 'Harbor Coffee', total: 412.5, status: 'packed'},
  {id: 1042, customer: 'Ferrystone Ltd', total: 1290, status: 'shipped'},
  {id: 1043, customer: 'Halyard & Co', total: 88.2, status: 'new'},
  {id: 1044, customer: 'Atlas Freight', total: 2304.75, status: 'shipped'},
  {id: 1045, customer: 'Cobalt Studio', total: 640, status: 'packed'},
  {id: 1046, customer: 'Meridian Health', total: 1875.4, status: 'new'},
  {id: 1047, customer: 'Pine Street Books', total: 152.9, status: 'shipped'},
  {id: 1048, customer: 'Quarry Outfitters', total: 978, status: 'packed'},
];
const CART = [
  {sku: 'LBL-4X6', name: 'Thermal labels 4×6 (500)', qty: 3, price: 24},
  {sku: 'TAPE-48', name: 'Packing tape 48 mm', qty: 2, price: 6.5},
  {sku: 'BOX-M', name: 'Shipping box, medium (25)', qty: 1, price: 31},
];
const ME = {name: 'Dana Ruiz', team: 'Fulfilment', role: 'Shift lead'};

// route returns [status, body, delayMs] or null.
export function route(method, url) {
  const u = new URL(url, 'http://x');
  const p = u.pathname;
  if (method !== 'GET') return null;
  if (p === '/api/me') return [200, ME, 40];
  if (p === '/api/orders') {
    const status = u.searchParams.get('status');
    const counts = {new: 0, packed: 0, shipped: 0};
    for (const o of ORDERS) counts[o.status]++;
    return [200, {counts, orders: ORDERS.map((o) => ({id: o.id, customer: o.customer, total: o.total})).filter((o) => !status || ORDERS.find((x) => x.id === o.id).status === status)}, 80];
  }
  let m = p.match(/^\/api\/orders\/(\d+)\/status$/);
  if (m) {
    const o = ORDERS.find((x) => x.id === Number(m[1]));
    return o ? [200, {id: o.id, status: o.status}, 60] : [404, {error: 'no such order'}, 10];
  }
  m = p.match(/^\/api\/orders\/(\d+)$/);
  if (m) {
    const o = ORDERS.find((x) => x.id === Number(m[1]));
    return o ? [200, o, 50] : [404, {error: 'no such order'}, 10];
  }
  if (p === '/api/cart') return [200, {items: CART}, 70];
  if (p === '/api/cart/count') return [200, {count: CART.reduce((n, i) => n + i.qty, 0)}, 45];
  return null;
}
