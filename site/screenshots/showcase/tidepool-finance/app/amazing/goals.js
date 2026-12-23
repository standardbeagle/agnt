// Goals: one ring per savings goal, built from the user's sketch (three rings
// side by side, the share saved inside, the pace underneath).
import {getJSON, countUp} from './app.js';

const $ = (s) => document.querySelector(s);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const TONES = ['#7cc8b8', '#f2b35e', '#f08a6c'];
const R = 60, C = 2 * Math.PI * R;
// What each goal is for, drawn to float on the waterline (0,0).
const FLOATS = {
  kayak: `<g class="bob"><path d="M-9 -20L17 -4" stroke="#d9c7a3" stroke-width="2" stroke-linecap="round"/><path d="M-13 -23l7 1.5-2.5 4zM21 -1l-7-1.5 2.5-4z" fill="#f2b35e"/>
    <path d="M-1 -4V-9a5 5 0 0 1 10 0V-4z" fill="#f2b35e"/><circle cx="4" cy="-18.5" r="4.2" fill="#8a5a44"/><path d="M-.6 -19a4.6 4.6 0 0 1 9.2 0z" fill="#e7f2ef"/>
    <path d="M-34 -6C-22 -2 -10 -4 0 -4S26 -3 36 -7C28 5 16 6 2 6S-26 5 -34 -6z" fill="#f08a6c"/></g>`,
  cushion: `<g class="bob"><circle cx="0" cy="-7" r="11.5" fill="none" stroke="#fff" stroke-width="8"/><circle cx="0" cy="-7" r="11.5" fill="none" stroke="#e0714f" stroke-width="8" stroke-dasharray="9.03 9.03" stroke-dashoffset="4.5"/>
    <circle cx="0" cy="-7" r="16.8" fill="none" stroke="#d9c7a3" stroke-width="1.6" stroke-dasharray="14 4"/></g>`,
  lisbon: `<path d="M-60 4V-7Q-40 -10 -28 -14T0 -20Q14 -18 28 -12T60 -5V4z" fill="#2f7f78"/>
    <path d="M-30 2V-11h11V2zM-7 -4V-20H4V-4zM16 2V-12h12V2z" fill="#fff3df"/><path d="M-19 2V-15h12V2zM4 2V-16H16V2zM28 2V-8H39V2z" fill="#f2c98a"/>
    <path d="M-32 -11l6.5-5.5 6.5 5.5zM-21 -15l8-6 8 6zM-9 -20l7.5-6 7.5 6zM2 -16l8-6 8 6zM14 -12l8-6 8 6zM26 -8l7.5-5 7.5 5z" fill="#e0714f"/>
    <path d="M-26 -7h3v4h-3zM-15 -10h3v4h-3zM-3 -15h3v4h-3zM8 -11h3v4h-3zM20 -8h3v4h-3zM32 -4h3v4h-3z" fill="#13606b"/>`,
};
const WAVE = 'M-20 0Q-10 -4 0 0T20 0T40 0T60 0T80 0T100 0T120 0T140 0V140H-20z';
// A porthole of the pool, r=52, filled to the saved share.
function porthole(g, i, pct) {
  const level = 116 - 104 * pct;
  return `<defs><clipPath id="port-${i}"><circle cx="64" cy="64" r="52"/></clipPath></defs>
    <g clip-path="url(#port-${i})"><rect width="128" height="128" fill="#d5ebe6"/><circle cx="108" cy="52" r="7" fill="#f7dca6"/>
      <g class="pool" style="transform:translateY(${reduced ? level.toFixed(1) : 116}px)" data-level="${level.toFixed(1)}">
        <g transform="translate(64 1)">${FLOATS[g.id] || ''}</g>
        <path class="swell" d="${WAVE}" fill="#13606b"/><path class="swell" style="animation-delay:-2.5s" transform="translate(7 7)" d="${WAVE}" fill="#0f4b57"/>
      </g></g>`;
}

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
          ${porthole(g, i, pct)}
          <circle cx="64" cy="64" r="${R}" class="ring-track"/>
          <circle cx="64" cy="64" r="${R}" class="ring-fill" stroke="${TONES[i % TONES.length]}"
            stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${reduced ? (C * (1 - pct)).toFixed(1) : C.toFixed(1)}" data-to="${(C * (1 - pct)).toFixed(1)}"/>
        </svg>
        <span class="ring-pct ${pct > 0.5 ? 'deep' : 'shallow'}">${Math.round(pct * 100)}<small>%</small></span>
      </div>
      <h3>${esc(g.name)}</h3>
      <p class="goal-amt"><span data-v="${g.saved}"></span> of ${money(g.target)}</p>
      <p class="goal-when"><span>${money(g.monthly)} a month,</span> done in ${months} months</p>
    </article>`;
  }).join('');
  host.querySelectorAll('.goal-amt span').forEach((el, i) => countUp(el, Number(el.dataset.v), {dp: 0, delay: 200 + i * 120}));
  if (!reduced) requestAnimationFrame(() => requestAnimationFrame(() => {
    host.querySelectorAll('.ring-fill').forEach((c) => { c.style.strokeDashoffset = c.dataset.to; });
    host.querySelectorAll('.pool').forEach((p) => { p.style.transform = `translateY(${p.dataset.level}px)`; });
  }));
}

loadGoals();
