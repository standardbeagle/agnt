// The three berths, and the tide each one sees tonight.
const icon = {
  length: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 8h13M4 5.5 1.5 8 4 10.5M12 5.5 14.5 8 12 10.5"/></svg>',
  depth: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 3.5c2-1.6 4.3 1.6 6.5 0s4.5 1.6 6.5 0M8 6.5v7M5.5 11 8 13.5 10.5 11"/></svg>',
  power: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z"/></svg>',
};
const berths = [
  {id: 'inner-basin-6', name: 'Inner Basin 6', side: 'Finger pontoon, bow in', price: '£41', length: '11 m', depth: '1.9 m', high: 'High 21:52, 3.8 m', phase: 0.25, free: '1 night free'},
  {id: 'north-quay-14', name: 'North Quay 14', side: 'Long pontoon, port side to', price: '£34', length: '12 m', depth: '2.4 m', high: 'High 21:40, 4.1 m', phase: 0, free: '2 nights free'},
  {id: 'customs-steps-2', name: 'Customs Steps 2', side: 'Harbour wall, ladder', price: '£22', length: '10 m', depth: '2.0 m', high: 'High 21:33, 4.0 m', phase: -0.2, free: '4 nights free'},
];

const card = (b) => `<article class="berth-card" data-component="berth-card" id="${b.id}">
  <img class="berth-chart" src="art/${b.id}.png" alt="Chart showing ${b.name}">
  <div class="berth-details">
    <div class="berth-head">
      <div class="berth-title"><h2 class="berth-name">${b.name}</h2><p class="berth-side">${b.side}</p></div>
      <p class="berth-price">${b.price}</p>
    </div>
    <ul class="berth-facts">
      <li class="berth-fact">${icon.length}<span>${b.length}</span></li>
      <li class="berth-fact">${icon.depth}<span>${b.depth}</span></li>
      <li class="berth-fact">${icon.power}<span>Shore power</span></li>
    </ul>
    <div class="berth-tide">
      <div class="berth-tide-head"><span>Tide tonight</span><span>${b.high}</span></div>
      <canvas aria-label="Tide height through the night"></canvas>
    </div>
    <div class="berth-foot"><p class="berth-free">${b.free}</p><button class="berth-book" type="button">Book</button></div>
  </div>
</article>`;

document.querySelector('#berths').innerHTML = berths.map(card).join('');

function drawTide(canvas, phase) {
  const w = canvas.clientWidth, h = canvas.clientHeight, k = window.devicePixelRatio * 2;
  canvas.width = w * k; canvas.height = h * k;
  const c = canvas.getContext('2d'), css = getComputedStyle(document.documentElement);
  c.scale(k, k);
  const y = (x) => h * 0.52 - Math.cos((x / w - 0.42) * 2 * Math.PI * 1.05 + phase) * h * 0.36;
  c.beginPath(); c.moveTo(0, h);
  for (let x = 0; x <= w; x += 2) c.lineTo(x, y(x));
  c.lineTo(w, h); c.closePath();
  c.fillStyle = css.getPropertyValue('--shallows'); c.fill();
  c.beginPath();
  for (let x = 0; x <= w; x += 2) c.lineTo(x, y(x));
  c.strokeStyle = css.getPropertyValue('--ink'); c.lineWidth = 2; c.stroke();
  const now = w * 0.2;
  c.beginPath(); c.arc(now, y(now), 4.5, 0, 7); c.fillStyle = css.getPropertyValue('--note'); c.fill();
}
await document.fonts.ready;
document.querySelectorAll('.berth-tide canvas').forEach((el, i) => drawTide(el, berths[i].phase));
document.documentElement.dataset.ready = '1';
