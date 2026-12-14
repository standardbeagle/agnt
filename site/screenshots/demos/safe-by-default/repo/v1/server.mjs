import http from 'node:http';
http.createServer((req, res) => {
  res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
  res.end('<!DOCTYPE html><title>Weather kit</title><h1>Weather kit</h1><p>Portland · 14°C · light rain</p>');
}).listen(18372, '127.0.0.1', () => console.log('weather-kit dev server on http://127.0.0.1:18372/'));
