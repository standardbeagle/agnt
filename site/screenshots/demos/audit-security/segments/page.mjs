// "A customer typed that button." agnt's security audit on a synthetic order
// desk. One take against the real agnt stack: the scripted AI runs
// window.__devtool.auditSecurity() through PROXY EXEC, edits the working copy,
// reloads and runs it again. The audit fetches the page's own script files in
// the background and says so in its `note` until they are read, so the film
// repeats the call until the note is gone, before and after the fix. Findings
// and scores on screen are read live; the take throws when they do not match
// the voice. The key and the token are fake.
import {COOKIE, resetWorkCopy, WORK} from '../upstream.mjs';
import {applyEdits, execJSON, reload} from './shared.mjs';

const LANE = 600;
const ready = () => document.body.dataset.ready === '1';
const J = 'app.js';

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
  [J, "document.getElementById('note-body').innerHTML = note.text;", "document.getElementById('note-body').textContent = note.text;"],
  [J, "addEventListener('message', (msg) => {\n  document.querySelector('#pay p').textContent = msg.data.status;", "addEventListener('message', (event) => {\n  if (event.origin !== 'https://reader.copperline.example') return;\n  document.querySelector('#pay p').textContent = event.data.status;"],
  [J, "// Keep people signed in\nlocalStorage.setItem('session_token', 'demo-session');", "// Sign-in: the server sets an HttpOnly cookie; clear the old copy\nlocalStorage.removeItem('session_token');\nfetch('/api/session', { method: 'POST' });"],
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
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForFunction(ready, undefined, {timeout: 20000});
  await audit(d);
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

  const vo1 = d.say('n1', {wait: false});
  d.push('.orders', {scale: 1.05, ms: 3400});
  await d.sleep(3600);
  await d.focus('#note', {scale: 1.7, ms: 1100});
  if (await buttons() !== 1) throw new Error('the note should render a button');
  await vo1;
  d.beat('typed');
  const vo2 = d.say('n2', {wait: false});
  await d.label('#note-body button', 'typed by a customer', {tone: 'bad'});
  await d.sleep(2300);
  await d.label('#note-body', 'should be: plain text', {tone: 'warn', only: true});
  await vo2;

  await d.clearLabels();
  d.unfocus({ms: 600, wait: false});
  const vo3 = d.say('n3', {wait: false});
  await d.lane(LANE, {fit: 'scale'});
  await d.badge('agnt', 'wraps your AI coding tools · a live view of your browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await d.sleep(3300);
  await show({t: 'user', s: 'is this page safe to launch?'}, {t: 'call', s: 'proxy exec  auditSecurity()'});
  const a0 = await audit(d);
  console.log('  before:', JSON.stringify(a0));
  const has = (a, t) => a.issues.some((x) => x.type === t);
  if (a0.grade !== 'F' || a0.stats.critical !== 2) throw new Error(`the voice says F with two critical; measured ${a0.grade}, ${a0.stats.critical}`);
  for (const t of ['exposed-secret', 'eval-usage', 'insecure-storage', 'postmessage-no-origin', 'xss-vector', 'clickjacking']) if (!has(a0, t)) throw new Error('missing finding: ' + t);
  await vo3;

  d.beat('grade');
  const vo4 = d.say('n4', {wait: false});
  await show({t: 'err', s: `grade ${a0.grade} · ${a0.score}/100`});
  for (const x of a0.issues) { await show({t: x.severity === 'warning' ? 'warn' : 'err', s: `${x.severity}  ${x.type}`}); await d.sleep(330); }
  await d.score('Security  {n}/100', a0.score, {tone: 'bad'});
  await vo4;

  const vo5 = d.say('n5', {wait: false});
  await show({t: 'note', s: ''}, {t: 'call', s: 'Read app.js'}, {t: 'err', s: "api_key: 'copperline-demo-…'"});
  await d.label('#pay', 'payment key in the page’s code', {tone: 'bad'});
  await d.sleep(3300);
  await show({t: 'err', s: 'discount: eval(formula)'});
  await d.label('td:last-child', 'discount runs as code', {tone: 'bad', only: true});
  await vo5;
  const vo6 = d.say('n6', {wait: false});
  await show({t: 'err', s: "localStorage 'session_token'"});
  await d.label('.who', 'sign-in token in browser storage', {tone: 'bad', only: true});
  await d.sleep(2500);
  await show({t: 'err', s: "on 'message': any origin"});
  await d.label('#pay p', 'listens to any website', {tone: 'bad', only: true});
  await vo6;

  await d.clearLabels();
  d.beat('fix');
  const vo7 = d.say('n7', {wait: false});
  applyEdits(WORK, FIX);
  await show({t: 'note', s: ''}, {t: 'call', s: 'Edit app.js'}, {t: 'ok', s: '+ payments go to /api/charge'});
  await d.sleep(1500);
  await show({t: 'ok', s: '+ price × percent, no eval'});
  await d.sleep(1500);
  await show({t: 'ok', s: '+ check event.origin'}, {t: 'ok', s: '+ token cookie, not storage'});
  await d.sleep(1300);
  await show({t: 'ok', s: '+ notes as textContent'});
  const signedIn = d.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/session', {timeout: 20000});
  signedIn.catch(() => {});          // a failed reload reports first
  await reload(d, ready);
  await proveCookie(d, await signedIn);
  await vo7;

  const a1 = await audit(d);
  console.log('  after:', JSON.stringify(a1));
  if (a1.grade !== 'A') throw new Error('the voice says A; measured ' + a1.grade + ' ' + JSON.stringify(a1.issues));
  if (a1.issues.length !== 1 || a1.issues[0].type !== 'clickjacking') throw new Error('the voice says one warning left, about embedding: ' + JSON.stringify(a1.issues));
  if (await buttons() !== 0) throw new Error('the note still renders a button');
  d.beat('after');
  const vo8 = d.say('n8', {wait: false});
  await show({t: 'note', s: ''}, {t: 'call', s: 'reload · auditSecurity()'}, {t: 'ok', s: `${a0.score} → ${a1.score}/100`});
  await d.score('Security  {n}/100', a1.score, {tone: 'good'});
  await d.badge(`${a0.grade} → ${a1.grade}`, `${a0.score} → ${a1.score}, same page, same audit`, {mode: 'stamp', at: 'bottom', tone: 'good', holdMs: 3000});
  await d.label('#note-body', 'plain text', {tone: 'good'});
  await vo8;
  const vo9 = d.say('n9', {wait: false});
  await show({t: 'warn', s: 'left: embedding in other sites'});
  await d.focus('#note', {scale: 1.35, ms: 900});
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
