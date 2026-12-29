import './style.css';
import { lines, total } from './cart';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const money = (n: number) => '$' + n.toFixed(2);
const coupons: Record<string, { off: number }> = { WINDY10: { off: 0.1 } };

$('items').innerHTML = lines
  .map((l) => `<li><div><b>${l.name}</b><span>${l.detail}</span></div><em>${money(l.price * l.qty)}</em></li>`)
  .join('');
$('total').textContent = money(total());

$('apply').addEventListener('click', () => {
  const coupon = coupons[$<HTMLInputElement>('code').value];
  $('total').textContent = money(total(coupon.off));
});

$('place').addEventListener('click', async () => {
  const res = await fetch('/api/checkout', { method: 'POST' });
  const body = await res.json();
  $('status').textContent = res.ok ? `Order placed, arrives ${body.eta}` : 'Something went wrong';
  $('status').className = res.ok ? 'ok' : 'bad';
  if (res.ok) Object.assign($<HTMLButtonElement>('place'), { disabled: true, textContent: 'Thank you' });
});
