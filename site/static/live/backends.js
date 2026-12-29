// The sample apps' back ends. The same data as site/screenshots/showcase, in
// the browser: a request the engine cannot serve from the app's files comes here.
'use strict';
const ok = (v) => ({ status: 200, body: JSON.stringify(v) });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const backends = {
  // Kestrel Grid's console. Telemetry and events are pure functions of the tick.
  'pulse-ops': (() => {
    const hash = (n) => { let x = (n | 0) ^ 0x9e3779b9; x = Math.imul(x ^ (x >>> 16), 0x85ebca6b); x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35); return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };
    const noise = (t, s) => { const i = Math.floor(t), f = t - i, a = hash(i * 131 + s), b = hash((i + 1) * 131 + s); return a + (b - a) * (f * f * (3 - 2 * f)); };

    const SITES = [
      {id: 'HRN', name: 'Harrow North', kind: 'solar', x: 120, y: 92},
      {id: 'BLK', name: 'Blackwater', kind: 'storage', x: 300, y: 60},
      {id: 'FEN', name: 'Fenwick Yard', kind: 'substation', x: 470, y: 120},
      {id: 'OSP', name: 'Osprey Ridge', kind: 'wind', x: 640, y: 70},
      {id: 'CAL', name: 'Calder Mill', kind: 'substation', x: 210, y: 230},
      {id: 'MER', name: 'Mere Point', kind: 'storage', x: 400, y: 260},
      {id: 'TOR', name: 'Tor Hollow', kind: 'solar', x: 590, y: 225},
      {id: 'WYN', name: 'Wynd Quay', kind: 'wind', x: 740, y: 190},
      {id: 'ASH', name: 'Ashby Cross', kind: 'substation', x: 330, y: 160},
    ];
    const LINKS = [['HRN', 'BLK'], ['BLK', 'FEN'], ['FEN', 'OSP'], ['HRN', 'CAL'], ['CAL', 'ASH'], ['ASH', 'BLK'], ['ASH', 'FEN'],
      ['ASH', 'MER'], ['MER', 'TOR'], ['TOR', 'FEN'], ['TOR', 'WYN'], ['OSP', 'WYN'], ['CAL', 'MER']];

    const sample = (t) => ({
      tick: t,
      load: +(412 + 38 * Math.sin(t / 23) + 14 * Math.sin(t / 7.3) + 22 * (noise(t / 3, 1) - 0.5)).toFixed(1),
      freq: +(50 + 0.042 * Math.sin(t / 11) + 0.03 * (noise(t / 2, 2) - 0.5) - (t % 120 >= 2 && t % 120 < 9 ? 0.06 : 0)).toFixed(3),
      latency: Math.round(38 + 10 * noise(t / 4, 3) + (t % 120 >= 2 && t % 120 < 9 ? 46 : 0)),
      renew: +(61 + 9 * Math.sin(t / 37) + 4 * (noise(t / 5, 4) - 0.5)).toFixed(1),
    });
    const siteState = (t) => SITES.map((s, i) => {
      const v = noise(t / 9, 10 + i);
      const degraded = (s.id === 'TOR' && t % 120 >= 3 && t % 120 < 30);
      return {id: s.id, load: Math.round(30 + 60 * v), status: degraded ? 'degraded' : 'ok'};
    });

    const EVT = [
      ['info', 'Dispatch', 'Battery dispatch scheduled at {s}'], ['ok', 'Telemetry', '{s} heartbeat restored'],
      ['warn', 'Frequency', 'Frequency dip 49.94 Hz near {s}'], ['info', 'Market', 'Day-ahead price accepted for {s}'],
      ['ok', 'Maintenance', 'Inverter firmware verified at {s}'], ['warn', 'Thermal', 'Transformer oil temp high at {s}'],
      ['info', 'Forecast', 'Wind forecast revised for {s}'], ['crit', 'Protection', 'Breaker trip on feeder 4 at {s}'],
    ];
    const eventAt = (k) => {
      const e = EVT[Math.floor(hash(k * 7 + 5) * EVT.length)];
      const s = SITES[Math.floor(hash(k * 13 + 1) * SITES.length)];
      return {id: k, tick: k * 4 - 56, level: e[0], kind: e[1], text: e[2].replace('{s}', s.name), site: s.id};
    };
    const events = (t) => { const out = []; for (let k = Math.floor((t + 56) / 4); k >= 0 && out.length < 14; k--) out.push(eventAt(k)); return out; };
    const incidents = (t) => [
      {id: 'INC-2207', sev: 'high', title: 'Feeder 4 breaker trip', site: 'Tor Hollow', age: '4m', owner: 'R. Okafor'},
      {id: 'INC-2206', sev: 'med', title: 'Transformer oil temperature', site: 'Fenwick Yard', age: '19m', owner: 'J. Varga'},
      {id: 'INC-2203', sev: 'low', title: 'Telemetry gap on WYN-02', site: 'Wynd Quay', age: '1h', owner: 'unassigned'},
    ].slice(0, t < 40 ? 2 : 3);
    return (p, q) => {
      const t = Math.max(0, Math.floor(Number(q.get('tick')) || 0));
      switch (p) {
        case '/api/topology': return ok({ sites: SITES, links: LINKS });
        case '/api/telemetry': return ok({ ...sample(t), sites: siteState(t),
          history: q.get('hist') ? Array.from({ length: 90 }, (_, i) => sample(t - 89 + i)) : undefined });
        case '/api/events': return ok({ events: events(t) });
        case '/api/incidents': return ok({ incidents: incidents(t) });
      }
    };
  })(),
  // Tidepool's dashboard. The first few cash flow queries can be made to time out.
  'tidepool-finance': (() => {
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
    const API = { '/api/summary': SUMMARY, '/api/spending': SPENDING, '/api/cashflow': CASHFLOW, '/api/transactions': TRANSACTIONS, '/api/goals': GOALS };
    let failing = 0;
    return async (p, q) => {
      if (p === '/__fault') { failing = Number(q.get('count')); return ok({ failing }); }
      if (!API[p]) return undefined;
      if (p === '/api/cashflow' && failing > 0) {
        failing--;
        return { status: 500, body: JSON.stringify({ error: 'warehouse query timed out (cold cache)' }) };
      }
      await wait(p === '/api/cashflow' ? 240 : 90);
      return ok(API[p]);
    };
  })(),
  'lumen-studio': (() => {
    const CATALOG = {
      product: 'Fold One',
      base: 289,
      finishes: [
        {id: 'graphite', name: 'Graphite', hex: '#2b2a28', metal: '#3a3835'},
        {id: 'bone', name: 'Bone', hex: '#e8e0d2', metal: '#cfc6b6'},
        {id: 'brass', name: 'Brass', hex: '#c9964f', metal: '#a87a3a', add: 40},
        {id: 'sage', name: 'Sage', hex: '#8e9a84', metal: '#76826c'},
        {id: 'oxide', name: 'Oxide', hex: '#a4553a', metal: '#86432c', add: 20},
      ],
      shades: [{id: 'dome', name: 'Dome'}, {id: 'cone', name: 'Cone', add: 15}, {id: 'drum', name: 'Drum', add: 25}],
      arms: [{id: 'short', name: 'Short', cm: 38}, {id: 'long', name: 'Long', cm: 52, add: 30}],
      light: {min: 2200, max: 5000, step: 100, default: 2700},
      tiers: [
        {id: 'one', name: 'Fold One', price: 289, blurb: 'One lamp, one shade, the 2200-5000K light engine.', items: ['Choice of finish', 'Dome shade', 'Short arm', '2-year warranty']},
        {id: 'pro', name: 'Fold Pro', price: 389, blurb: 'Every joint, every shade, app-tuned light.', items: ['All three shades', 'Long arm', 'Circadian schedule', '5-year warranty'], featured: true},
        {id: 'studio', name: 'Studio Kit', price: 689, blurb: 'Two lamps and a desk clamp for a shared bench.', items: ['Two Fold Pro lamps', 'Steel desk clamp', 'Sync between lamps', '5-year warranty']},
      ],
    };
    return (p) => (p === '/api/catalog' ? ok(CATALOG) : undefined);
  })(),
};

