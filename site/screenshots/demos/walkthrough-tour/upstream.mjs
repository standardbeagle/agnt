// Upstream for the walkthrough-tour film: "Harbor Coffee", a small order page
// the coding assistant has just built. Two views on one document: the menu at
// / and checkout at /checkout (client-side routing with history.pushState, so
// a walkthrough step can wait for the URL to change). Adding a drink updates
// the cart count; the cart button opens checkout. Everything is invented and
// fixed, with no network calls past this server. Loopback only.
//
// The header and menu markup is also published as the static snapshot of a
// public walkthrough share (publish.Board: the share's page). A board share
// accepts only sanitized markup (internal/publish/board.go): no ids, no inline
// style, no svg paths, no data-* attributes, and text in Go's html.Render form.
// So the markup here keeps to that form (class selectors only, CSS-drawn cups,
// no quotes or apostrophes in text), and one set of walkthrough steps targets
// both the live page and the snapshot.
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const PORT = Number(process.env.PORT) || 8033;

export const CSS = `:root { --bg:#f6f1ea; --ink:#2b2118; --mut:#7a6a5b; --card:#fffdf9; --line:#e6dccf; --acc:#b4532a; --acc2:#1f5c4f; }
* { margin:0; box-sizing:border-box; }
body { font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background:var(--bg); color:var(--ink); }
.top { display:flex; align-items:center; justify-content:space-between; padding:16px 130px 16px 40px; border-bottom:1px solid var(--line); background:#fffaf3; }
.logo { display:flex; align-items:center; gap:10px; font-weight:700; font-size:19px; letter-spacing:.2px; }
.mark { width:30px; height:30px; border-radius:50%; background:var(--acc2); color:#fff; display:grid; place-items:center; font-size:15px; }
.nav { display:flex; gap:22px; color:var(--mut); font-size:14px; }
.cart { display:flex; align-items:center; gap:8px; background:var(--ink); color:#fff; border:0; border-radius:999px; padding:9px 16px; font:inherit; font-size:14px; font-weight:600; cursor:pointer; }
.cart-count { background:var(--acc); border-radius:999px; min-width:22px; height:22px; display:inline-grid; place-items:center; font-size:12px; padding:0 6px; }
.wrap { max-width:1120px; margin:0 auto; padding:26px 40px 40px; }
h1 { font-size:28px; letter-spacing:-.3px; }
.sub { color:var(--mut); margin:6px 0 20px; font-size:15px; }
.menu { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:18px; }
.drink { background:var(--card); border:1px solid var(--line); border-radius:16px; padding:16px; display:flex; flex-direction:column; gap:8px; min-width:0; }
.cup { height:96px; border-radius:12px; display:grid; place-items:center; }
.mug { position:relative; width:42px; height:34px; border-radius:4px 4px 18px 18px; background:currentColor; margin-left:-8px; }
.mug::after { content:""; position:absolute; right:-13px; top:7px; width:10px; height:14px; border:4px solid currentColor; border-left:0; border-radius:0 9px 9px 0; }
.c0 { background:#f0e2d0; color:#8a5a3b; } .c1 { background:#e3ecdf; color:#5f8a4f; } .c2 { background:#e6e1f0; color:#5b5390; } .c3 { background:#f3e3df; color:#b4532a; }
.drink h2 { font-size:16px; }
.drink p { color:var(--mut); font-size:13px; line-height:1.4; min-height:36px; }
.row { display:flex; align-items:center; justify-content:space-between; margin-top:4px; }
.price { font-weight:700; }
.add { background:var(--acc); color:#fff; border:0; border-radius:10px; padding:8px 14px; font:inherit; font-size:13px; font-weight:600; cursor:pointer; }
.add.done { background:var(--acc2); }
.pickup { margin-top:20px; display:flex; gap:14px; align-items:center; background:#efe6da; border-radius:14px; padding:14px 18px; color:var(--mut); font-size:14px; }
.pickup strong { color:var(--ink); }
.checkout { display:none; grid-template-columns: 1.4fr 1fr; gap:22px; }
.panel { background:var(--card); border:1px solid var(--line); border-radius:16px; padding:20px; }
.panel h2 { font-size:17px; margin-bottom:12px; }
.line { display:flex; justify-content:space-between; padding:10px 0; border-bottom:1px dashed var(--line); font-size:15px; }
.total { display:flex; justify-content:space-between; padding-top:12px; font-weight:700; font-size:17px; }
.when { display:grid; grid-template-columns:repeat(3,1fr); gap:10px; margin:6px 0 16px; }
.when span { border:1px solid var(--line); border-radius:10px; padding:10px; text-align:center; font-size:14px; }
.when span.on { border-color:var(--acc2); background:#e5f0ec; font-weight:600; }
.place { width:100%; background:var(--acc2); color:#fff; border:0; border-radius:12px; padding:13px; font:inherit; font-weight:700; font-size:15px; cursor:pointer; }
body.at-checkout .menu-view { display:none; }
body.at-checkout .checkout { display:grid; }
`;

