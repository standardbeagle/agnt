import './style.css';
import { totals, type Line } from './cart';

const lines: Line[] = [
  { name: 'Hill Pasture half wheel', detail: 'Red wax, 14 months', price: 89, qty: 1 },
  { name: 'Ash-rolled goat log', detail: '200 g', price: 12.5, qty: 2 },
  { name: 'Quince and pear paste', detail: '340 g jar', price: 18, qty: 1 },
];
const art = [
  '<path fill="#a9141f" d="M4 42a48 30 0 0 1 96 0v26H4Z"/><path fill="#d4212b" d="M4 42a48 30 0 0 1 96 0Z"/><path fill="#ffe9a6" d="M4 42h96v28H4Z"/><path fill="none" stroke="#a9141f" stroke-width="5" d="M4 42v28h96V42"/><path fill="#fffbe8" d="M34 38a18 12 0 0 1 36 0Z"/>',
  '<path fill="#6b7169" d="M22 26h58a16 22 0 0 1 0 44H22Z"/><path stroke="#4d534c" stroke-width="4" stroke-linecap="round" d="M44 34h16M52 58h20M66 42h12M40 48h8"/><ellipse cx="22" cy="48" rx="16" ry="22" fill="#6b7169"/><ellipse cx="22" cy="48" rx="12" ry="18" fill="#fffbe8"/>',
  '<path fill="#17452a" d="M28 8h48v14H28Z"/><path fill="#c4521a" d="M24 26h56a6 6 0 0 1 6 6v44a8 8 0 0 1-8 8H26a8 8 0 0 1-8-8V32a6 6 0 0 1 6-6Z"/><path fill="#fffbe8" d="M18 40h68v28H18Z"/><path fill="#d9b51a" d="M52 45c5-3 7 2 9 7 2 7-3 12-9 12s-11-5-9-12c2-5 4-10 9-7Z"/><path stroke="#17452a" stroke-width="3" d="M52 46c0-4 2-5 5-5"/>',
];

const money = (n: number) => (n < 0 ? '−$' : '$') + Math.abs(n).toFixed(2);

document.getElementById('items')!.innerHTML = lines
  .map((l, i) => `<li><svg viewBox="0 0 104 90" aria-hidden="true">${art[i]}</svg><div><b>${l.name}</b><span>${l.detail}${l.qty > 1 ? ' each, ' + l.qty + ' logs' : ''}</span></div><em>${money(l.price * l.qty)}</em></li>`)
  .join('');

document.getElementById('summary')!.innerHTML = totals(lines)
  .map(([k, v]) => `<div class="row${k === 'Total' ? ' total' : ''}${v < 0 ? ' save' : ''}" data-row="${k}"><dt>${k}</dt><dd>${v === 0 && k === 'Shipping' ? 'Free' : money(v)}</dd></div>`)
  .join('');