// serverOf runs an app's own server.js, which the visitor can read and edit.
// It gets the few things a Node server of its size would import. An edit to
// server.js restarts it, as a dev server's watcher would.
let running = {};
function serverOf(files, env) {
  const source = files['server.js'];
  if (running.source === source) { running.files = files; return running.serve; }
  const me = { source, files };
  const { fetch: http, mail } = self.agntLiveNet;
  const libs = {
    'node:fs': { readFileSync(name) { if (!(name in me.files)) throw new Error('no such file: ' + name); return me.files[name]; } },
    nodemailer: { createTransport: ({ host, port }) => ({ sendMail: (m = null) => mail(String(host), String(port), m) }) },
  };
  const fetch = async (url, { method = 'GET', headers = {}, body = '' } = {}) => {
    const r = await http(method, String(url), body instanceof URLSearchParams ? { 'Content-Type': 'application/x-www-form-urlencoded', ...headers } : headers, String(body));
    return { ok: r.status < 400, status: r.status, text: async () => r.body, json: async () => JSON.parse(r.body) };
  };
  const mod = {};
  new Function('module', 'require', 'process', 'fetch', source)(mod, (n) => { if (!libs[n]) throw new Error('this demo has no module ' + n); return libs[n]; }, { env }, fetch);
  if (typeof mod.exports !== 'function') throw new Error('server.js exports no handler');
  me.serve = mod.exports;
  running = me;
  return me.serve;
}

self.agntLiveBackend = async (app, req, files, env) => {
  const u = new URL(req.url, 'http://app');
  if (files['server.js']) {
    try {
      const r = await serverOf(files, env)({ ...req, path: u.pathname, query: u.searchParams });
      return r && { status: r.status, body: JSON.stringify(r.json) };
    } catch (e) {
      console.error('server.js: ' + (e && e.message || e));
      return { status: 500, body: JSON.stringify({ error: 'the server hit an error' }) };
    }
  }
  return (backends[app] && await backends[app](u.pathname, u.searchParams)) || null;
};
