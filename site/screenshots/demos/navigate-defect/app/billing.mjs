// Invoice totals for the Meterly billing API.
export function invoiceTotals(inv) {
  const subtotal = inv.items.reduce((sum, item) => sum + item.amount, 0);
  // Usage overage is billed on top of the plan.
  const total = subtotal + inv.usage.overage;
  return {subtotal, total};
}
