// "A customer typed that button." agnt's security audit on a synthetic order
// desk. A customer first types a button into a delivery note on their order
// page; it is POSTed to the upstream and stored, and the desk draws it as a
// working button. One take against the real agnt stack: the scripted AI runs
// window.__devtool.auditSecurity() through PROXY EXEC, edits the working copy,
// reloads and runs it again. The audit fetches the page's own script files in
// the background and says so in its `note` until they are read, so the film
// repeats the call until the note is gone, before and after the fix. Findings
// and scores on screen are read live; the take throws when they do not match
// the voice. The key and the token are fake.
//
// agnt's audit flags the HTML sink (innerHTML: xss-vector). It does not look
// for input validation, so the voice says Claude adds the form and API checks,
// and the take proves each layer stops the same payload: the form sends no
// request, the API answers 400, and the note stored before the fix is drawn as
// text. The issue names on the labels are the common names of the finding
// types the audit reported in this take (the take throws if one is missing).
import {COOKIE, readNotes, resetWorkCopy, WORK} from '../upstream.mjs';
import {applyEdits, execJSON, reload} from './shared.mjs';

const LANE = 600;
const ready = () => document.body.dataset.ready === '1';
const J = 'app.js';
const PAYLOAD = 'Side door please. <button>Refund £270</button>';
const NAME = {
  'exposed-secret': 'Exposed secret: a key in the page’s code',
  'eval-usage': 'Code injection: eval runs the formula',
  'insecure-storage': 'Token in localStorage: any script can read it',
  'postmessage-no-origin': 'postMessage with no origin check',
  'xss-vector': 'Stored XSS: HTML drawn as code',
};

// Navigate agnt's content frame to another page of the app, keeping the frame
// marker the proxy uses to serve it in place.
const open = async (d, p) => {
  await d.cf().evaluate((p) => { const u = new URL(location.href); u.pathname = p; setTimeout(() => location.assign(u.href), 30); }, p);
  await d.sleep(450);
  await d.cf().waitForFunction((p) => location.pathname === p && document.body && document.body.dataset.ready === '1'
    && !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), p, {timeout: 15000});
};
const posts = [];

const audit = async (d) => {
  for (let i = 0; i < 20; i++) {
    const r = await execJSON(d, `(function(){ var r = window.__devtool.auditSecurity({raw:true, detailLevel:'full'});
      return {score: r.score, grade: r.grade, note: r.note || '', stats: r.stats,
        issues: r.allIssues.map(function(x){return {type: x.type, severity: x.severity, count: x.count || 1, message: x.message}})}; })()`);
    if (!r.note) return r;
    await d.sleep(250);
  }
  throw new Error('the audit never finished reading the page scripts');
};

const FIX = [
  [J, "// Payments\nconst PAYMENTS = { api_key: 'copperline-demo-not-a-real-key' };\n", `// Payments: the server holds the key
document.querySelector('#pay button').addEventListener('click', async () => {
  const paid = await fetch('/api/charge', { method: 'POST' }).then((r) => r.json());
  document.querySelector('#pay p').textContent = paid.status;
});
`],
  [J, "// Discounts are typed as a formula, such as 168 * 0.9\nconst discount = (formula) => eval(formula);", '// Discounts: a price and a percentage\nconst discount = (price, percent) => Number(price) * (1 - Number(percent) / 100);'],
  [J, /document\.getElementById\('rows'\)[\s\S]*?\.join\(''\);/, `for (const order of orders) {
  const row = document.getElementById('rows').insertRow();
  for (const text of order) row.insertCell().textContent = text;
}`],
  [J, "document.getElementById('note-body').innerHTML = note.cafe + ': ' + note.text;", "document.getElementById('note-body').textContent = note.cafe + ': ' + note.text;"],
  [J, "addEventListener('message', (msg) => {\n  document.querySelector('#pay p').textContent = msg.data.status;", "addEventListener('message', (event) => {\n  if (event.origin !== 'https://reader.copperline.example') return;\n  document.querySelector('#pay p').textContent = event.data.status;"],
  [J, "// Keep people signed in\nlocalStorage.setItem('session_token', 'demo-session');", "// Sign-in: the server sets an HttpOnly cookie; clear the old copy\nlocalStorage.removeItem('session_token');\nfetch('/api/session', { method: 'POST' });"],
];

