// Chain & Cobble's server: takes an order, then emails the customer.
const fs = require('node:fs');
const nodemailer = require('nodemailer');

// agnt sets these two when it starts the server, so the mail goes to agnt.
const mail = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: process.env.SMTP_PORT });
const money = (n) => '£' + n.toFixed(2);
const orders = [];

const html = (o) => fs.readFileSync('emails/order.html', 'utf8')
  .replace('{{#items}}', o.items.map((i) => `<tr><td>${i.name}</td><td align="right">${money(i.price)}</td></tr>`).join('\n'))
  .replaceAll('{{name}}', o.name.split(' ')[0])
  .replaceAll('{{number}}', o.number)
  .replaceAll('{{total}}', money(o.items.reduce((t, i) => t + i.price, 0)));

module.exports = async (req) => {
  if (req.method !== 'POST' || req.path !== '/api/orders') return { status: 404, json: { error: 'not found' } };
  const order = { number: 2041 + orders.length, ...JSON.parse(req.body) };
  orders.push(order);
  await mail.sendMail({
    from: 'Chain & Cobble <orders@chainandcobble.example>',
    to: `${order.name} <${order.email}>`,
    subject: 'Your bike parts are on their way',
    html: html(order),
  });
  return { status: 201, json: { number: order.number } };
};
