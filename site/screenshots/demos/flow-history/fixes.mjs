// The AI's four fixes, as exact edits to the working copy (app/). Each anchor
// must occur exactly once; applyFix throws otherwise, so a drifted app-src
// fails the take instead of filming a fix that did not land.
import fs from 'node:fs';
import path from 'node:path';

export const FIXES = [
  {
    id: 'n_plus_one',
    hud: ['Edit api.mjs: the order list carries each status', 'Edit app.js: OrderRow reads order.status, no per-row fetch'],
    edits: [
      ['api.mjs', 'ORDERS.map((o) => ({id: o.id, customer: o.customer, total: o.total}))',
        'ORDERS.map((o) => ({id: o.id, customer: o.customer, total: o.total, status: o.status}))'],
      ['app.js', `    const [status, setStatus] = useState(null);
    useEffect(() => {
      fetch('/api/orders/' + order.id + '/status').then((r) => r.json()).then((s) => setStatus(s.status));
    }, [order.id]);
`, `    const status = order.status;
`],
    ],
  },
  {
    id: 'duplicate',
    hud: ['Edit app.js: one shared profile request per session'],
    edits: [
      ['app.js', `  function getMe() {
    return fetch('/api/me').then((r) => r.json());
  }`, `  // One profile request per session, shared by every component.
  let mePromise = null;
  function getMe() {
    if (!mePromise) {
      const cached = sessionStorage.getItem('me');
      mePromise = cached ? Promise.resolve(JSON.parse(cached))
        : fetch('/api/me').then((r) => r.json()).then((me) => { sessionStorage.setItem('me', JSON.stringify(me)); return me; });
    }
    return mePromise;
  }`],
    ],
  },
  {
    id: 'computable',
    hud: ['Edit app.js: the cart count is the sum of the cart'],
    edits: [
      ['app.js', `  function CartSummary() {
    const [count, setCount] = useState(null);
    useEffect(() => { fetch('/api/cart/count').then((r) => r.json()).then((d) => setCount(d.count)); }, []);
    return h('div', {className: 'sum'}, count === null ? '…' : count + ' items in cart');
  }`, `  function CartSummary({items}) {
    const count = items.reduce((n, i) => n + i.qty, 0);
    return h('div', {className: 'sum'}, count + ' items in cart');
  }`],
    ],
  },
  {
    id: 'render_storm',
    hud: ['Edit app.js: memo(OrderRow), useCallback(select)', 'Edit app.js: the "updated" stamp ticks once a second, on its own'],
    edits: [
      ['app.js', 'const {createElement: h, useState, useEffect, Fragment} = React;',
        'const {createElement: h, useState, useEffect, useCallback, memo, Fragment} = React;'],
      ['app.js', '  function OrderRow({order, onSelect, selected}) {', '  const OrderRow = memo(function OrderRow({order, onSelect, selected}) {'],
      ['app.js', "onClick: onSelect},", 'onClick: () => onSelect(order.id)},'],
      ['app.js', `'Open →')));
  }`, `'Open →')));
  });`],
      ['app.js', `  function OrdersPage() {`, `  // The "updated" stamp ticks once a second, in its own component.
  function UpdatedAgo() {
    const [loadedAt] = useState(Date.now());
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
      const t = setInterval(() => setNow(Date.now()), 1000);
      return () => clearInterval(t);
    }, []);
    return h('span', {className: 'ago'}, 'updated ' + Math.round((now - loadedAt) / 1000) + ' s ago');
  }

  function OrdersPage() {`],
      ['app.js', `    const [now, setNow] = useState(Date.now());
    const [loadedAt] = useState(Date.now());
`, `    const select = useCallback((id) => setSelected(id), []);
`],
      ['app.js', `    useEffect(() => {
      const t = setInterval(() => setNow(Date.now()), 30);
      return () => clearInterval(t);
    }, []);
`, ''],
      ['app.js', "h('span', {className: 'ago'}, 'updated ' + ((now - loadedAt) / 1000).toFixed(1) + ' s ago')", 'h(UpdatedAgo)'],
      ['app.js', 'onSelect: () => setSelected(o.id)', 'onSelect: select'],
    ],
  },
];

export function applyFix(app, fix) {
  for (const [file, from, to] of fix.edits) {
    const p = path.join(app, file);
    const s = fs.readFileSync(p, 'utf8');
    const n = s.split(from).length - 1;
    if (n !== 1) throw new Error(`fix ${fix.id}: anchor occurs ${n}× in ${file}: ${from.slice(0, 60)}`);
    fs.writeFileSync(p, s.replace(from, to));
  }
}
