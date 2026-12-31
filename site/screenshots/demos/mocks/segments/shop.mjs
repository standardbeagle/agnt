// One payment, one webhook delivered twice, two boxes. Then the fix, and the
// same again on a new payment.
// Real: the shop charges through agnt's Stripe mock and its card form, agnt
// delivers the signed webhook, the receipt goes through the Resend mock into
// the Outbox, and the webhook is sent again with agnt's `mocks` tool. The only
// stand-in is the AI. Every count in the narration is read from the shop and
// from agnt here, and the take throws when one is not so.
import {state, until, sayOver, TTY} from './shared.mjs';

const LANE = 800;
const order = (s, id) => s.orders.find((o) => o.order === id);
const receipts = (s, id) => s.mail.filter((m) => m.subject === `Your receipt for order ${id}`).length;
const sends = (s, event) => s.deliveries.filter((x) => x.event_id === event && x.state === 'delivered' && x.status === 200).length;
const terminal = (d, on) => d.page.evaluate((x) => { const t = document.getElementById('__mk_term').style; t.transform = x ? 'none' : 'translateX(-102%)'; t.boxShadow = x ? '0 0 40px #0007' : 'none'; }, on);
const row = (d, id) => d.cf().locator('#list tr', {hasText: id});

// The kitchen's list as the page shows it, not only as the server has it.
const listed = async (d, id, boxes) => {
  await d.cf().waitForFunction(([i, n]) => [...document.querySelectorAll('#list tr')].some((r) => r.cells[0].textContent === i && r.cells[2]?.textContent === String(n)), [id, boxes], {timeout: 8000, polling: 100});
};

const tell = async (d, text) => {
  await d.page.frameLocator('#__mk_term').locator('.xterm-helper-textarea').focus();
  await d.page.keyboard.type(text, {delay: 42});
  await d.sleep(300);
  await d.page.keyboard.press('Enter');
};

// Pays for the order the page has open; resolves to its id once it is packed.
const pay = async (d, {delay = 34} = {}) => {
  const f = d.cf();
  for (const [name, value] of [['number', '4242 4242 4242 4242'], ['exp', '12 / 34'], ['cvc', '123']]) {
    await d.click(f.locator(`[data-agnt-mock] [name=${name}]`));
    await d.page.keyboard.type(value, {delay});
  }
  const waiting = (await state()).orders[0];
  if (waiting.boxes_sent !== 0) throw new Error('the open order is packed before it is paid: ' + JSON.stringify(waiting));
  await d.click('#pay');
  const id = waiting.order;
  const s = await until(`order ${id} is paid, packed once, with a receipt`, (x) => (order(x, id).boxes_sent === 1 && receipts(x, id) === 1 ? x : null), 8000);
  await listed(d, id, 1);
  if (sends(s, s.deliveries[0].event_id) !== 1) throw new Error('the payment webhook did not arrive exactly once: ' + JSON.stringify(s.deliveries));
  return {id, event: s.deliveries[0].event_id};
};

// Asks for the webhook again and checks that agnt sent this event a second time.
const again = async (d, prompt, {id, event}, boxes, mails) => {
  await tell(d, prompt);
  const s = await until(`the webhook of ${id} was sent again`, (x) => (x.ai.some((a) => a.redelivered === event) ? x : null), 15000);
  if (sends(s, event) !== 2) throw new Error('agnt did not deliver the same event twice: ' + JSON.stringify(s.deliveries));
  if (order(s, id).boxes_sent !== boxes || receipts(s, id) !== mails) throw new Error(`order ${id}: want ${boxes} boxes and ${mails} receipts, have ${order(s, id).boxes_sent} and ${receipts(s, id)}`);
  if (s.ai.find((a) => a.redelivered === event).boxes !== boxes) throw new Error('the AI read another count than the shop has');
  await listed(d, id, boxes);
  console.log(`  ${id}: event ${event} delivered twice, ${boxes} boxes, ${mails} receipts`);
};

export async function setup(d) {
  await d.cf().waitForSelector('[data-agnt-mock]', {timeout: 15000});
  const s = await state();
  if (s.mail.length || s.deliveries.length || s.orders.some((o) => o.boxes_sent)) throw new Error('the shop has sold something before the take: ' + JSON.stringify(s));
  for (const k of ['shop', 'proxy']) if (s[k] !== '127.0.0.1') throw new Error(`${k} listens on ${s[k]}, not on loopback`);
  await d.page.locator('#__devtool-tab-outbox').waitFor({state: 'attached', timeout: 10000});
  // The AI's running terminal. It waits off screen until it has something to do.
  await d.page.evaluate(([src, w, z]) => {
    const t = document.createElement('iframe');
    t.id = '__mk_term'; t.name = '__mk_term'; t.src = src;
    t.style.cssText = `position:fixed;left:0;top:0;width:${w / z}px;height:100%;border:0;background:#0b0e14;z-index:2147483647;transform:translateX(-102%);transition:transform .45s cubic-bezier(.2,.8,.2,1);`;
    document.documentElement.appendChild(t);
  }, [TTY, LANE, d.uiZoom]);
  await d.page.frameLocator('#__mk_term').locator('.xterm-screen').waitFor({timeout: 15000});
  await d.moveTo(1400, 800, {ms: 0});
  return {};
}

