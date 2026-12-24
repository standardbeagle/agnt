import React, {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {Shop} from './shop';

// Every file in pages/ is a route: Bookings.tsx is /bookings, with a menu item.
const files = require.context('./pages', false, /\.tsx$/);
const pages = files.keys().map((file: string) => {
  const name = file.slice(2, -4);
  return {name, path: '/' + name.toLowerCase(), Page: files(file).default};
});

function App() {
  const [path, setPath] = useState(location.pathname);
  const [shop, setShop] = useState<Shop | null>(null);
  useEffect(() => { fetch('/api/shop').then((r) => r.json()).then(setShop); }, []);
  useEffect(() => {
    const back = () => setPath(location.pathname);
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, []);
  const current = pages.find((p) => p.path === path) ?? pages[0];
  const go = (e: React.MouseEvent, to: string) => { e.preventDefault(); history.pushState(null, '', to); setPath(to); };
  return (
    <div className="shell">
      <nav className="side">
        <strong><img src="/tern.svg" alt="" width="640" height="420" />Tern Cycles</strong>
        {pages.map((p) => <a key={p.path} href={p.path} className={p === current ? 'on' : ''} onClick={(e) => go(e, p.path)}>{p.name}</a>)}
      </nav>
      <div className="body">
        <header className="top"><h1>{current.name}</h1><span>Harbour shop</span></header>
        <main>{shop && <current.Page shop={shop} />}</main>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
