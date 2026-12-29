// The by-hand part's desk: six copies of the booking app side by side. The
// first fills the picture until desk.grid(); then every copy is walked to
// screen 3 again and again by a small hand of its own. The hands press where a
// real pointer would land (the element on top at that point), so a covered box
// stays dead here for the same reason it is dead for a person. Every number is
// a count of what happened: clicks made, arrivals at screen 3.
const {tries} = await fetch('/tries').then((r) => r.json());
const desk = document.getElementById('desk');
const W = desk.offsetWidth, H = desk.offsetHeight;
const COLS = 3, GAP = 18, PAD = 22, TOP = 86, CAP = 32;
const w = (W - 2 * PAD - (COLS - 1) * GAP) / COLS, k = w / W, h = H * k;
const place = (i) => ({x: PAD + (i % COLS) * (w + GAP), y: TOP + Math.floor(i / COLS) * (h + CAP + 14)});

const count = {trips: 0, clicks: 0, dead: 0, alive: 0};
const tally = () => { for (const id of ['trips', 'clicks']) document.getElementById(id).textContent = count[id]; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let running = false, startedAt = 0;
// The hands start brisk and get faster, as a fast-forwarded tape does.
const pace = () => Math.max(45, 190 - (performance.now() - startedAt) / 40);

const benches = tries.map((t, i) => {
  const el = document.createElement('div');
  el.className = i ? 'bench copy' : 'bench';
  el.style.cssText = `width:${W}px;height:${H}px`;
  el.innerHTML = `<iframe name="bench-${i}" title="${t.name}" width="${W}" height="${H}"></iframe>
    <svg class="hand" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 2l14 11-6.5 1L16 21l-3 1.3-3.5-7L5 19z" fill="#111" stroke="#fff" stroke-width="1.6"/></svg>`;
  const {x, y} = place(i);
  el.style.transform = i ? `translate(${x}px,${y + CAP}px) scale(${k})` : 'none';
  const cap = document.createElement('div');
  cap.className = 'cap';
  cap.style.cssText = `left:${x}px;top:${y}px;width:${w}px`;
  cap.innerHTML = `<span>${t.name}</span><em>Still dead</em>`;
  desk.append(el, cap);
  return {i, el, cap, path: t.path, frame: el.querySelector('iframe'), hand: el.querySelector('.hand')};
});
const load = (b) => new Promise((done) => {
  b.frame.onload = () => done();
  b.frame.src = `/try/${b.i}/?` + count.trips + '-' + performance.now();
});

const until = async (fn) => { while (!fn()) { if (!running) return false; await wait(16); } return true; };
// press moves the hand to an element's middle and clicks what is on top there.
async function press(b, sel) {
  const doc = b.frame.contentDocument;
  if (!await until(() => { const e = doc.querySelector(sel); return e && !e.disabled && e.offsetWidth; })) return null;
  const r = doc.querySelector(sel).getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
  b.hand.style.transform = `translate(${x - 16}px,${y - 6}px)`;
  await wait(pace());
  if (!running) return null;
  const hit = doc.elementFromPoint(x, y);
  const at = {bubbles: true, cancelable: true, clientX: x, clientY: y, view: b.frame.contentWindow};
  for (const type of ['mousedown', 'mouseup', 'click']) hit.dispatchEvent(new b.frame.contentWindow.MouseEvent(type, at));
  const ring = document.createElement('i');
  ring.className = 'hit';
  ring.style.cssText = `left:${x}px;top:${y}px`;
  ring.onanimationend = () => ring.remove();
  b.el.append(ring);
  count.clicks++; tally();
  return hit;
}
async function trip(b) {
  for (const [action, sel, text] of b.path) {
    if (!await press(b, sel)) return;
    if (action === 'type') {
      const f = b.frame.contentDocument.querySelector(sel);
      f.value = text;
      f.dispatchEvent(new b.frame.contentWindow.Event('input', {bubbles: true}));
    }
  }
  if (!await until(() => b.frame.contentDocument.body.dataset.step === '3')) return;
  count.trips++; tally();
  const hit = await press(b, '#promo');
  if (!hit) return;
  if (hit.id === 'promo') { count.alive++; return; }
  count.dead++;
  b.el.classList.add('dead'); b.cap.classList.add('dead');
  await wait(pace() * 3);
}

window.desk = {
  count,
  ready: Promise.all(benches.map(load)).then(() => document.fonts.ready).then(() => true),
  // Bring in the other copies. The first keeps the state it was left in.
  // before: the clicks, trips and dead presses the visible pointer made.
  grid(before) {
    Object.assign(count, before); tally();
    const {x, y} = place(0);
    benches[0].el.style.transform = `translate(${x}px,${y + CAP}px) scale(${k})`;
    desk.classList.add('grid');
  },
  start() {
    running = true; startedAt = performance.now();
    benches.forEach(async (b, i) => {
      await wait(i * 130);
      while (running) {
        await load(b);
        b.el.classList.remove('dead'); b.cap.classList.remove('dead');
        if (running) await trip(b);
      }
    });
  },
  scratch() { running = false; desk.classList.add('scratch'); return {...count}; },
};
