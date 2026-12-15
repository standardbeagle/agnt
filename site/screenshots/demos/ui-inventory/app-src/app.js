// Roomkey — a small room booking app, four real pages (/, /room, /team,
// /billing), React without a build step. It looks consistent, and every
// component draws its own button. This is the "before" the AI cleans up.
(function () {
  const {createElement: h, Fragment} = React;
  const ROOMS = [
    {id: 1, name: 'Birch', seats: 4, floor: 'Floor 2', rate: 18},
    {id: 2, name: 'Cedar', seats: 8, floor: 'Floor 2', rate: 32},
    {id: 3, name: 'Maple', seats: 12, floor: 'Floor 3', rate: 46},
    {id: 4, name: 'Rowan', seats: 2, floor: 'Floor 3', rate: 12},
    {id: 5, name: 'Alder', seats: 6, floor: 'Floor 4', rate: 26},
    {id: 6, name: 'Hazel', seats: 20, floor: 'Floor 4', rate: 70},
  ];
  const PEOPLE = [['Dana Ruiz', 'Office manager'], ['Sam Okafor', 'Facilities'], ['Priya Nair', 'Finance'], ['Lena Fischer', 'Reception']];

  function BookButton() { return h('button', {className: 'book'}, 'Book'); }
  function ReserveButton() { return h('button', {className: 'reserve'}, 'Reserve this room'); }
  function HoldButton() { return h('button', {className: 'hold'}, 'Hold for an hour'); }
  function InviteButton() { return h('button', {className: 'invite'}, 'Invite someone'); }
  function RemoveButton() { return h('button', {className: 'remove'}, 'Remove'); }
  function PayButton() { return h('button', {className: 'pay'}, 'Pay invoice'); }
  function ReceiptButton() { return h('button', {className: 'receipt'}, 'Download receipt'); }

  function Header() {
    const link = (href, label) => h('a', {href, className: location.pathname === href ? 'on' : ''}, label);
    return h('header', {className: 'top'},
      h('div', {className: 'brand'}, h('span', {className: 'dot'}), 'Roomkey'),
      h('nav', null, link('/', 'Rooms'), link('/team', 'Team'), link('/billing', 'Billing')));
  }

  function RoomsPage() {
    return h(Fragment, null, h('h1', null, 'Rooms'),
      h('div', {className: 'grid'}, ROOMS.map((r) => h('article', {key: r.id, className: 'card'},
        h('a', {className: 'name', href: '/room?id=' + r.id}, r.name),
        h('p', null, r.seats + ' seats · ' + r.floor),
        h('p', {className: 'rate'}, '$' + r.rate + ' an hour'),
        h(BookButton)))));
  }

  function RoomPage() {
    const r = ROOMS.find((x) => x.id === Number(new URLSearchParams(location.search).get('id'))) || ROOMS[0];
    return h(Fragment, null, h('h1', null, r.name),
      h('article', {className: 'card wide'},
        h('p', null, r.seats + ' seats · ' + r.floor + ' · screen, whiteboard, video call'),
        h('p', {className: 'rate'}, '$' + r.rate + ' an hour'),
        h('div', {className: 'acts'}, h(ReserveButton), h(HoldButton))));
  }

  function TeamPage() {
    return h(Fragment, null, h('div', {className: 'bar'}, h('h1', null, 'Team'), h(InviteButton)),
      h('article', {className: 'card wide'}, PEOPLE.map(([name, role]) => h('div', {key: name, className: 'person'},
        h('div', null, h('b', null, name), h('p', null, role)), h(RemoveButton)))));
  }

  function BillingPage() {
    return h(Fragment, null, h('h1', null, 'Billing'),
      h('article', {className: 'card wide'},
        h('p', null, 'November · 41 bookings'), h('p', {className: 'total'}, '$1,284.00'),
        h('div', {className: 'acts'}, h(PayButton), h(ReceiptButton))));
  }

  const PAGES = {'/room': RoomPage, '/team': TeamPage, '/billing': BillingPage};
  function App() { return h(Fragment, null, h(Header), h('main', null, h(PAGES[location.pathname] || RoomsPage))); }
  ReactDOMClient.createRoot(document.getElementById('root')).render(h(App));
})();
