// The AI's list for screen 3: one check for every control on it. Each check is
// a function that runs in the live page through `proxy exec`. It presses where
// a pointer would (what is on top at the control's middle, so a covered control
// fails), then compares what the booking says with what it should say. It
// throws with the reason when the control does not hold.
/* global document, window, q, money, same, press, step */

// Helpers every check can use, sent along with it.
const HELPERS = `
  function q(s) { return document.querySelector(s); }
  function money(s) { var t = (typeof s === 'string' ? q(s) : s).textContent; return t === 'Free' ? 0 : Number(t.replace('\\u2212', '-').replace('\\u20ac', '')); }
  function same(got, want, what) { if (got !== want) throw new Error(what + ' ' + got + ', should be ' + want); }
  function press(s) {
    var e = q(s), r = e.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    var label = hit && hit.closest('label');
    if (!hit || !(e === hit || e.contains(hit) || (label && label.control === e))) throw new Error('covered by ' + (hit && hit.id || 'something'));
    var c = window.__devtool.clickElement(hit);
    if (c.error) throw new Error(c.error);
  }
  function step(n) { return window.__devtool.waitForVisible('body[data-step="' + n + '"] h1', 3000); }`;

function cabin(id) {
  const priceOf = (e) => money(e.closest('label').querySelector('b'));
  const base = money('#total') - priceOf(q('[name=cabin]:checked'));
  press('#cabin-' + id);
  same(q('[name=cabin]:checked').value, id, 'cabin is');
  same(money('#total'), base + priceOf(q('#cabin-' + id)), 'total is');
}
function more(id, price) {
  const n = money(`#${id}-count`), total = money('#total');
  press(`#${id}-plus`);
  same(money(`#${id}-count`), n + 1, 'count is');
  same(money('#total'), total + price, 'total is');
}
function less(id, price) {
  const n = money(`#${id}-count`), total = money('#total');
  press(`#${id}-minus`);
  same(money(`#${id}-count`), n - 1, 'count is');
  same(money('#total'), total - price, 'total is');
  press(`#${id}-minus`); // at zero, one less is still zero
  same(money(`#${id}-count`), 0, 'below zero:');
}
function flip(id, price) {
  const total = money('#total');
  press('#' + id);
  same(q('#' + id).checked, true, 'switched on:');
  same(money('#total'), total + price, 'on: total is');
  press('#' + id);
  same(q('#' + id).checked, false, 'switched off:');
  same(money('#total'), total, 'off: total is');
}
function deck() {
  window.__devtool.fill('#deck', '9');
  same(q('#deck').value, '9', 'deck is');
}
function wake() {
  window.__devtool.fill('#wake', '360');
  same(q('#wake-time').textContent, '06:00', 'wake-up call is');
}
function promo() {
  press('#promo');
  window.__devtool.fill('#promo', 'HARBOUR15');
  same(q('#promo').value, 'HARBOUR15', 'code is');
}
async function apply() {
  const total = money('#total');
  press('#apply');
  for (let i = 0; i < 60 && !q('#promo-note').textContent; i++) await new Promise((r) => setTimeout(r, 25));
  same(q('#promo-note').textContent, '15% off', 'note is');
  same(money('#total'), total - Math.round(total * 0.15), 'total is');
}
function help() {
  press('#help');
  same(q('#help').getAttribute('aria-expanded'), 'true', 'chat open:');
  press('#help');
  same(q('#help').getAttribute('aria-expanded'), 'false', 'chat open:');
}
async function next() {
  press('#next');
  await step(4);
  press('#back');
  await step(3);
  same(q('#deck').value, '9', 'back on screen 3, deck is');
}
async function back() {
  press('#back');
  await step(2);
  press('#next');
  await step(3);
  same(q('#deck').value, '9', 'back on screen 3, deck is');
}

const c = (sel, name, fn, ...args) => ({sel, name, fn, args});
export const CHECKS = [
  c('#cabin-inside', 'Inside cabin', cabin, 'inside'), c('#cabin-sea', 'Sea view cabin', cabin, 'sea'),
  c('#cabin-suite', 'Captain’s suite', cabin, 'suite'), c('#cabin-seat', 'Reclining seat', cabin, 'seat'),
  c('#deck', 'Deck', deck), c('#quiet', 'Quiet side', flip, 'quiet', 0), c('#wake', 'Wake-up call', wake), c('#text', 'Text me', flip, 'text', 0),
  ...[['dinner', 'Buffet dinner', 29], ['kids', 'Kids’ dinner', 12], ['breakfast', 'Breakfast', 14], ['lunch', 'Packed lunch', 9]].flatMap(([id, name, price]) =>
    [c(`#${id}-plus`, `${name} +`, more, id, price), c(`#${id}-minus`, `${name} −`, less, id, price)]),
  c('#wifi', 'Fast Wi-Fi', flip, 'wifi', 8), c('#priority', 'First off the boat', flip, 'priority', 15),
  c('#charge', 'Charge the car', flip, 'charge', 22), c('#dog', 'Bring the dog', flip, 'dog', 25),
  c('#promo', 'Promo code', promo), c('#apply', 'Apply', apply), c('#help', 'Help', help), c('#next', 'Next', next), c('#back', 'Back', back),
];

// Every control a person can use on screen 3, by id, read from the page.
export const CONTROLS = `[].filter.call(document.querySelectorAll('button, input, select, textarea'), function (e) { return e.offsetWidth > 0; }).map(function (e) { return '#' + e.id; })`;

// The code that runs one check: {ok, why}. It names the control first, so
// agnt's own marker on the page ("AI is inspecting #deck") is on the right one.
export const checkCode = ({sel, fn, args}) => `(async function () {
  var info = window.__devtool.getElementInfo('${sel}');
  if (info.error) return {ok: false, why: info.error};${HELPERS}
  try { await (${fn})(...${JSON.stringify(args)}); return {ok: true}; } catch (e) { return {ok: false, why: e.message}; }
})()`;
