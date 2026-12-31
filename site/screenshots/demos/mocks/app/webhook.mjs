import { sendReceipt } from './receipt.mjs';

// Stripe says a payment went through.
export async function paymentSucceeded(order) {
  order.status = 'paid';
  order.boxes_sent += 1; // tell the kitchen
  await sendReceipt(order);
}
