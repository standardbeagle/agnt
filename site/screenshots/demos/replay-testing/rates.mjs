// A shipping-rates service on its own origin (replay-testing demo), standing in
// for a third-party API. Loopback only. Each answer waits LATENCY ms first,
// like a third-party service would.
import http from 'node:http';

const PORT = Number(process.env.PORT || 8123);
const LATENCY = 950;

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const cors = {'Access-Control-Allow-Origin': '*'};
  if (req.method === 'GET' && u.pathname === '/v1/rates') {
    setTimeout(() => {
      res.writeHead(200, {...cors, 'Content-Type': 'application/json'});
      res.end(JSON.stringify({zip: u.searchParams.get('zip'), options: [
        {id: 'ground', label: 'Ground', days: '5–7 days', price_cents: 640},
        {id: 'express', label: 'Express', days: '2 days', price_cents: 1490},
      ]}));
    }, LATENCY);
    return;
  }
  res.writeHead(404, cors);
  res.end();
}).listen(PORT, '127.0.0.1', () => console.log(`rates service on ${PORT}`));
