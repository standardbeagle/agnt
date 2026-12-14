// The order API. It takes a moment to come up, like a real one.
import http from 'node:http';
import fs from 'node:fs';
const port = Number(process.env.PORT || 18462);
const orders = () => { try { return JSON.parse(fs.readFileSync('data/orders.json', 'utf8')); } catch { return []; } };
console.log('API: opening the database…');
setTimeout(() => {
  http.createServer((req, res) => {
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify(orders()));
  }).listen(port, '127.0.0.1', () => console.log(`API ready on http://localhost:${port}`));
}, 1500);
