import {PayButton} from './PayButton.jsx';
import {ReceiptButton} from './ReceiptButton.jsx';

export function BillingPage() {
  return <>
    <h1>Billing</h1>
    <article className="card wide">
      <p>November · 41 bookings</p>
      <p className="total">$1,284.00</p>
      <div className="acts"><PayButton /><ReceiptButton /></div>
    </article>
  </>;
}
