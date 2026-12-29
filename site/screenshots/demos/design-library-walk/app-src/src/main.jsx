// Roomkey — a small room booking app, four real pages (/, /room, /team,
// /billing). It looks consistent, and every component draws its own button.
// This is the "before" the AI cleans up.
import {BillingPage} from './billing/BillingPage.jsx';
import {RoomPage} from './rooms/RoomPage.jsx';
import {RoomsPage} from './rooms/RoomsPage.jsx';
import {TeamPage} from './team/TeamPage.jsx';

const PAGES = {'/room': RoomPage, '/team': TeamPage, '/billing': BillingPage};

function Header() {
  const link = (href, label) => <a href={href} className={location.pathname === href ? 'on' : ''}>{label}</a>;
  return <header className="top">
    <div className="brand"><span className="dot" />Roomkey</div>
    <nav>{link('/', 'Rooms')}{link('/team', 'Team')}{link('/billing', 'Billing')}</nav>
  </header>;
}

function App() {
  const Page = PAGES[location.pathname] || RoomsPage;
  return <><Header /><main><Page /></main></>;
}
ReactDOMClient.createRoot(document.getElementById('root')).render(<App />);
