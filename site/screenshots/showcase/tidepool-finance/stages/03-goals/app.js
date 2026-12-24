// Tidepool overview (v3): count-up balances over moving water, a fluid cash
// flow chart, a spending sunburst and recent activity. Every API read goes
// through getJSON, which retries a failed response and then fails loudly.
const $ = (s) => document.querySelector(s);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const money = (n, dp = 2) => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', {minimumFractionDigits: dp, maximumFractionDigits: dp});
const SVG = 'http://www.w3.org/2000/svg';
export const CAT = {Home: '#13606b', Food: '#7cc8b8', 'Getting around': '#3c8fa0', Health: '#a9d8cf', Fun: '#e0714f', Giving: '#d9c7a3',
  Income: '#0c3b46', Transfer: '#4b6469'};

// ---------------------------------------------------------------- data
export async function getJSON(url, {retries = 2} = {}) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url);
    if (r.ok) return r.json();
    if (attempt >= retries) throw new Error(`${url} answered HTTP ${r.status}`);
    await new Promise((res) => setTimeout(res, 300 * 2 ** attempt));
  }
}

// ---------------------------------------------------------------- count-up
// Runs frame(share) from 0 to 1. Figures that add up share one call, so they
// also add up on the way.
function ease(frame, dur = 1400) {
  if (reduced) { frame(1); return; }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.max(0, Math.min(1, (t - t0) / dur));
    frame(1 - Math.pow(1 - k, 4));
    if (k < 1) requestAnimationFrame(step);
  };
  frame(0);
  requestAnimationFrame(step);
}
export function countUp(el, to, {dp = 2} = {}) {
  ease((share) => { el.textContent = money(to * share, dp); });
}
// Net worth is the sum of the account balances as shown, to the cent.
function countBalances(total, balances) {
  const cells = [...balances].map((el) => [el, Math.round(Number(el.dataset.v) * 100)]);
  ease((share) => {
    let sum = 0;
    for (const [el, cents] of cells) { const c = Math.round(cents * share); sum += c; el.textContent = money(c / 100); }
    const s = money(sum / 100), i = s.lastIndexOf('.');
    total.innerHTML = `${s.slice(0, i)}<span class="cents">${s.slice(i)}</span>`;
  }, 1600);
}

