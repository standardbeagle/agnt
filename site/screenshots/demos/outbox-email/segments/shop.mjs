// A made-up bike shop's order email, read and corrected in agnt's Outbox.
// Real: nodemailer sends to the SMTP_HOST agnt gave the shop; the message is
// rendered by the proxy; the notes travel the panel's own path into the AI's
// terminal; the template edit is on disk; the second email is sent by the shop.
// The only stand-in is the AI. Every claim in the narration is checked here.
import {state, until, sayOver, TTY} from './shared.mjs';

const LANE = 800;
const msgs = async () => (await state()).ai.filter((x) => x.msg);
const NOTES = [
  {sel: '#greeting', text: 'Thanks, {{first_name}}!', note: "Use the customer's name"},
  {sel: '#total-label', text: 'Totl', note: 'Should say Total'},
  {sel: '#track', text: 'Track your order', note: 'Use our blue, #1d3fbb'},
];
const MAIL = '.agnt-outbox-frame';

// What an email frame really shows: text and computed colours, read in it.
const readMail = (d, i) => d.page.locator(MAIL).nth(i).evaluate((f) => {
  const doc = f.contentDocument, q = (s) => doc.querySelector(s);
  return {
    greeting: q('#greeting').textContent.trim(), total: q('#total-label').textContent.trim(),
    button: doc.defaultView.getComputedStyle(q('#track')).backgroundColor, all: doc.body.textContent,
  };
});

// Where a part of the open email is on the recorded frame: the email's frame
// as measured, and the part inside it at that frame's scale.
const mailBox = async (d, sel) => {
  const loc = d.page.locator(MAIL).first(), f = await d.boxOf(loc);
  const r = await loc.evaluate((e, s) => {
    const b = e.contentDocument.querySelector(s).getBoundingClientRect();
    return {x: b.x, y: b.y, w: b.width, h: b.height, inner: e.contentWindow.innerWidth};
  }, sel);
  const z = f.width / r.inner;
  return {x: f.x + r.x * z, y: f.y + r.y * z, width: r.w * z, height: r.h * z};
};

export async function setup(d) {
  await d.cf().waitForSelector('#place', {timeout: 15000});
  const s = await state();
  if (s.mail.length) throw new Error('the outbox is not empty at the start: ' + JSON.stringify(s.mail));
  for (const k of ['shop', 'proxy', 'smtp']) if (s[k] !== '127.0.0.1') throw new Error(`${k} listens on ${s[k]}, not on loopback`);
  if ((await msgs()).length) throw new Error('unexpected messages before the take: ' + JSON.stringify(await msgs()));
  await d.page.locator('#__devtool-tab-outbox').waitFor({state: 'attached', timeout: 10000});
  // The AI's running terminal. It waits off screen until it has something to do.
  await d.page.evaluate(([src, w, z]) => {
    const t = document.createElement('iframe');
    t.id = '__oe_term'; t.name = '__oe_term'; t.src = src;
    t.style.cssText = `position:fixed;left:0;top:0;width:${w / z}px;height:100%;border:0;background:#0b0e14;z-index:2147483647;transform:translateX(-102%);transition:transform .45s cubic-bezier(.2,.8,.2,1);box-shadow:0 0 40px #0007;`;
    document.documentElement.appendChild(t);
  }, [TTY, LANE, d.uiZoom]);
  await d.page.frameLocator('#__oe_term').locator('.xterm-screen').waitFor({timeout: 15000});
  await d.moveTo(1400, 800, {ms: 0});
  return {};
}

const terminal = (d, on) => d.page.evaluate((x) => { document.getElementById('__oe_term').style.transform = x ? 'none' : 'translateX(-102%)'; }, on);

