// The customer's receipt, sent through Resend. RESEND_BASE_URL is the address
// Resend's own library reads too.
const RESEND = process.env.RESEND_BASE_URL || 'https://api.resend.com';

export async function sendReceipt(order) {
  const r = await fetch(RESEND + '/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer re_quince_street', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'Quince Street Bakery <orders@quincestreet.example>',
      to: [order.email],
      subject: `Your receipt for order ${order.order}`,
      html: `<div style="font-family:Georgia,serif;color:#2c1a10;background:#fffdf8;max-width:520px;margin:0 auto">
  <div style="background:#f2c230;padding:16px 24px;font-size:20px;font-weight:bold">Quince Street Bakery</div>
  <div style="padding:20px 24px;font-size:16px;line-height:1.5">
    <h1 id="thanks" style="font-size:26px;margin:0 0 12px">Thank you, ${order.name}!</h1>
    <p>We're packing your Saturday bread box. Collect it after eight.</p>
    <table style="width:100%;border-collapse:collapse;font-size:16px">
      <tr><td style="padding:8px 0;border-bottom:1px solid #dccbb2">Order ${order.order}</td><td align="right" style="border-bottom:1px solid #dccbb2">1 box</td></tr>
      <tr><td style="padding:8px 0"><b>Paid by card</b></td><td align="right"><b>$24.00</b></td></tr>
    </table>
  </div>
</div>`,
    }),
  });
  if (!r.ok) throw new Error('the receipt was not sent: ' + await r.text());
}
