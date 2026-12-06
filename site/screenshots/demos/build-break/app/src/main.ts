import './style.css';
import { totals, type Line } from './cart';

const lines: Line[] = [
  { name: 'Ridgeline rain jacket', detail: 'Slate · M', price: 89, qty: 1 },
  { name: 'Merino trail socks', detail: '2 pairs', price: 12.5, qty: 2 },
  { name: 'Insulated bottle', detail: '750 ml', price: 18, qty: 1 },
];

const money = (n: number) => (n < 0 ? '−$' : '$') + Math.abs(n).toFixed(2);

document.getElementById('items')!.innerHTML = lines
  .map((l) => `<li><div><b>${l.name}</b><span>${l.detail}${l.qty > 1 ? ' · ×' + l.qty : ''}</span></div><em>${money(l.price * l.qty)}</em></li>`)
  .join('');

document.getElementById('summary')!.innerHTML = totals(lines)
  .map(([k, v]) => `<div class="row${k === 'Total' ? ' total' : ''}${v < 0 ? ' save' : ''}" data-row="${k}"><dt>${k}</dt><dd>${v === 0 && k === 'Shipping' ? 'Free' : money(v)}</dd></div>`)
  .join('');
