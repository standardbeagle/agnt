import {ROOMS} from './rooms.js';
import {BookButton} from './BookButton.jsx';

export function RoomsPage() {
  return <>
    <h1>Rooms</h1>
    <div className="grid">{ROOMS.map((r) => <article key={r.id} className="card">
      <a className="name" href={'/room?id=' + r.id}>{r.name}</a>
      <p>{r.seats} seats · {r.floor}</p>
      <p className="rate">${r.rate} an hour</p>
      <BookButton />
    </article>)}</div>
  </>;
}
