import http from 'node:http';
http.createServer(async (req, res) => {
  const list = await (await fetch('http://localhost:18462/orders')).json().catch(() => []);
  res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
  res.end(`<!doctype html><title>Orders</title><h1>Orders</h1><ul>${list.map((o) => `<li>${o.item}</li>`).join('')}</ul>`);
}).listen(18463, '127.0.0.1', () => console.log('Web ready on http://localhost:18463'));
