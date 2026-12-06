// Tidepool overview (v2.3): accounts, cash flow, spending, activity.
const $ = (s) => document.querySelector(s);
const money = (n) => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const COLORS = ['#e74c3c', '#3498db', '#9b59b6', '#f1c40f', '#1abc9c', '#e67e22'];

// Retry a failed response with backoff, then fail loudly: never parse an error body as data.
async function getJSON(url, {retries = 2} = {}) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url);
    if (r.ok) return r.json();
    if (attempt >= retries) throw new Error(`${url} answered HTTP ${r.status}`);
    await new Promise((res) => setTimeout(res, 300 * 2 ** attempt));
  }
}

async function loadSummary() {
  const s = await getJSON('/api/summary');
  $('#user').textContent = s.holder;
  $('#greeting').textContent = `Good evening, ${s.holder.split(' ')[0]}`;
  $('#accounts').innerHTML = s.accounts.map((a) => `
    <div class="acct">
      <div class="acct-head">${esc(a.name)}</div>
      <div class="acct-body">
        <div class="acct-bal">${money(a.balance)}</div>
        <div class="acct-kind">${esc(a.kind)}</div>
        <div class="acct-change ${a.change >= 0 ? 'pos' : 'neg'}">${a.change >= 0 ? '+' : ''}${money(a.change)} this month</div>
      </div>
    </div>`).join('');
}

async function loadCashflow() {
  let data;
  try {
    data = await getJSON('/api/cashflow');
  } catch (e) {
    console.error('Cash flow failed to load:', e.message);
    $('#cf-net').textContent = 'unavailable';
    $('#cf-chart').hidden = true;
    let box = $('#cf-error');
    if (!box) { box = document.createElement('div'); box.id = 'cf-error'; box.className = 'cf-error'; $('#cf-chart').after(box); }
    box.innerHTML = `Cash flow could not load (${esc(e.message)}). <button id="cf-retry">Try again</button>`;
    $('#cf-retry').onclick = loadCashflow;
    return;
  }
  $('#cf-chart').hidden = false;
  $('#cf-error')?.remove();
  const months = data.months;
  const net = months.reduce((a, m) => a + m.income - m.spending, 0);
  $('#cf-net').textContent = money(net);
  drawBars($('#cf-chart'), months);
}

function drawBars(canvas, months) {
  const ctx = canvas.getContext('2d');
  canvas.width = canvas.clientWidth;
  const w = canvas.width, h = canvas.height, pad = 24;
  ctx.clearRect(0, 0, w, h);
  if (!months.length) return;
  const max = Math.max(...months.map((m) => Math.max(m.income, m.spending)));
  const step = (w - pad * 2) / months.length;
  ctx.font = '11px sans-serif';
  months.forEach((m, i) => {
    const x = pad + i * step;
    const hi = (m.income / max) * (h - 40), hs = (m.spending / max) * (h - 40);
    ctx.fillStyle = '#3498db'; ctx.fillRect(x + 4, h - 20 - hi, step / 2 - 5, hi);
    ctx.fillStyle = '#e67e22'; ctx.fillRect(x + step / 2, h - 20 - hs, step / 2 - 5, hs);
    ctx.fillStyle = '#888'; ctx.fillText(m.month, x + 6, h - 6);
  });
}

async function loadSpending() {
  const s = await getJSON('/api/spending');
  $('#sp-month').textContent = s.month;
  $('#sp-total').textContent = money(s.total);
  const c = $('#sp-chart'), ctx = c.getContext('2d');
  let a0 = -Math.PI / 2;
  s.categories.forEach((cat, i) => {
    const a1 = a0 + (cat.amount / s.total) * Math.PI * 2;
    ctx.beginPath(); ctx.moveTo(110, 110); ctx.arc(110, 110, 100, a0, a1); ctx.closePath();
    ctx.fillStyle = COLORS[i % COLORS.length]; ctx.fill();
    a0 = a1;
  });
  ctx.beginPath(); ctx.arc(110, 110, 62, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
  $('#sp-list').innerHTML = s.categories.map((cat, i) =>
    `<li><span><span class="sw" style="background:${COLORS[i % COLORS.length]}"></span>${esc(cat.name)}</span><span>${money(cat.amount)}</span></li>`).join('');
}

async function loadTransactions() {
  const t = await getJSON('/api/transactions');
  $('#tx-body').innerHTML = t.map((x) => `
    <tr><td>${x.date}</td><td>${esc(x.merchant)}<div class="cat">${esc(x.category)}</div></td>
    <td class="${x.amount >= 0 ? 'pos' : ''}">${money(x.amount)}</td></tr>`).join('');
}

loadSummary();
loadCashflow();
loadSpending();
loadTransactions();
