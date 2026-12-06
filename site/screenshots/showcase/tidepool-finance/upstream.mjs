// Upstream for the Tidepool Finance showcase: the personal dashboard of an
// invented fintech. Every file under app/ is read on every request with
// Cache-Control: no-store, so an agent's source edit shows on the next reload.
// All data is fixed (one customer, one year), so every take renders the same.
//
//   /                        app/index.html (the live sources the agent edits)
//   /amazing/                app/amazing/   (the target state)
//   /__stage/<name>/         stages/<name>/ (one snapshot per story beat)
//   /api/summary             balances
//   /api/spending            this month's spending by category and merchant
//   /api/cashflow            12 months of income and spending
//   /api/transactions        recent transactions
//   /api/goals               savings goals
//   POST /__fault?path=/api/cashflow&count=1
//                            the next <count> requests to <path> fail with a
//                            REAL backend 500 (a cold warehouse query), not a
//                            chaos-injected one, so the incident pipeline sees
//                            an http_5xx it can later mark "Verified fixed".
//
// Loopback only; PORT from env, default 8064.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8064;
const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png'};

const SUMMARY = {
  holder: 'Maren Okafor', asOf: '2026-11-30',
  accounts: [
    {id: 'everyday', name: 'Everyday', kind: 'Checking', balance: 8426.19, change: 312.4},
    {id: 'reserve', name: 'Reserve', kind: 'High-yield savings · 4.1%', balance: 24610.55, change: 84.12},
    {id: 'harbor', name: 'Harbor', kind: 'Index portfolio', balance: 61872.3, change: 1290.77},
    {id: 'card', name: 'Tidepool Card', kind: 'Credit · due Dec 14', balance: -1184.62, change: -96.3},
  ],
};
SUMMARY.netWorth = Math.round(SUMMARY.accounts.reduce((a, b) => a + b.balance, 0) * 100) / 100;

const SPENDING = {
  month: 'November 2026', total: 4218.4,
  categories: [
    {name: 'Home', amount: 1850, items: [['Rent', 1650], ['Power & water', 142], ['Internet', 58]]},
    {name: 'Food', amount: 742.6, items: [['Groceries', 468.2], ['Restaurants', 221.4], ['Coffee', 53]]},
    {name: 'Getting around', amount: 388.15, items: [['Transit pass', 96], ['Bike share', 34.15], ['Car share', 258]]},
    {name: 'Health', amount: 296, items: [['Climbing gym', 89], ['Pharmacy', 47], ['Physio', 160]]},
    {name: 'Fun', amount: 541.65, items: [['Concerts', 186], ['Books', 74.65], ['Streaming', 31], ['Weekend away', 250]]},
    {name: 'Giving', amount: 400, items: [['Coastal cleanup fund', 250], ['Library', 150]]},
  ],
};

const MONTHS = ['Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'];
const INCOME = [6900, 6900, 7350, 6900, 6900, 9400, 6900, 6900, 7100, 6900, 7250, 7480];
const SPEND = [5820, 4410, 4630, 4980, 4720, 5310, 6120, 5480, 4390, 4560, 4710, 4218];
const CASHFLOW = {months: MONTHS.map((m, i) => ({month: m, income: INCOME[i], spending: SPEND[i]}))};

const TRANSACTIONS = [
  ['Nov 30', 'Saltmarsh Grocer', 'Food', -86.42], ['Nov 29', 'Paycheck · Brightwater Labs', 'Income', 3740],
  ['Nov 29', 'Kelp & Crumb Bakery', 'Food', -14.5], ['Nov 28', 'Harbor Line Transit', 'Getting around', -96],
  ['Nov 27', 'The Ledge Climbing', 'Health', -89], ['Nov 26', 'Coastal cleanup fund', 'Giving', -250],
  ['Nov 25', 'Undertow Records', 'Fun', -42], ['Nov 24', 'Moonsnail Cafe', 'Food', -6.8],
  ['Nov 23', 'Transfer to Reserve', 'Transfer', -500], ['Nov 22', 'Lantern Hall · concert', 'Fun', -96],
].map(([date, merchant, category, amount], i) => ({id: 't' + i, date, merchant, category, amount}));

const GOALS = [
  {id: 'kayak', name: 'Sea kayak', saved: 1840, target: 2400, due: 'Apr 2027', monthly: 140},
  {id: 'cushion', name: 'Six-month cushion', saved: 24610, target: 33000, due: 'Dec 2027', monthly: 700},
  {id: 'lisbon', name: 'Lisbon in spring', saved: 1260, target: 3600, due: 'May 2027', monthly: 390},
];

const faults = new Map();   // path -> remaining real 500s

const send = (res, code, type, body) => {
  res.writeHead(code, {'Content-Type': type, 'Cache-Control': 'no-store'});
  res.end(body);
};
const json = (res, v) => send(res, 200, 'application/json', JSON.stringify(v));

function serveFile(res, root, rel) {
  const file = path.resolve(root, '.' + (rel.endsWith('/') ? rel + 'index.html' : rel));
  if (!file.startsWith(root + path.sep)) return send(res, 403, 'text/plain', 'forbidden');
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) { res.writeHead(301, {Location: rel + '/'}); return res.end(); }
  if (!fs.existsSync(file)) return send(res, 404, 'text/plain', 'not found');
  send(res, 200, TYPES[path.extname(file)] || 'application/octet-stream', fs.readFileSync(file));
}

const API = {'/api/summary': SUMMARY, '/api/spending': SPENDING, '/api/cashflow': CASHFLOW, '/api/transactions': TRANSACTIONS, '/api/goals': GOALS};

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = decodeURIComponent(u.pathname);
  if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (p === '/__fault' && req.method === 'POST') {
    const target = u.searchParams.get('path') || '/api/cashflow';
    faults.set(target, Number(u.searchParams.get('count') || 1));
    return json(res, {armed: target, count: faults.get(target)});
  }
  if (API[p]) {
    const left = faults.get(p) || 0;
    if (left > 0) {
      faults.set(p, left - 1);
      return send(res, 500, 'application/json', JSON.stringify({error: 'warehouse query timed out (cold cache)'}));
    }
    // A little latency so loading states are real; fixed, not random.
    return setTimeout(() => json(res, API[p]), p === '/api/cashflow' ? 240 : 90);
  }
  const stage = p.match(/^\/__stage\/([a-z0-9-]+)(\/.*)?$/);
  if (stage) {
    if (!stage[2]) { res.writeHead(301, {Location: p + '/'}); return res.end(); }
    return serveFile(res, path.join(here, 'stages', stage[1]), stage[2]);
  }
  serveFile(res, path.join(here, 'app'), p);
}).listen(PORT, '127.0.0.1', () => console.log(`tidepool-finance upstream on http://127.0.0.1:${PORT}/`));