export default async function run(d) {
  const root = d.page;
  d.push('#buy', {scale: 1.05, ms: 5200}).catch(() => {});
  await sayOver(d, 'n0');

  d.beat('agnt');
  const vo1 = sayOver(d, 'n1');
  d.unfocus({ms: 700, wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3400, sfx: false});
  await vo1;

  // ---- one payment ---------------------------------------------------------
  d.beat('pay');
  const vo2 = sayOver(d, 'n2');
  const one = await pay(d);
  await d.label(row(d, one.id), '1 payment · 1 box', {tone: 'good', side: 'bottom', only: true});
  await vo2;

  d.beat('receipt');
  const vo3 = sayOver(d, 'n3');
  await d.clearLabels();
  await root.evaluate(() => window.__devtool_indicator.togglePanel(true));
  await d.sleep(500);
  await d.click(root.locator('#__devtool-tab-outbox'), {frame: 'chrome'});
  await root.locator('.agnt-outbox-row').first().waitFor({timeout: 5000});
  await d.sleep(400);
  await d.click(root.locator('.agnt-outbox-row').first(), {frame: 'chrome'});
  const mail = await root.waitForFunction(() => document.querySelector('#__devtool-root')?.shadowRoot?.querySelector('.agnt-outbox-frame')?.contentDocument?.querySelector('#thanks')?.textContent, null, {timeout: 8000, polling: 100});
  if (await mail.jsonValue() !== 'Thank you, Rae!') throw new Error('the open email is not the receipt: ' + await mail.jsonValue());
  await vo3;
  await d.click(root.locator('.agnt-outbox-close'), {frame: 'chrome'});
  await root.evaluate(() => window.__devtool_indicator.togglePanel(false));
  // The kitchen's list is what the rest of the film is about: nothing over it.
  await root.locator('.agnt-outbox-frame').waitFor({state: 'detached', timeout: 3000});

  // ---- the same webhook, a second time -------------------------------------
  d.beat('again');
  const vo4 = sayOver(d, 'n4');
  await terminal(d, true);
  await d.sleep(3600);
  await again(d, 'Send that payment webhook again', one, 2, 2);
  await vo4;

  d.beat('double');
  const vo5 = sayOver(d, 'n5');
  await d.label(row(d, one.id), '1 payment · 2 boxes', {tone: 'bad', side: 'bottom', only: true});
  await vo5;

  // ---- the fix -------------------------------------------------------------
  d.beat('fix');
  const vo6 = sayOver(d, 'n6');
  await tell(d, 'Two boxes for one payment. Find out why and fix it');
  const fixed = await until('the AI edited the webhook code', (s) => (s.ai.some((x) => x.fixed) ? s : null), 15000);
  if (!/if \(order\.status === 'paid'\) return;[^]*order\.boxes_sent \+= 1/.test(fixed.webhook)) throw new Error('the code on disk has no guard: ' + fixed.webhook);
  await vo6;

  // ---- the same again, on a new payment ------------------------------------
  d.beat('second');
  const vo7 = sayOver(d, 'n7');
  await d.clearLabels();
  await terminal(d, false);
  await d.cf().evaluate(() => location.reload());
  await d.sleep(500);
  await d.cf().waitForSelector('[data-agnt-mock]', {timeout: 8000});
  const two = await pay(d, {delay: 18});
  if (two.id === one.id || two.event === one.event) throw new Error('the second payment is not a new one');
  await terminal(d, true);
  await again(d, 'Now send this one twice too', two, 1, 1);
  await vo7;

  d.beat('single');
  const vo8 = sayOver(d, 'n8');
  await d.label(row(d, two.id), '1 box', {tone: 'good', side: 'right', only: true});
  await vo8;
  const end = await state();
  if (order(end, two.id).boxes_sent !== 1 || order(end, one.id).boxes_sent !== 2 || receipts(end, two.id) !== 1) throw new Error('the counts changed after the check: ' + JSON.stringify(end.orders));
  const errors = end.ai.filter((x) => x.error), told = end.ai.filter((x) => x.msg);
  if (errors.length || told.length !== 3) throw new Error('the AI session is not what the film shows: ' + JSON.stringify([...errors, ...told]));

  d.beat('limits');
  const vo9 = sayOver(d, 'n9');
  await d.clearLabels();
  await terminal(d, false);
  await d.sleep(500);
  await d.badge('A mock is not the provider', 'Before launch, test in Stripe’s own sandbox too', {mode: 'stamp', at: 'bottom', holdMs: 6000, sfx: false});
  await vo9;

  await d.say('n10a', {breathMs: 0});
  d.mark('tagline');
  await d.sleep(700);
}
