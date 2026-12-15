// Chain & Cobble, a made-up bike shop: one page, one order, one email.
import http from 'node:http';
import fs from 'node:fs';
import nodemailer from 'nodemailer';

const PORT = Number(process.env.PORT || 18702);
// SMTP_HOST and SMTP_PORT come from the environment, as in production.
const mail = nodemailer.createTransport({host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT), secure: false});
const money = (n) => '£' + n.toFixed(2);
const orders = [];

const email = (o) => fs.readFileSync('emails/order.html', 'utf8')
  .replace('{{#items}}', o.items.map((i) => `<tr><td>${i.name}</td><td align="right">${money(i.price)}</td></tr>`).join('\n      '))
  .replaceAll('{{name}}', o.name.split(' ')[0])
  .replaceAll('{{number}}', String(o.number))
  .replaceAll('{{total}}', money(o.items.reduce((t, i) => t + i.price, 0)));

const send = (o) => mail.sendMail({
  from: 'Chain & Cobble <orders@chainandcobble.example>', to: `${o.name} <${o.email}>`,
  subject: `Your order ${o.number} is confirmed`, html: email(o),
  text: `Your order ${o.number} is confirmed.`,
});

const files = {'/': ['public/index.html', 'text/html; charset=utf-8'], '/favicon.svg': ['public/favicon.svg', 'image/svg+xml']};
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (code, o) => { res.writeHead(code, {'Content-Type': 'application/json'}); res.end(JSON.stringify(o)); };
  try {
    if (req.method === 'POST' && url.pathname === '/api/orders') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const o = {number: 2041 + orders.length, ...JSON.parse(body)};
      orders.push(o);
      await send(o);
      return json(201, {number: o.number});
    }
    const again = url.pathname.match(/^\/api\/orders\/(\d+)\/resend$/);
    if (req.method === 'POST' && again) {
      const o = orders.find((x) => x.number === Number(again[1]));
      if (!o) return json(404, {error: 'no such order'});
      await send(o);
      return json(200, {sent: o.number});
    }
    const f = files[url.pathname];
    if (!f) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, {'Content-Type': f[1]});
    res.end(fs.readFileSync(f[0]));
  } catch (e) {
    console.error(e);
    json(500, {error: 'the order could not be placed'});
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Chain & Cobble on http://localhost:${PORT}/`));
