import type {Shop} from '../shop';

export default function BookingTable({rows}: {rows: Shop['bookings']}) {
  return (
    <table>
      <thead><tr><th>Customer</th><th>Bike</th><th>Stand</th><th>Due back</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.who}><td>{r.who}</td><td>{r.bike}</td><td>{r.stand}</td><td>{r.due}</td></tr>)}</tbody>
    </table>
  );
}
