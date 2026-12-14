type Customer = { name: string; address?: { zip: string } };
type Order = { items: number; customer: Customer };

export function checkout(order: Order) {
  const zip = order.customer.address.zip;
  return { ok: true, eta: zip ? '2 days' : 'at pickup' };
}
