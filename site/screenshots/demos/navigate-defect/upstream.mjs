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

const usd = (n) => '$' + n.toLocaleString('en-US');

const shell = (title, active, body, script = '') => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${title} · Meterly Billing</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --bg:#eef1f5; --panel:#ffffff; --line:#e1e6ee; --txt:#14202e; --mut:#5d6b7e; --acc:#2456d6; --side:#16202e; }
  * { margin:0; box-sizing:border-box; }
  body { font:14px/1.5 Inter,'Segoe UI',Roboto,-apple-system,sans-serif; background:var(--bg); color:var(--txt); }
  header { display:flex; align-items:center; gap:18px; height:54px; padding:0 22px; background:var(--side); color:#e9eef6; }
  .brand { font-weight:700; font-size:16px; display:flex; align-items:center; gap:9px; } .brand i { width:22px; height:22px; border-radius:6px; background:linear-gradient(135deg,#3d7bff,#22b8a0); display:inline-block; }
  .brand span { color:#8fb0ff; font-weight:600; }
  .search { margin-left:auto; background:#222d3d; border:1px solid #2f3b4d; border-radius:8px; padding:6px 12px; color:#9aa8bb; font-size:13px; width:240px; }
  .avatar { width:30px; height:30px; border-radius:50%; background:#3d7bff; color:#fff; display:grid; place-items:center; font-size:12px; font-weight:700; }
  .layout { display:grid; grid-template-columns:176px 1fr; min-height:calc(100vh - 54px); }
  aside { background:var(--panel); border-right:1px solid var(--line); padding:16px 12px; }
  aside a { display:block; padding:8px 12px; border-radius:8px; color:var(--mut); text-decoration:none; margin-bottom:3px; font-weight:500; }
  aside a.on { background:#e8eefc; color:var(--acc); font-weight:600; }
  main { padding:22px 28px; min-width:0; }
  .crumb { font-size:12.5px; color:var(--mut); margin-bottom:6px; } .crumb a { color:var(--acc); text-decoration:none; }
  h1 { font-size:22px; margin-bottom:14px; display:flex; align-items:center; gap:10px; letter-spacing:-.01em; }
  .kpis { display:grid; grid-template-columns:repeat(3,1fr); gap:14px; margin-bottom:16px; }
  .kpi, .panel { background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:16px 18px; box-shadow:0 1px 2px rgba(20,32,46,.04); }
  .kpi .l { color:var(--mut); font-size:12.5px; } .kpi .n { font-size:24px; font-weight:700; margin-top:4px; font-variant-numeric:tabular-nums; }
  .panel { margin-bottom:16px; } .panel h2 { font-size:14px; margin-bottom:10px; }
  table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
  th, td { text-align:left; padding:9px 8px; border-bottom:1px solid var(--line); white-space:nowrap; }
  th { color:var(--mut); font-weight:600; font-size:11.5px; text-transform:uppercase; letter-spacing:.05em; }
  .num { text-align:right; } td a { color:var(--txt); text-decoration:none; font-weight:600; }
  .chip { font-size:11.5px; padding:2px 9px; border-radius:99px; font-weight:600; }
  .chip.paid { background:#e3f6ea; color:#17803d; } .chip.sent { background:#e6eefc; color:#2456d6; }
  .chip.overdue { background:#fde8e8; color:#c42b2b; } .chip.draft { background:#eef1f5; color:var(--mut); }
  .filters { display:flex; gap:8px; margin-bottom:12px; } .filters span { padding:4px 11px; border:1px solid var(--line); background:#fff; border-radius:99px; font-size:12.5px; color:var(--mut); }
  .filters span.on { border-color:var(--acc); color:var(--acc); font-weight:600; }
  .sheet { background:#fffdf8; border:1px solid #e7e0d2; border-radius:6px; box-shadow:0 10px 30px rgba(20,32,46,.10); padding:30px 36px 28px; max-width:760px; }
  .sheet-top { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:22px; }
  .sheet-top .from { font-weight:700; font-size:15px; display:flex; align-items:center; gap:8px; } .sheet-top .from i { width:18px; height:18px; border-radius:5px; background:linear-gradient(135deg,#3d7bff,#22b8a0); display:inline-block; }
  .sheet-top .inv { text-align:right; } .sheet-top .inv b { display:block; font-size:22px; letter-spacing:-.01em; }
  .meta { display:grid; grid-template-columns:repeat(3,1fr); gap:14px; margin-bottom:18px; }
  .meta div { color:var(--mut); font-size:12px; } .meta b { display:block; color:var(--txt); font-size:14px; }
  #items td { padding:11px 4px; } #items th { padding:8px 4px; }
  .totalbar { display:flex; justify-content:space-between; align-items:baseline; margin-top:18px; padding:14px 4px 4px; border-top:2px solid var(--txt); font-weight:700; font-size:18px; font-variant-numeric:tabular-nums; }
  .totalbar b { font-size:26px; letter-spacing:-.01em; }
  .feed div { padding:7px 0; color:var(--mut); border-bottom:1px solid var(--line); } .feed b { color:var(--txt); font-weight:600; }
</style></head><body>
<header><div class="brand"><i></i>Meterly<span>Billing</span></div><div class="search">Search invoices, customers…</div><div class="avatar">RM</div></header>
<div class="layout"><aside>
  <a href="/" class="${active === 'dash' ? 'on' : ''}">Dashboard</a><a href="/invoices" class="${active === 'inv' ? 'on' : ''}">Invoices</a>
  <a href="#">Customers</a><a href="#">Plans</a><a href="#">Reports</a><a href="#">Settings</a>
</aside><main>${body}</main></div>${script}</body></html>`;

const pages = {
  '/': async () => {
    const {invoiceTotals} = await billing();
    const t = (i) => invoiceTotals(i).total;
    const open = INVOICES.filter((i) => i.status === 'sent' || i.status === 'overdue');
    const paid = INVOICES.filter((i) => i.status === 'paid');
    return shell('Dashboard', 'dash', `
      <h1>Receivables</h1>
      <div class="kpis">
        <div class="kpi"><div class="l">Outstanding</div><div class="n">${usd(open.reduce((s, i) => s + t(i), 0))}</div></div>
        <div class="kpi"><div class="l">Overdue</div><div class="n" style="color:#f87171">1 invoice</div></div>
        <div class="kpi"><div class="l">Collected in May</div><div class="n">${usd(paid.reduce((s, i) => s + t(i), 0))}</div></div>
      </div>
      <div class="panel"><h2>Activity</h2><div class="feed">
        <div><b>Halyard Logistics</b> · INV-1042 is 9 days overdue</div>
        <div><b>Fernway Foods</b> · INV-1044 sent</div>
        <div><b>Brightwell Freight</b> · INV-1040 paid</div>
        <div><b>Saltmarsh Press</b> · INV-1045 drafted</div>
      </div></div>`);
  },
  '/invoices': async () => {
    const {invoiceTotals} = await billing();
    const rows = INVOICES.slice().reverse().map((i) => `<tr data-id="${i.id}"><td><a href="/invoices/${i.id}">${i.id}</a></td><td>${i.customer}</td><td>${i.issued}</td>
      <td><span class="chip ${i.status}">${i.status[0].toUpperCase() + i.status.slice(1)}</span></td><td class="num">${usd(invoiceTotals(i).total)}</td></tr>`).join('');
    return shell('Invoices', 'inv', `
      <div class="crumb"><a href="/">Dashboard</a> / Invoices</div>
      <h1>Invoices</h1>
      <div class="filters"><span class="on">All · 8</span><span>Open · 4</span><span>Overdue · 1</span><span>Paid · 3</span><span>Draft · 1</span></div>
      <div class="panel" id="invoice-list"><table>
        <tr><th>Invoice</th><th>Customer</th><th>Issued</th><th>Status</th><th class="num">Total</th></tr>${rows}
      </table></div>`);
  },
};

const detail = (id) => shell(id, 'inv', `
  <div class="crumb"><a href="/">Dashboard</a> / <a href="/invoices">Invoices</a> / ${id}</div>
  <div class="sheet" id="sheet">
    <div class="sheet-top"><div class="from"><i></i>Meterly, Inc.</div><div class="inv" id="title">Invoice<b>${id}</b></div></div>
    <div class="meta" id="meta"></div>
    <div id="line-items"><table id="items"></table><div class="totalbar" id="totalbar"></div></div>
  </div>`,
`<script>
fetch('/api/invoices/${id}').then(function(r){return r.json()}).then(function(inv){
  var usd = function(n){ return '$' + n.toLocaleString('en-US'); };
  document.getElementById('title').innerHTML = 'Invoice<b>' + inv.id + '</b><span class="chip ' + inv.status + '">' + inv.status[0].toUpperCase() + inv.status.slice(1) + '</span>';
  document.getElementById('meta').innerHTML = '<div>Billed to<b>' + inv.customer + '</b></div><div>Issued<b>' + inv.issued + '</b></div><div>Terms<b>Net 15</b></div>';
  document.getElementById('items').innerHTML = '<tr><th>Description</th><th class="num">Amount</th></tr>' +
    inv.items.map(function(it, i){ return '<tr id="li-' + i + '"><td>' + it.name + '</td><td class="num li">' + usd(it.amount) + '</td></tr>'; }).join('');
  document.getElementById('totalbar').innerHTML = '<span>Total due</span><b id="total">' + usd(inv.total) + '</b>';
});
</script>`);

http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  try {
    const m = p.match(/^\/api\/invoices\/(INV-\d+)$/);
    if (m) {
      const inv = INVOICES.find((i) => i.id === m[1]);
      if (!inv) { res.writeHead(404); res.end('{}'); return; }
      const {invoiceTotals} = await billing();
      const {subtotal, total} = invoiceTotals(inv);
      res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      res.end(JSON.stringify({id: inv.id, customer: inv.customer, issued: inv.issued, status: inv.status, items: inv.items, subtotal, total}));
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