// The two layers agnt's audit does not check, added by the scripted AI.
const VALIDATE = [
  ['order.js', "  const text = document.getElementById('note-text').value;\n", `  const text = document.getElementById('note-text').value;
  if (/[<>]/.test(text)) {
    status.className = 'error';
    status.textContent = 'Notes can’t contain < or >. Please use plain words.';
    return;
  }
`],
  ['server/notes.mjs', '  return null;\n}', `  if (typeof note.text !== 'string' || !note.text.trim()) return 'A note needs some text.';
  if (note.text.length > 500) return 'Notes are limited to 500 characters.';
  if (/[<>]/.test(note.text)) return 'Notes can’t contain < or >.';
  return null;
}`],
];

// The sign-in claim, proven: the token has left storage, the server's response
// set an HttpOnly cookie, page scripts can't see it, and a payment is accepted
// with it and refused without it.
const proveCookie = async (d, response) => {
  const set = (await response.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie').map((h) => h.value).find((v) => v.startsWith(COOKIE + '='));
  if (!set || !/;\s*HttpOnly/i.test(set) || !/;\s*SameSite=Lax/i.test(set)) throw new Error('no HttpOnly, SameSite=Lax session cookie in the response: ' + String(set).replace(/=[^;]*/, '=…'));
  const jar = (await d.page.context().cookies()).find((c) => c.name === COOKIE);
  if (!jar || !jar.httpOnly || jar.sameSite !== 'Lax') throw new Error('the browser did not keep the HttpOnly cookie');
  const seen = await d.cf().evaluate(async () => ({token: localStorage.getItem('session_token'), cookie: document.cookie,
    charge: (await fetch('/api/charge', {method: 'POST'})).status}));
  if (seen.token !== null) throw new Error('session_token is still in localStorage');
  if (seen.cookie.includes(COOKIE)) throw new Error('document.cookie can see the session cookie');
  const without = (await fetch(new URL('/api/charge', d.env.PROXY_URL), {method: 'POST'})).status;
  if (seen.charge !== 200 || without !== 401) throw new Error(`payment with the cookie: ${seen.charge}, without: ${without}; expected 200 and 401`);
  console.log('  cookie: HttpOnly, SameSite=Lax, hidden from scripts; payment with it 200, without it 401');
};

export async function setup(d) {
  resetWorkCopy();
  d.page.on('request', (q) => { if (q.method() === 'POST' && new URL(q.url()).pathname === '/api/notes') posts.push(Date.now()); });
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForFunction(ready, undefined, {timeout: 20000});
  await audit(d);
  await open(d, '/order');
  await d.sleep(500);
  return {};
}

export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; }
}