export default async function run(d) {
  const root = d.page;
  d.push('#order', {scale: 1.05, ms: 4200}).catch(() => {});
  await sayOver(d, 'n0');

  d.beat('order');
  const vo1 = sayOver(d, 'n1');
  d.unfocus({ms: 600, wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await vo1;

  d.beat('open');
  const vo2 = sayOver(d, 'n2');
  await d.click('#place');
  const first = await until('the order email is in the outbox', (s) => s.mail[0], 8000);
  if (first.source !== 'smtp' || !/rae@example\.com/.test(first.to.join())) throw new Error('not the shop\'s email: ' + JSON.stringify(first));
  await d.cf().locator('#done').waitFor({timeout: 4000});
  await d.sleep(900);
  await root.evaluate(() => window.__devtool_indicator.togglePanel(true));
  await d.sleep(500);
  const tab = root.locator('#__devtool-tab-outbox');
  if ((await tab.locator('[data-badge]').textContent()) !== '1') throw new Error('the tab should show one unread message');
  await d.click(tab, {frame: 'chrome'});
  await root.locator('.agnt-outbox-row').first().waitFor({timeout: 5000});
  await d.sleep(500);
  await d.click(root.locator('.agnt-outbox-row').first(), {frame: 'chrome'});
  await root.waitForFunction((s) => document.querySelector('#__devtool-root')?.shadowRoot?.querySelector(s)?.contentDocument?.querySelector('#greeting'), MAIL, {timeout: 8000, polling: 100});
  const before = await readMail(d, 0);
  if (before.greeting !== NOTES[0].text || before.total !== 'Totl' || before.button !== 'rgb(224, 69, 123)') throw new Error('the planted mistakes are not what the email shows: ' + JSON.stringify(before));
  await vo2;

  // ---- three marks ---------------------------------------------------------
  d.beat('marks');
  const vo3 = sayOver(d, 'n3');
  for (const [i, n] of NOTES.entries()) {
    const box = await mailBox(d, n.sel);
    await d.moveTo(box.x + Math.min(box.width / 2, 120), box.y + box.height / 2, {ms: 500});
    await d.sleep(200);
    await root.mouse.down(); await root.mouse.up();
    d.sfx('click');
    const field = root.locator('.agnt-outbox-field').nth(i);
    await field.waitFor({timeout: 3000});
    const quote = await root.locator('.agnt-outbox-quote').nth(i).textContent();
    if (quote !== n.text) throw new Error(`mark ${i + 1} is on ${JSON.stringify(quote)}, not ${JSON.stringify(n.text)}`);
    await root.keyboard.type(n.note, {delay: 38});
    await d.sleep(250);
  }
  await vo3;

  // ---- one message ---------------------------------------------------------
  d.beat('send');
  const vo4 = sayOver(d, 'n4');
  await d.click(root.locator('.agnt-outbox-send'), {frame: 'chrome'});
  await root.locator('.agnt-outbox-status', {hasText: 'Sent.'}).waitFor({timeout: 5000});
  await d.sleep(500);
  await terminal(d, true);
  const told = await until('the corrections reached the AI', (s) => s.ai.find((x) => /3 corrections on an email/.test(x.msg || '')), 15000);
  for (const n of NOTES) {
    if (!told.msg.includes(n.note) || !told.msg.includes(JSON.stringify(n.text))) throw new Error(`the AI's message lacks ${JSON.stringify(n)}: ${told.msg}`);
  }
  if (!told.msg.includes('#track')) throw new Error('the AI\'s message has no path to the button: ' + told.msg);
  if ((await msgs()).length !== 1) throw new Error('the AI got more than one message: ' + JSON.stringify(await msgs()));
  console.log('  to the AI:\n' + told.msg);
  await vo4;

  // ---- the fix -------------------------------------------------------------
  d.beat('fix');
  const vo5 = sayOver(d, 'n5');
  await vo5;
  d.mark('w1-a');
  const fixed = await until('the AI checked the new email', (s) => (s.ai.some((x) => x.checked) ? s : null), 20000);
  const check = fixed.ai.find((x) => x.checked);
  if (!check.ok) throw new Error('the AI read the new email and it is still wrong');
  if (/first_name|Totl|e0457b/.test(fixed.template)) throw new Error('the template on disk is not fixed');
  if (fixed.mail.length !== 2 || fixed.mail[0].previous_id !== first.id) throw new Error('the new email is not paired with the first: ' + JSON.stringify(fixed.mail));
  d.mark('w1-b');
  await d.sleep(700);

  // ---- before and after ----------------------------------------------------
  await terminal(d, false);
  const compare = root.locator('.agnt-outbox-banner button', {hasText: 'Compare'});
  await compare.waitFor({timeout: 5000});
  await d.sleep(350);
  await d.click(compare, {frame: 'chrome'});
  await root.waitForFunction((s) => {
    const f = [...document.querySelector('#__devtool-root').shadowRoot.querySelectorAll(s)];
    return f.length === 2 && f.every((x) => x.contentDocument?.querySelector('#greeting'));
  }, MAIL, {timeout: 8000, polling: 100});
  d.beat('compare');
  const vo6 = sayOver(d, 'n6');
  const [was, now] = [await readMail(d, 0), await readMail(d, 1)];
  if (was.greeting !== before.greeting || was.total !== 'Totl') throw new Error('the left side is not the first email: ' + JSON.stringify(was));
  if (now.greeting !== 'Thanks, Rae!' || now.total !== 'Total' || now.button !== 'rgb(29, 63, 187)' || /\{\{/.test(now.all)) throw new Error('the new email is not right: ' + JSON.stringify(now));
  console.log('  after:', JSON.stringify({greeting: now.greeting, total: now.total, button: now.button}));
  await d.moveTo(1500, 620, {ms: 900});
  await vo6;

  await d.say('n7a', {breathMs: 0});
  d.mark('tagline');
  await d.sleep(700);
}
