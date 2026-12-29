import {ROOMS} from './rooms.js';
import {HoldButton} from './HoldButton.jsx';
import {ReserveButton} from './ReserveButton.jsx';

export function RoomPage() {
  const r = ROOMS.find((x) => x.id === Number(new URLSearchParams(location.search).get('id'))) || ROOMS[0];
  return <>
    <h1>{r.name}</h1>
    <article className="card wide">
      <p>{r.seats} seats · {r.floor} · screen, whiteboard, video call</p>
      <p className="rate">${r.rate} an hour</p>
      <div className="acts"><ReserveButton /><HoldButton /></div>
    </article>
  </>;
}
