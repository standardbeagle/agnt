// Billing app for navigate-defect: Dashboard → Invoices → invoice detail. The
// detail page renders from GET /api/invoices/:id, whose total comes from
// billing.mjs — which has a planted bug (usage overage is added on top of line
// items that already include it: $1,200 + $450 shows as $2,100). The server
// re-imports the working copy (out/.work/billing.mjs, seeded from
// app/billing.mjs by the segment's setup) on every request, so a source edit
// shows on the next reload. Loopback only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8023;
const work = path.join(here, 'out', '.work', 'billing.mjs');

const billing = async () => {
  const f = fs.existsSync(work) ? work : path.join(here, 'app', 'billing.mjs');
  return import(pathToFileURL(f).href + '?v=' + fs.statSync(f).mtimeMs);
};

const INVOICES = [
  {id: 'INV-1037', customer: 'Northpine Labs', issued: 'Apr 28', status: 'paid', items: [{name: 'Platform subscription — Apr', amount: 3200}], usage: {overage: 0}},
  {id: 'INV-1039', customer: 'Quarry & Vale', issued: 'May 2', status: 'paid', items: [{name: 'Starter plan — May', amount: 1180}], usage: {overage: 0}},
  {id: 'INV-1040', customer: 'Brightwell Freight', issued: 'May 5', status: 'paid', items: [{name: 'Enterprise plan — May', amount: 5400}], usage: {overage: 0}},
  {id: 'INV-1041', customer: 'Lumen Dental', issued: 'May 9', status: 'sent', items: [{name: 'Starter plan — May', amount: 960}], usage: {overage: 0}},
  {id: 'INV-1042', customer: 'Halyard Logistics', issued: 'May 12', status: 'overdue',
    items: [{name: 'Platform subscription — May', amount: 1200}, {name: 'Overage — API calls (1.8M)', amount: 450}], usage: {overage: 450}},
  {id: 'INV-1043', customer: 'Corvid Analytics', issued: 'May 14', status: 'sent', items: [{name: 'Platform subscription — May', amount: 1750}], usage: {overage: 0}},
  {id: 'INV-1044', customer: 'Fernway Foods', issued: 'May 18', status: 'sent', items: [{name: 'Starter plan — May', amount: 800}], usage: {overage: 0}},
  {id: 'INV-1045', customer: 'Saltmarsh Press', issued: 'May 21', status: 'draft', items: [{name: 'Platform subscription — Jun', amount: 2640}], usage: {overage: 0}},
];

// Net 15: due fifteen days after issue.
const dueOn = (issued) => new Date(Date.parse(issued + ', 2026 UTC') + 15 * 864e5).toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'UTC'});

const usd = (n) => '$' + n.toLocaleString('en-US');

// An amount as a register: a wheel for every digit. Its text is still $1,650.
const register = (n) => '<span class="reg">' + usd(n).replace(/[$,]/g, '<s>$&</s>').replace(/\d/g, '<i>$&</i>') + '</span>';

// Usage this month, in millions of API calls, against each plan's allowance.
const USAGE = [
  {customer: 'Halyard Logistics', used: 6.8, plan: 5},
  {customer: 'Corvid Analytics', used: 3.9, plan: 5},
  {customer: 'Lumen Dental', used: 0.7, plan: 1},
  {customer: 'Fernway Foods', used: 0.3, plan: 1},
];
// A dial from 0 to 150% of the plan over 240 degrees; past 100% is red.
const at = (share, r) => { const a = (share / 1.5 * 240 - 210) * Math.PI / 180; return `${(100 + r * Math.cos(a)).toFixed(1)} ${(100 + r * Math.sin(a)).toFixed(1)}`; };
const dial = ({customer, used, plan}) => {
  const ticks = Array.from({length: 16}, (_, i) => `<path stroke="${i > 10 ? '#a80f1b' : '#14181a'}" stroke-width="${i % 5 ? 2.5 : 5}" d="M${at(i / 10, 80)}L${at(i / 10, i % 5 ? 70 : 64)}"/>`).join('');
  const over = used > plan;
  return `<div class="dial${over ? ' over' : ''}"><svg viewBox="0 0 200 172" aria-hidden="true"><path d="M31 168A94 94 0 1 1 169 168Z" fill="#fff" stroke="#14181a" stroke-width="7" stroke-linejoin="round"/>
    <path d="M${at(1, 84)}A84 84 0 0 1 ${at(1.5, 84)}" fill="none" stroke="#a80f1b" stroke-width="7"/>${ticks}
    <path d="M${at(used / plan, 72)}L${at(used / plan, -20)}" stroke="${over ? '#a80f1b' : '#14181a'}" stroke-width="7" stroke-linecap="round"/><circle cx="100" cy="100" r="11" fill="#14181a"/>
    <text x="100" y="152" text-anchor="middle" font-size="27" font-weight="700" fill="#14181a">${used}M</text></svg><b>${customer}</b><span>${over ? `${(used - plan).toFixed(1)}M over its plan` : `of ${plan}M calls`}</span></div>`;
};

