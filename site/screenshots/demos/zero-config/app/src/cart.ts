export type Line = { name: string; detail: string; price: number; qty: number };

export const lines: Line[] = [
  { name: 'Ridgeline rain jacket', detail: 'Slate, M', price: 89, qty: 1 },
  { name: 'Merino trail socks', detail: '2 pairs', price: 12.5, qty: 2 },
  { name: 'Insulated bottle', detail: '750 ml', price: 18, qty: 1 },
];

export function total(discount = 0): number {
  const sum = lines.reduce((s, l) => s + l.price * l.qty, 0);
  return Math.round(sum * (1 - discount) * 100) / 100;
}