async function film(d) {
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 17}); };
  const buttons = () => d.cf().evaluate(() => document.querySelectorAll('#note-body button').length);

  // The customer's side: a real POST, stored with no checks.
  const vo1 = d.say('n1', {wait: false});
  d.push('.order-card', {scale: 1.06, ms: 5200});
  await d.sleep(5400);
  await d.focus('#note-text', {scale: 1.5, ms: 1000});
  await vo1;
  const vo1b = d.say('n1b', {wait: false});
  await d.sleep(900);
  await d.type('#note-text', PAYLOAD, {delay: 70});
  await d.sleep(700);
  await d.click('#send', {ms: 350});
  await d.cf().waitForFunction(() => document.getElementById('status').className === 'ok', undefined, {timeout: 5000});
  if (readNotes().at(-1).text !== PAYLOAD) throw new Error('the server did not store the note as typed: ' + JSON.stringify(readNotes().at(-1)));
  await d.label('#note-text', 'HTML, typed by a customer', {tone: 'bad'});
  await vo1b;
  await d.clearLabels();
  await d.unfocus({ms: 0});
  await open(d, '/');
  await d.focus('#note', {scale: 1.7, ms: 900});
  if (await buttons() !== 1) throw new Error('the note should render a button');
  d.beat('typed');
  const vo2 = d.say('n2', {wait: false});
  await d.label('#note-body button', 'a working button, from the note', {tone: 'bad'});
  await d.sleep(6000);
  await d.label('#note-body', 'should be: plain text', {tone: 'warn', only: true});
  await vo2;

  await d.clearLabels();
  d.unfocus({ms: 600, wait: false});
  const vo3 = d.say('n3', {wait: false});
  await d.lane(LANE, {fit: 'scale'});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await vo3;
  const vo3b = d.say('n3b', {wait: false});
  await show({t: 'user', s: 'is this page safe to launch?'}, {t: 'call', s: 'audit the security'});
  const a0 = await audit(d);
  console.log('  before:', JSON.stringify(a0));
  const has = (a, t) => a.issues.some((x) => x.type === t);
  if (a0.grade !== 'F' || a0.stats.critical !== 2) throw new Error(`the voice says F with two critical; measured ${a0.grade}, ${a0.stats.critical}`);
  for (const t of ['exposed-secret', 'eval-usage', 'insecure-storage', 'postmessage-no-origin', 'xss-vector', 'clickjacking']) if (!has(a0, t)) throw new Error('missing finding: ' + t);
  await vo3b;

  d.beat('grade');
  const vo4 = d.say('n4', {wait: false});
  await show({t: 'err', s: `grade ${a0.grade} · ${a0.score}/100`});
  for (const x of a0.issues) { await show({t: x.severity === 'warning' ? 'warn' : 'err', s: `${x.severity}  ${x.message}`}); await d.sleep(330); }
  await d.score('Security  {n}/100', a0.score, {tone: 'bad'});
  await vo4;

  const vo5 = d.say('n5', {wait: false});
  await show({t: 'note', s: ''}, {t: 'call', s: 'Read app.js'}, {t: 'err', s: "api_key: 'copperline-demo-…'"});
  await d.label('#pay', NAME['exposed-secret'], {tone: 'bad'});
  await d.sleep(4500);
  await show({t: 'err', s: 'discount: eval(formula)'});
  await d.label('td:last-child', NAME['eval-usage'], {tone: 'bad', only: true});
  await vo5;
  const vo6 = d.say('n6', {wait: false});
  await show({t: 'err', s: "localStorage 'session_token'"});
  await d.label('.who', NAME['insecure-storage'], {tone: 'bad', only: true});
  await d.sleep(3400);
  await show({t: 'err', s: "on 'message': any origin"});
  await d.label('#pay p', NAME['postmessage-no-origin'], {tone: 'bad', only: true});
  await vo6;
  const vo6b = d.say('n6b', {wait: false});
  await show({t: 'warn', s: "note-body.innerHTML = note.text"}, {t: 'warn', s: 'the note arrives from /api/notes'});
  await d.focus('#note', {scale: 1.4, ms: 700});
  await d.label('#note-body', NAME['xss-vector'], {tone: 'bad', only: true});
  await vo6b;
  await d.unfocus({ms: 500});

  await d.clearLabels();
  d.beat('fix');
  const vo7 = d.say('n7', {wait: false});
  applyEdits(WORK, FIX);
  await show({t: 'note', s: ''}, {t: 'call', s: 'Edit app.js'});
  await d.sleep(2300);
  await show({t: 'ok', s: '+ payments go to /api/charge'});
  await d.sleep(1900);
  await show({t: 'ok', s: '+ price × percent, no eval'});
  await d.sleep(1500);
  await show({t: 'ok', s: '+ check event.origin'});
  await d.sleep(2000);
  await show({t: 'ok', s: '+ token cookie, not storage'});
  await d.sleep(2200);
  await show({t: 'ok', s: '+ notes as textContent'});
  await vo7;

  // Validation: the layers agnt's audit doesn't check, added by Claude.
  const vo7b = d.say('n7b', {wait: false});
  applyEdits(WORK, VALIDATE);
  await d.focus('#note', {scale: 1.4, ms: 900});
  await d.sleep(5000);
  await show({t: 'call', s: 'Edit order.js'}, {t: 'ok', s: '+ refuse < and > before sending'});
  await d.sleep(1200);
  await show({t: 'call', s: 'Edit server/notes.mjs'}, {t: 'ok', s: '+ reject < and > with a 400'});
  await vo7b;
  await d.unfocus({ms: 0});

  // Layer 1, the form: the same payload, and no request leaves the page.
  await d.clearLabels();
  await open(d, '/order');
  d.beat('layers');
  const vo8b = d.say('n8b', {wait: false});
  await d.frame(['#note-text', '#send', '#status'], {scale: 1.4, ms: 700});
  const sent = posts.length;
  await d.type('#note-text', PAYLOAD, {delay: 22});
  await d.click('#send', {ms: 300});
  await d.cf().waitForFunction(() => document.getElementById('status').className === 'error', undefined, {timeout: 5000});
  await d.sleep(400);
  const said = await d.cf().evaluate(() => document.getElementById('status').textContent);
  if (posts.length !== sent) throw new Error('the form sent the note anyway');
  if (!/</.test(said)) throw new Error('the form says nothing about markup: ' + said);
  await d.label('#note-text', 'form check: refused, nothing sent', {tone: 'good'});
  await d.sleep(3400);

  // Layer 2, the API: a request that skips the form.
  const before = readNotes().length;
  await show({t: 'note', s: ''}, {t: 'call', s: 'send a script as a note'});
  const api = await execJSON(d, `fetch('/api/notes', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({cafe: 'Juno & Co', text: ${JSON.stringify(PAYLOAD)}})}).then(function(r){ return r.json().then(function(b){ return {status: r.status, error: b.error}; }); })`);
  console.log('  api:', JSON.stringify(api));
  if (api.status !== 400 || !/</.test(api.error || '')) throw new Error('the API took the note: ' + JSON.stringify(api));
  if (readNotes().length !== before) throw new Error('the API stored the note');
  await show({t: 'ok', s: `${api.status}: ${api.error.replace(/\.$/, '')}`});
  await d.badge(`API: ${api.status}`, api.error, {mode: 'stamp', at: 'bottom', tone: 'good', holdMs: 2600});
  await vo8b;

  // Layer 3, the output: the note stored before the fix, drawn as text.
  await d.clearLabels();
  await d.unfocus({ms: 0});
  const signedIn = d.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/session', {timeout: 20000});
  signedIn.catch(() => {});          // a failed navigation reports first
  await open(d, '/');
  await proveCookie(d, await signedIn);
  const a1 = await audit(d);
  console.log('  after:', JSON.stringify(a1));
  if (a1.grade !== 'A') throw new Error('the voice says A; measured ' + a1.grade + ' ' + JSON.stringify(a1.issues));
  if (a1.issues.length !== 1 || a1.issues[0].type !== 'clickjacking') throw new Error('the voice says one warning left, about embedding: ' + JSON.stringify(a1.issues));
  const shown = await d.cf().evaluate(() => document.getElementById('note-body').textContent);
  if (await buttons() !== 0 || !shown.includes(PAYLOAD)) throw new Error('the stored note is not shown as text: ' + shown);
  d.beat('after');
  const vo8 = d.say('n8', {wait: false});
  await d.focus('#note', {scale: 1.35, ms: 700});
  await d.label('#note-body', 'stored before the fix: shown as text', {tone: 'good'});
  await d.sleep(3000);
  await show({t: 'note', s: ''}, {t: 'call', s: 'reload, audit again'});
  await d.sleep(4600); // the A lands with the voice
  await show({t: 'ok', s: `${a0.score} → ${a1.score}/100`});
  await d.score('Security  {n}/100', a1.score, {tone: 'good'});
  await d.badge(`${a0.grade} → ${a1.grade}`, `${a0.score} → ${a1.score}, same page, same audit`, {mode: 'stamp', at: 'bottom', tone: 'good', holdMs: 3000});
  await vo8;
  const vo9 = d.say('n9', {wait: false});
  await show({t: 'warn', s: `left: ${a1.issues[0].message}`});
  await d.clearLabels();
  await d.unfocus({ms: 700});
  await vo9;

  await d.clearLabels();
  await d.unhud();
  await d.unpill();
  d.unfocus({ms: 600, wait: false});
  await d.lane(0, {ms: 600});
  await d.hideCursor();
  const vo10 = d.say('n10a', {wait: false, breathMs: 0});
  await d.push('.orders', {scale: 1.06, ms: 2000});
  await vo10;
  d.mark('tagline');
  await d.sleep(700);
}