// ---------------------------------------------------------------- moving water
function tide() {
  const c = $('#tide'), ctx = c.getContext('2d');
  const waves = [
    {y: 0.62, amp: 18, len: 520, speed: 0.022, color: 'rgba(124,200,184,0.10)'},
    {y: 0.70, amp: 24, len: 700, speed: -0.016, color: 'rgba(124,200,184,0.08)'},
    {y: 0.80, amp: 14, len: 420, speed: 0.03, color: 'rgba(169,216,207,0.07)'},
    {y: 0.90, amp: 20, len: 900, speed: -0.012, color: 'rgba(6,42,51,0.35)'},
  ];
  let W = 0, H = 0;
  const size = () => { const d = Math.min(2, devicePixelRatio || 1); W = c.clientWidth; H = c.clientHeight; c.width = W * d; c.height = H * d; ctx.setTransform(d, 0, 0, d, 0, 0); };
  const frame = (ms) => {
    const t = ms / 1000;
    ctx.clearRect(0, 0, W, H);
    // Light from the surface: teal at the top-left fading into deep water.
    const sky = ctx.createLinearGradient(0, 0, W * 0.35, H);
    sky.addColorStop(0, 'rgba(19,96,107,0.95)'); sky.addColorStop(0.5, 'rgba(12,59,70,0.6)'); sky.addColorStop(1, 'rgba(6,42,51,0)');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
    for (const w of waves) {
      ctx.beginPath(); ctx.moveTo(0, H);
      for (let x = 0; x <= W + 10; x += 10) {
        const y = H * w.y + Math.sin((x / w.len) * Math.PI * 2 + t * w.speed * 40) * w.amp + Math.sin((x / (w.len * 0.37)) + t * 0.6) * w.amp * 0.3;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(W, H); ctx.closePath(); ctx.fillStyle = w.color; ctx.fill();
    }
    // Caustic glints: a fixed constellation that breathes.
    for (let i = 0; i < 46; i++) {
      const y = H * (0.55 + ((i * 53) % 40) / 100);
      const a = 0.18 + 0.18 * Math.sin(t * 1.3 + i);
      ctx.fillStyle = `rgba(231,242,239,${a})`;
      ctx.fillRect((i * 211) % W, y + Math.sin(t + i) * 3, 2 + (i % 3), 1.2);
    }
    if (!reduced) requestAnimationFrame(frame);
  };
  size(); addEventListener('resize', size);
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- accounts
function spark(seed, up) {
  let v = 0.5; const pts = [];
  for (let i = 0; i < 24; i++) { v += Math.sin(seed * 1.7 + i * 0.9) * 0.08 + (up ? 0.012 : -0.008); pts.push(v); }
  const min = Math.min(...pts), max = Math.max(...pts);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${(i / 23 * 120).toFixed(1)} ${(30 - (p - min) / (max - min || 1) * 26).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 120 34" aria-hidden="true"><path d="${d}" fill="none" stroke="${up ? '#7cc8b8' : '#f4b29c'}" stroke-width="2" stroke-linecap="round"/></svg>`;
}
async function loadSummary() {
  const s = await getJSON('/api/summary');
  $('#user').textContent = s.holder;
  $('#greeting').textContent = `Good evening, ${s.holder.split(' ')[0]}`;
  const change = s.accounts.reduce((a, b) => a + b.change, 0);
  $('#nw-change').textContent = `+${money(change)} this month`;
  $('#accounts').innerHTML = s.accounts.map((a, i) => `
    <div class="acct rise" style="animation-delay:${0.1 + i * 0.08}s">
      <div class="acct-top"><span class="acct-name">${esc(a.name)}</span><span class="acct-kind">${esc(a.kind)}</span></div>
      <span class="acct-bal" data-v="${a.balance}"></span>
      <div class="acct-row"><span class="acct-change ${a.change >= 0 ? '' : 'neg'}">${a.change >= 0 ? '+' : ''}${money(a.change)} this month</span>${spark(i + 1, a.change >= 0)}</div>
    </div>`).join('');
  countBalances($('#networth'), document.querySelectorAll('.acct-bal'));
}

// ---------------------------------------------------------------- cash flow
function smooth(pts) {
  // Monotone-ish Catmull-Rom to cubic Bezier.
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}
function drawCashflow(host, months) {
  const W = host.clientWidth, H = host.clientHeight, padL = 54, padB = 30, padT = 16;
  const max = Math.ceil(Math.max(...months.map((m) => Math.max(m.income, m.spending))) / 2000) * 2000;
  const x = (i) => padL + i * ((W - padL - 10) / (months.length - 1));
  const y = (v) => padT + (1 - v / max) * (H - padT - padB);
  const inc = months.map((m, i) => [x(i), y(m.income)]), out = months.map((m, i) => [x(i), y(m.spending)]);
  const grid = Array.from({length: max / 2000 + 1}, (_, i) => (i * 2000) / max).map((k) => `<line class="cf-grid" x1="${padL}" x2="${W - 10}" y1="${y(max * k)}" y2="${y(max * k)}"/>` +
    `<text class="cf-axis" x="${padL - 12}" y="${y(max * k) + 4}" text-anchor="end">$${(max * k / 1000).toFixed(0)}k</text>`).join('');
  const every = W < 420 ? 2 : 1; // a phone has room for every other month
  const labels = months.map((m, i) => i % every ? '' : `<text class="cf-axis" x="${x(i)}" y="${H - 6}" text-anchor="middle">${m.month}</text>`).join('');
  const base = y(0);
  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Income and spending, last 12 months">
    <defs>
      <linearGradient id="cf-inc" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#13606b" stop-opacity=".28"/><stop offset="1" stop-color="#13606b" stop-opacity="0"/></linearGradient>
      <linearGradient id="cf-out" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e0714f" stop-opacity=".22"/><stop offset="1" stop-color="#e0714f" stop-opacity="0"/></linearGradient>
      <clipPath id="cf-reveal"><rect x="0" y="0" width="${reduced ? W : 0}" height="${H}"><animate attributeName="width" from="0" to="${W}" dur="1.6s" fill="freeze" calcMode="spline" keySplines=".22 .8 .24 1" keyTimes="0;1" begin="0s"/></rect></clipPath>
    </defs>
    ${grid}${labels}
    <g clip-path="url(#cf-reveal)">
      <path d="${smooth(inc)} L${x(months.length - 1)} ${base} L${padL} ${base} Z" fill="url(#cf-inc)"/>
      <path d="${smooth(out)} L${x(months.length - 1)} ${base} L${padL} ${base} Z" fill="url(#cf-out)"/>
      <path class="cf-line income" d="${smooth(inc)}"/>
      <path class="cf-line spending" d="${smooth(out)}"/>
    </g>
    <g class="cf-hover" id="cf-hover"><line x1="0" x2="0" y1="${padT}" y2="${base}" stroke="#10262c" stroke-opacity=".2" stroke-dasharray="3 4"/>
      <circle class="cf-dot" r="6" stroke="#13606b"/><circle class="cf-dot" r="6" stroke="#e0714f"/></g>
  </svg><div class="cf-tip" id="cf-tip"></div>`;
  const svg = host.querySelector('svg'), hov = host.querySelector('#cf-hover'), tip = host.querySelector('#cf-tip');
  const [ln, d1, d2] = hov.children;
  host.onpointermove = (e) => {
    const b = svg.getBoundingClientRect(), px = (e.clientX - b.left) * (W / b.width);
    const i = Math.max(0, Math.min(months.length - 1, Math.round((px - padL) / ((W - padL - 10) / (months.length - 1)))));
    ln.setAttribute('x1', x(i)); ln.setAttribute('x2', x(i));
    d1.setAttribute('cx', x(i)); d1.setAttribute('cy', inc[i][1]); d2.setAttribute('cx', x(i)); d2.setAttribute('cy', out[i][1]);
    hov.classList.add('on'); tip.classList.add('on');
    tip.style.left = `${(x(i) / W) * 100}%`;
    const m = months[i];
    tip.innerHTML = `${m.month} · saved <b>${money(m.income - m.spending, 0)}</b><br>in ${money(m.income, 0)} · out ${money(m.spending, 0)}`;
  };
  host.onpointerleave = () => { hov.classList.remove('on'); tip.classList.remove('on'); };
}
async function loadCashflow() {
  const host = $('#cf-chart');
  let data;
  try {
    data = await getJSON('/api/cashflow');
  } catch (e) {
    console.error('Cash flow failed to load:', e.message);
    for (const id of ['#cf-net', '#cf-in', '#cf-out']) $(id).textContent = 'n/a';
    host.innerHTML = `<div class="cf-error" role="alert"><strong>Cash flow is unavailable right now</strong>
      <span>${esc(e.message)}. Your balances above are current.</span><button class="btn" id="cf-retry">Try again</button></div>`;
    $('#cf-retry').onclick = loadCashflow;
    return;
  }
  const months = data.months;
  const net = months.reduce((a, m) => a + m.income - m.spending, 0);
  countUp($('#cf-net'), net, {dp: 0});
  countUp($('#cf-in'), months.reduce((a, m) => a + m.income, 0) / months.length, {dp: 0});
  countUp($('#cf-out'), months.reduce((a, m) => a + m.spending, 0) / months.length, {dp: 0});
  drawCashflow(host, months);
  addEventListener('resize', () => drawCashflow(host, months));
}

// ---------------------------------------------------------------- sunburst
function arc(cx, cy, r0, r1, a0, a1) {
  const p = (r, a) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
  const big = a1 - a0 > Math.PI ? 1 : 0;
  return `M${p(r1, a0)} A${r1} ${r1} 0 ${big} 1 ${p(r1, a1)} L${p(r0, a1)} A${r0} ${r0} 0 ${big} 0 ${p(r0, a0)} Z`;
}
function shade(hex, k) {
  const n = parseInt(hex.slice(1), 16), mix = (c) => Math.round(c + (255 - c) * k);
  return `rgb(${mix(n >> 16)},${mix((n >> 8) & 255)},${mix(n & 255)})`;
}
async function loadSpending() {
  const s = await getJSON('/api/spending');
  $('#sp-month').textContent = s.month;
  const gap = 0.012;
  let a = -Math.PI / 2, inner = '', outer = '';
  s.categories.forEach((c, ci) => {
    const span = (c.amount / s.total) * Math.PI * 2, col = CAT[c.name];
    inner += `<path class="c${ci}" d="${arc(150, 150, 70, 112, a + gap, a + span - gap)}" fill="${col}"><title>${esc(c.name)} ${money(c.amount)}</title></path>`;
    let b = a;
    c.items.forEach(([name, amt], j) => {
      const sp = (amt / s.total) * Math.PI * 2;
      outer += `<path class="c${ci}" d="${arc(150, 150, 116, 146, b + gap, b + sp - gap)}" fill="${shade(col, 0.25 + 0.18 * j)}"><title>${esc(name)} ${money(amt)}</title></path>`;
      b += sp;
    });
    a += span;
  });
  const host = $('#sp-chart');
  host.innerHTML = `<svg viewBox="0 0 300 300" role="img" aria-label="Spending by category and merchant">
    <g class="sb-rings" style="transform-origin:150px 150px">${inner}${outer}</g>
    <text class="sb-label" x="150" y="136" text-anchor="middle">Spent in November</text>
    <text class="sb-total" x="150" y="172" text-anchor="middle" id="sp-total">${money(s.total, 0)}</text></svg>`;
  if (!reduced) host.querySelector('.sb-rings').animate([{transform: 'rotate(-90deg) scale(.6)', opacity: 0}, {transform: 'none', opacity: 1}], {duration: 1300, easing: 'cubic-bezier(.22,.8,.24,1)'});
  $('#sp-list').innerHTML = s.categories.map((c, ci) => `
    <li data-c="${ci}"><span class="sw" style="background:${CAT[c.name]}"></span><span>${esc(c.name)}</span><span class="amt">${money(c.amount, 0)}</span>
    <span class="bar"><i style="width:${(c.amount / s.categories[0].amount) * 100}%;background:${CAT[c.name]};animation-delay:${0.3 + ci * 0.08}s"></i></span></li>`).join('');
  // Hovering a legend row isolates its slice.
  $('#sp-list').addEventListener('pointerover', (e) => {
    const li = e.target.closest('li'); if (!li) return;
    host.classList.add('dim');
    host.querySelectorAll('path').forEach((p) => p.classList.toggle('hot', p.classList.contains('c' + li.dataset.c)));
  });
  $('#sp-list').addEventListener('pointerleave', () => host.classList.remove('dim'));
}

// ---------------------------------------------------------------- activity
const ICON = {
  Food: '<path d="M4 10h16l-1.6 9.2H5.6zM8 10l3-6M16 10l-3-6M9.5 13.5v2.5M14.5 13.5v2.5"/>',
  Income: '<path d="M12 3v10M8 9.5l4 4 4-4M3 17c3-2.6 6-2.6 9 0s6 2.6 9 0M3 21c3-2.6 6-2.6 9 0s6 2.6 9 0"/>',
  'Getting around': '<path d="M3 15h18l-2.6 5H5.6zM6 15v-4h11v4M9 11V7h5v4M11.5 7V4"/>',
  Health: '<path d="M2 20 9 7l4 7 2.5-4L22 20zM9 7V3l4 1.6L9 6"/>',
  Giving: '<path d="M12 20C4 14 3 10.5 4.6 7.8 6.5 5 10.5 5.5 12 9c1.5-3.5 5.5-4 7.4-1.2C21 10.5 20 14 12 20z"/>',
  Fun: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.6"/><path d="M12 6.2a5.8 5.8 0 0 1 5.8 5.8"/>',
  Transfer: '<path d="M4 9h15l-4-4M20 15H5l4 4"/>',
};
async function loadTransactions() {
  const t = await getJSON('/api/transactions');
  $('#tx-body').innerHTML = t.slice(0, 6).map((x, i) => {
    const col = CAT[x.category] || '#4b6469';
    return `<li class="rise" style="animation-delay:${0.2 + i * 0.05}s"><span class="tx-mono" style="background:${shade(col, 0.72)}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[x.category] || ICON.Transfer}</svg></span>
      <span class="tx-what"><b>${esc(x.merchant)}</b><span>${x.date}, ${esc(x.category.toLowerCase())}</span></span>
      <span class="tx-amt ${x.amount > 0 ? 'in' : ''}">${x.amount > 0 ? '+' : ''}${money(x.amount)}</span></li>`;
  }).join('');
}

tide();
loadSummary();
loadCashflow();
loadSpending();
loadTransactions();