const shell = (title, active, body, script = '') => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${title} · Meterly Billing</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,">
<style>
  @font-face { font-family:"B612"; font-weight:400; font-display:swap; src:url(/b612-400.woff2) format("woff2"); }
  @font-face { font-family:"B612"; font-weight:700; font-display:swap; src:url(/b612-700.woff2) format("woff2"); }
  :root { --metal:#ccd3d4; --ink:#14181a; --mut:#454e51; --red:#a80f1b; --line:#8d989a; }
  * { margin:0; box-sizing:border-box; }
  body { font:17px/1.4 "B612",sans-serif; background:var(--metal); color:var(--ink); min-height:100vh; }
  header { display:flex; align-items:center; gap:34px; height:62px; padding:0 34px; background:var(--ink); color:#fff; }
  .brand { font-weight:700; font-size:24px; letter-spacing:-.03em; } .brand span { font-weight:400; margin-left:8px; }
  nav { display:flex; gap:26px; flex:1; } nav a { color:#d5dcdd; text-decoration:none; padding:18px 0 14px; border-bottom:4px solid transparent; }
  nav a:hover { color:#fff; border-color:#6d787b; } nav a.on { color:#fff; border-color:#ef3340; }
  a:focus-visible { outline:3px solid var(--red); outline-offset:3px; } nav a:focus-visible { outline-color:#fff; }
  .who { font-size:16px; }
  main { padding:18px 34px 12px; max-width:1280px; margin:auto; }
  h1 { font-size:34px; line-height:1.1; letter-spacing:-.04em; margin-bottom:16px; }
  h2 { font-size:22px; letter-spacing:-.03em; margin:22px 0 12px; }
  .num { text-align:right; }

  /* a register: every digit is a wheel behind a window */
  .reg { display:inline-flex; align-items:center; font-weight:700; font-variant-numeric:tabular-nums; line-height:1; vertical-align:middle; }
  .reg i { font-style:normal; display:grid; place-items:center; width:.98em; height:1.4em; margin-right:.05em; color:#fff;
    background:linear-gradient(#000 0,#3a4144 26%,#1d2224 50%,#33393c 74%,#000 100%); box-shadow:inset 0 0 0 .035em #000; }
  .reg s { text-decoration:none; padding:0 .1em 0 .05em; }

  .kpis { display:grid; grid-template-columns:auto 1fr auto; gap:0 36px; padding:22px 28px 26px; background:#f4f6f6; border:5px solid var(--ink); }
  .kpi .l { margin-bottom:10px; } .kpi .reg { font-size:46px; } .kpi:first-child .reg { font-size:86px; }
  .kpi { display:flex; flex-direction:column; justify-content:space-between; }
  .kpi .late { font-weight:700; font-size:40px; line-height:64px; letter-spacing:-.05em; color:var(--red); }
  .dials { display:grid; grid-template-columns:repeat(4,1fr); gap:18px; }
  .dial { text-align:center; } .dial svg { display:block; width:100%; max-width:200px; margin:0 auto 4px; }
  .dial b { display:block; } .dial.over span { color:var(--red); font-weight:700; }

  .crumb { margin-bottom:10px; } .crumb a { color:var(--ink); text-underline-offset:4px; }
  .filters { display:flex; gap:26px; margin-bottom:10px; } .filters span { padding-bottom:4px; } .filters .on { font-weight:700; border-bottom:4px solid var(--red); }
  table { width:100%; border-collapse:collapse; }
  th, td { text-align:left; padding:0 14px; white-space:nowrap; } th { font-weight:400; height:34px; }
  #invoice-list { background:#f4f6f6; border:5px solid var(--ink); } #invoice-list td { height:48px; border-top:1px solid var(--line); }
  #invoice-list .reg { font-size:22px; } td a { color:var(--ink); font-weight:700; text-underline-offset:4px; }
  .chip { font-weight:700; } .chip.paid { font-weight:400; } .chip.draft { font-weight:400; color:var(--mut); } .chip.overdue { background:var(--red); color:#fff; padding:4px 10px 2px; }

  .sheet { background:#fff; border:5px solid var(--ink); padding:24px 32px 26px; max-width:920px; margin:auto; }
  .sheet-top { display:flex; justify-content:space-between; align-items:flex-end; margin-bottom:18px; }
  .sheet-top .inv b { font-size:40px; line-height:1; letter-spacing:-.05em; margin:0 16px 0 12px; }
  .meta { display:grid; grid-template-columns:1.6fr 1fr 1fr auto; gap:14px; } .meta b { display:block; }
  #items { margin-top:20px; } #items th, #items td { padding:0; } #items td { height:58px; border-top:2px solid var(--ink); font-size:20px; }
  .totalbar { display:flex; justify-content:space-between; align-items:center; margin-top:18px; border-top:5px solid var(--ink); padding-top:18px; font-size:26px; font-weight:700; }
  .totalbar .reg { font-size:50px; }
  .meta .due.overdue { color:var(--red); }
  .bar { display:flex; justify-content:space-between; align-items:center; max-width:920px; margin:0 auto 14px; } .bar .crumb { margin:0; }
  .acts { display:flex; gap:12px; }
  .acts button { height:44px; padding:0 20px; border:3px solid var(--ink); border-radius:0; background:#f4f6f6; color:var(--ink); font:700 17px/1 "B612",sans-serif; cursor:pointer; }
  .acts .main { background:var(--ink); color:#fff; } .acts button:hover { background:#fff; } .acts .main:hover { background:#3a4144; }
  .acts button:disabled { background:none; color:var(--ink); cursor:default; } .acts button:focus-visible { outline:3px solid var(--red); outline-offset:3px; }
  @media print { header, .bar { display:none; } }
  @media (max-width:1000px) {
    .who { display:none; } nav { gap:20px; } nav a:nth-child(n+5) { display:none; }
    .kpis { grid-template-columns:auto auto; row-gap:22px; } .kpi:first-child { grid-column:1 / -1; }
  }
</style></head><body>
<header><div class="brand">Meterly<span>Billing</span></div><nav>
  <a href="/" class="${active === 'dash' ? 'on' : ''}">Dashboard</a><a href="/invoices" class="${active === 'inv' ? 'on' : ''}">Invoices</a>
  <a href="#">Customers</a><a href="#">Plans</a><a href="#">Reports</a><a href="#">Settings</a>
</nav><div class="who">Rosa Marsh</div></header>
<main>${body}</main>${script}</body></html>`;

const pages = {
  '/': async () => {
    const {invoiceTotals} = await billing();
    const t = (i) => invoiceTotals(i).total;
    const open = INVOICES.filter((i) => i.status === 'sent' || i.status === 'overdue');
    const paid = INVOICES.filter((i) => i.status === 'paid');
    return shell('Dashboard', 'dash', `
      <h1>Receivables</h1>
      <div class="kpis">
        <div class="kpi"><div class="l">Outstanding</div>${register(open.reduce((s, i) => s + t(i), 0))}</div>
        <div class="kpi"><div class="l">Overdue</div><div class="late">1 invoice</div></div>
        <div class="kpi"><div class="l">Collected in May</div>${register(paid.reduce((s, i) => s + t(i), 0))}</div>
      </div>
      <h2>API calls in May</h2>
      <div class="dials">${USAGE.map(dial).join('')}</div>`);
  },
  '/invoices': async () => {
    const {invoiceTotals} = await billing();
    const rows = INVOICES.slice().reverse().map((i) => `<tr data-id="${i.id}"><td><a href="/invoices/${i.id}">${i.id}</a></td><td>${i.customer}</td><td>${i.issued}</td>
      <td><span class="chip ${i.status}">${i.status[0].toUpperCase() + i.status.slice(1)}</span></td><td class="num">${register(invoiceTotals(i).total)}</td></tr>`).join('');
    return shell('Invoices', 'inv', `
      <div class="crumb"><a href="/">Dashboard</a> / Invoices</div>
      <h1>Invoices</h1>
      <div class="filters"><span class="on">All 8</span><span>Open 4</span><span>Overdue 1</span><span>Paid 3</span><span>Draft 1</span></div>
      <div id="invoice-list"><table>
        <tr><th>Invoice</th><th>Customer</th><th>Issued</th><th>Status</th><th class="num">Total</th></tr>${rows}
      </table></div>`);
  },
};

const detail = (id) => shell(id, 'inv', `
  <div class="bar"><div class="crumb"><a href="/">Dashboard</a> / <a href="/invoices">Invoices</a> / ${id}</div>
    <div class="acts"><button type="button" id="print">Print</button><button type="button" id="remind" class="main" hidden>Send reminder</button></div></div>
  <div class="sheet" id="sheet">
    <div class="sheet-top"><div class="from">Meterly, Inc.</div><div class="inv" id="title">Invoice<b>${id}</b></div></div>
    <div class="meta" id="meta"></div>
    <div id="line-items"><table id="items"></table><div class="totalbar" id="totalbar"></div></div>
  </div>`,
`<script>
fetch('/api/invoices/${id}').then(function(r){return r.json()}).then(function(inv){
  var usd = function(n){ return '$' + n.toLocaleString('en-US'); };
  document.getElementById('title').innerHTML = 'Invoice<b>' + inv.id + '</b><span class="chip ' + inv.status + '">' + inv.status[0].toUpperCase() + inv.status.slice(1) + '</span>';
  document.getElementById('meta').innerHTML = '<div>Billed to<b>' + inv.customer + '</b></div><div>Issued<b>' + inv.issued + '</b></div><div>Terms<b>Net 15</b></div><div class="due ' + inv.status + '">Due<b>' + inv.due + '</b></div>';
  document.getElementById('remind').hidden = inv.status !== 'overdue' && inv.status !== 'sent';
  document.getElementById('items').innerHTML = '<tr><th>Description</th><th class="num">Amount</th></tr>' +
    inv.items.map(function(it, i){ return '<tr id="li-' + i + '"><td>' + it.name + '</td><td class="num li">' + usd(it.amount) + '</td></tr>'; }).join('');
  document.getElementById('totalbar').innerHTML = '<span>Total due</span><b id="total" class="reg">' + usd(inv.total).replace(/[$,]/g, '<s>$&</s>').replace(/\\d/g, '<i>$&</i>') + '</b>';
});
document.getElementById('print').onclick = function(){ print(); };
document.getElementById('remind').onclick = function(){ this.disabled = true; this.textContent = 'Reminder sent'; };
</script>`);

http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  try {
    if (/^\/b612-[47]00\.woff2$/.test(p)) {
      res.writeHead(200, {'Content-Type': 'font/woff2', 'Cache-Control': 'no-store'});
      res.end(fs.readFileSync(path.join(here, 'app', p)));
      return;
    }
    const m = p.match(/^\/api\/invoices\/(INV-\d+)$/);
    if (m) {
      const inv = INVOICES.find((i) => i.id === m[1]);
      if (!inv) { res.writeHead(404); res.end('{}'); return; }
      const {invoiceTotals} = await billing();
      const {subtotal, total} = invoiceTotals(inv);
      res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      res.end(JSON.stringify({id: inv.id, customer: inv.customer, issued: inv.issued, due: dueOn(inv.issued), status: inv.status, items: inv.items, subtotal, total}));
      return;
    }
    const d = p.match(/^\/invoices\/(INV-\d+)$/);
    const html = d ? detail(d[1]) : pages[p] ? await pages[p]() : null;
    if (!html) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, {'Content-Type': 'text/html', 'Cache-Control': 'no-store'});
    res.end(html);
  } catch (e) {
    res.writeHead(500); res.end(String(e && e.stack || e));
  }
}).listen(PORT, '127.0.0.1', () => console.log(`billing upstream on http://127.0.0.1:${PORT}/`));
