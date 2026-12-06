// Order totals for the checkout summary.
export type Line = { name: string; detail: string; price: number; qty: number };

const round = (n: number) => Math.round(n * 100) / 100;

export function totals(lines: Line[]): [string, number][] {
  const subtotal = round(lines.reduce((s, l) => s + l.price * l.qty, 0));
  const shipping = subtotal >= 50 ? 0 : 4.99;
  return [
    ['Subtotal', subtotal],
    ['Shipping', shipping],
    ['Total', round(subtotal + shipping)],
  ];
}
