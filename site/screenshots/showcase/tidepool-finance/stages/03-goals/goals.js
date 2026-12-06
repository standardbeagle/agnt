// Goals: one ring per savings goal, built from the user's sketch (three rings
// side by side, the amount inside, "on track" underneath).
import {getJSON, countUp} from './app.js';

const $ = (s) => document.querySelector(s);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const TONES = ['#13606b', '#3c8fa0', '#e0714f'];
const R = 52, C = 2 * Math.PI * R;

async function loadGoals() {
  const host = $('#goal-list');
  let goals;
  try {
    goals = await getJSON('/api/goals');
  } catch (e) {
    console.error('Goals failed to load:', e.message);
    host.innerHTML = `<p class="goal-error" role="alert">Goals are unavailable right now. ${esc(e.message)}.</p>`;
    return;
  }
  const monthly = goals.reduce((a, g) => a + g.monthly, 0);
  $('#goals-sum').textContent = `${money(monthly)} a month`;
  host.innerHTML = goals.map((g, i) => {
    const pct = g.saved / g.target;
    const months = Math.ceil((g.target - g.saved) / g.monthly);
    return `<article class="goal">
      <div class="ring">
        <svg viewBox="0 0 128 128" aria-hidden="true">
          <circle cx="64" cy="64" r="${R}" class="ring-track"/>
          <circle cx="64" cy="64" r="${R}" class="ring-fill" stroke="${TONES[i % TONES.length]}"
            stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${reduced ? (C * (1 - pct)).toFixed(1) : C.toFixed(1)}" data-to="${(C * (1 - pct)).toFixed(1)}"/>
        </svg>
        <span class="ring-pct">${Math.round(pct * 100)}<small>%</small></span>
      </div>
      <h3>${esc(g.name)}</h3>
      <p class="goal-amt"><span data-v="${g.saved}"></span> of ${money(g.target)}</p>
      <p class="goal-when">${money(g.monthly)} a month · done in ${months} months</p>
    </article>`;
  }).join('');
  host.querySelectorAll('.goal-amt span').forEach((el, i) => countUp(el, Number(el.dataset.v), {dp: 0, delay: 200 + i * 120}));
  if (!reduced) requestAnimationFrame(() => requestAnimationFrame(() =>
    host.querySelectorAll('.ring-fill').forEach((c) => { c.style.strokeDashoffset = c.dataset.to; })));
}

loadGoals();