const drink = (n, name, desc, price, extra = '') =>
  `<article class="drink"><div class="cup c${n}"><span class="mug"></span></div><h2>${name}</h2><p>${desc}</p>` +
  `<div class="row"><span class="price">$${price}</span><button class="add${extra}" type="button">Add</button></div></article>`;

export const HEADER = `<header class="top">
<div class="logo"><span class="mark">H</span>Harbor Coffee</div>
<nav class="nav"><span>Menu</span><span>Locations</span><span>Rewards</span></nav>
<button class="cart" type="button">Cart <span class="cart-count">0</span></button>
</header>`;

export const MENU = `<section class="menu-view">
<h1>Order ahead</h1>
<p class="sub">Pick it up at Pier 4 in about ten minutes. Roasted on the waterfront.</p>
<div class="menu">
${drink(0, 'Flat white', 'Double ristretto, steamed whole milk.', '4.50', ' add-flat')}
${drink(1, 'Matcha latte', 'Ceremonial grade, oat milk.', '5.25')}
${drink(2, 'Cold brew', 'Steeped 18 hours, poured over ice.', '4.75')}
${drink(3, 'Almond croissant', 'Baked this morning, twice.', '3.95')}
</div>
<div class="pickup"><span>Pickup at <strong>Pier 4</strong> · open until 6 pm · about <strong>10 min</strong></span></div>
</section>`;

const CHECKOUT = `<section class="checkout">
<div class="panel summary"><h2>Your order</h2><div class="lines"></div><div class="total"><span>Total</span><span class="sum">$0.00</span></div></div>
<div class="panel"><h2>Pickup time</h2><div class="when"><span class="on">10 min</span><span>20 min</span><span>30 min</span></div><button class="place" type="button">Place order</button></div>
</section>`;

// The published snapshot: the menu page as it first loads.
export const SNAPSHOT = `${HEADER}
<main class="wrap">
${MENU}
</main>`;

const page = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Harbor Coffee · Order ahead</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
${CSS}</style></head><body>
${HEADER}
<main class="wrap">
${MENU}
${CHECKOUT}
</main>
<script>
  const cart = [];
  const $ = (s) => document.querySelector(s);
  const money = (n) => '$' + n.toFixed(2);
  function render() {
    $('.cart-count').textContent = cart.length;
    document.body.classList.toggle('at-checkout', location.pathname === '/checkout');
    $('.lines').innerHTML = cart.map((c) => '<div class="line"><span>' + c.name + '</span><span>' + money(c.price) + '</span></div>').join('') ||
      '<div class="line"><span>Nothing yet</span><span></span></div>';
    $('.sum').textContent = money(cart.reduce((a, c) => a + c.price, 0));
  }
  document.querySelectorAll('.add').forEach((b) => b.addEventListener('click', () => {
    const card = b.closest('.drink');
    cart.push({name: card.querySelector('h2').textContent, price: Number(card.querySelector('.price').textContent.slice(1))});
    b.textContent = 'Added'; b.classList.add('done');
    render();
  }));
  $('.cart').addEventListener('click', () => { history.pushState({}, '', '/checkout'); render(); });
  addEventListener('popstate', render);
  render();
</script>
</body></html>`;

// Run as a server only when executed directly (the segment imports the markup
// above to publish the snapshot).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  http.createServer((req, res) => {
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(page);
  }).listen(PORT, '127.0.0.1', () => console.log(`walkthrough-tour upstream on ${PORT}`));
}
