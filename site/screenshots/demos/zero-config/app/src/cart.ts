export type Line = { name: string; detail: string; price: number; qty: number };

export const lines: Line[] = [
  { name: 'Gannet diamond kite', detail: 'Ripstop, 1.8 m tall', price: 89, qty: 1 },
  { name: 'Braided flying line', detail: '2 reels, 50 m each', price: 12.5, qty: 2 },
  { name: 'Bow tail', detail: '6 m, three bows', price: 18, qty: 1 },
];

export function total(discount = 0): number {
  const sum = lines.reduce((s, l) => s + l.price * l.qty, 0);
  return Math.round(sum * (1 - discount) * 100) / 100;
}
