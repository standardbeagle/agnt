// Ledgerline — a small order desk, three real pages (/, /order, /cart), React
// without a build step. This is the "before" the AI is asked to clean up.
(function () {
  const {createElement: h, useState, useEffect, Fragment} = React;
  const money = (n) => '$' + n.toFixed(2);

  function getMe() {
    return fetch('/api/me').then((r) => r.json());
  }

  function Header() {
    const [me, setMe] = useState(null);
    useEffect(() => { getMe().then(setMe); }, []);
    const here = location.pathname;
    const link = (href, label) => h('a', {href, className: here === href ? 'on' : ''}, label);
    return h('header', {className: 'top'},
      h('div', {className: 'brand'}, h('span', {className: 'dot'}), 'Ledgerline'),
      h('nav', null, link('/', 'Orders'), link('/cart', 'Cart')),
      h('div', {className: 'who'}, me ? me.name : '…'));
  }

  function Sidebar() {
    const [me, setMe] = useState(null);
    useEffect(() => { getMe().then(setMe); }, []);
    return h('aside', {className: 'side'},
      h('div', {className: 'k'}, 'Signed in'),
      h('div', {className: 'v'}, me ? me.name : '…'),
      h('div', {className: 'k'}, 'Team'),
      h('div', {className: 'v'}, me ? me.team + ' · ' + me.role : '…'));
  }

  function OrderRow({order, onSelect, selected}) {
    const [status, setStatus] = useState(null);
    useEffect(() => {
      fetch('/api/orders/' + order.id + '/status').then((r) => r.json()).then((s) => setStatus(s.status));
    }, [order.id]);
    return h('tr', {className: selected ? 'sel' : '', onClick: onSelect},
      h('td', {className: 'id'}, '#' + order.id),
      h('td', null, order.customer),
      h('td', {className: 'num'}, money(order.total)),
      h('td', null, status ? h('span', {className: 'pill ' + status}, status) : h('span', {className: 'pill wait'}, '…')),
      h('td', {className: 'go'}, h('a', {href: '/order?id=' + order.id}, 'Open →')));
  }

  function OrdersPage() {
    const [orders, setOrders] = useState(null);
    const [selected, setSelected] = useState(null);
    const [now, setNow] = useState(Date.now());
    const [loadedAt] = useState(Date.now());
    useEffect(() => {
      fetch('/api/orders').then((r) => r.json()).then((d) => setOrders(d.orders));
    }, []);
    useEffect(() => {
      const t = setInterval(() => setNow(Date.now()), 30);
      return () => clearInterval(t);
    }, []);
    return h(Fragment, null,
      h('div', {className: 'bar'},
        h('h1', null, 'Orders'),
        h('span', {className: 'ago'}, 'updated ' + ((now - loadedAt) / 1000).toFixed(1) + ' s ago')),
      h('table', {className: 'orders'},
        h('thead', null, h('tr', null, h('th', null, 'Order'), h('th', null, 'Customer'), h('th', {className: 'num'}, 'Total'), h('th', null, 'Status'), h('th', null, ''))),
        h('tbody', null, (orders || []).map((o) =>
          h(OrderRow, {key: o.id, order: o, selected: selected === o.id, onSelect: () => setSelected(o.id)})))));
  }

  function OrderPage() {
    const id = new URLSearchParams(location.search).get('id');
    const [o, setO] = useState(null);
    useEffect(() => { fetch('/api/orders/' + id).then((r) => r.json()).then(setO); }, [id]);
    if (!o) return h('div', {className: 'bar'}, h('h1', null, 'Order #' + id));
    return h(Fragment, null,
      h('div', {className: 'bar'}, h('h1', null, 'Order #' + o.id)),
      h('dl', {className: 'card'},
        h('dt', null, 'Customer'), h('dd', null, o.customer),
        h('dt', null, 'Total'), h('dd', null, money(o.total)),
        h('dt', null, 'Status'), h('dd', null, h('span', {className: 'pill ' + o.status}, o.status))),
      h('a', {className: 'btn', href: '/cart'}, 'Restock supplies →'));
  }

  function CartSummary() {
    const [count, setCount] = useState(null);
    useEffect(() => { fetch('/api/cart/count').then((r) => r.json()).then((d) => setCount(d.count)); }, []);
    return h('div', {className: 'sum'}, count === null ? '…' : count + ' items in cart');
  }

  function CartPage() {
    const [items, setItems] = useState(null);
    useEffect(() => { fetch('/api/cart').then((r) => r.json()).then((d) => setItems(d.items)); }, []);
    return h(Fragment, null,
      h('div', {className: 'bar'}, h('h1', null, 'Supplies cart')),
      h('table', {className: 'orders'},
        h('thead', null, h('tr', null, h('th', null, 'Item'), h('th', {className: 'num'}, 'Qty'), h('th', {className: 'num'}, 'Price'))),
        h('tbody', null, (items || []).map((i) =>
          h('tr', {key: i.sku}, h('td', null, i.name), h('td', {className: 'num'}, i.qty), h('td', {className: 'num'}, money(i.price * i.qty)))))),
      items ? h(CartSummary, {items}) : null);
  }

  function App() {
    const p = location.pathname;
    const Page = p === '/cart' ? CartPage : p === '/order' ? OrderPage : OrdersPage;
    return h('div', {className: 'shell'}, h(Header), h('div', {className: 'body'}, h(Sidebar), h('main', null, h(Page))));
  }

  ReactDOMClient.createRoot(document.getElementById('root')).render(h(App));
})();
