// One take at your desk, setting up and maintaining your own project's
// .agnt.kdl. Real throughout: `agnt init` with the scripted AI stand-in given
// agnt's own setup prompt, `agnt allow`, `agnt run claude` starting the app's
// processes, and agnt's built-in config editor. The take reads the stage's
// /state (processes and sockets from /proc, the file on disk, agnt's approval
// record) and throws when a claim does not hold. Waits for a session to close,
// for the last start and for the panel view to open are cut at assembly ("keep" in demo.json).
const STATE = 'http://127.0.0.1:8261/state?full=1';

const state = async () => (await fetch(STATE, {cache: 'no-store'})).json();
const until = async (what, pred, ms) => {
  const t0 = Date.now();
  let s;
  while (Date.now() - t0 < ms) {
    s = await state();
    if (pred(s)) return s;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`${what}: not seen within ${ms} ms; last state ${JSON.stringify(s)}`);
};
const APP = ['api', 'worker', 'web', 'mail'];
const assertNothingRuns = (s, when) => {
  const ran = APP.filter((n) => s[n]);
  if (s.proxy) ran.push('proxy');
  if (ran.length) throw new Error(`${when}: expected nothing from .agnt.kdl to run, but found ${ran.join(', ')}`);
};
const assertLoopback = (s) => {
  for (const [port, addr] of Object.entries(s.listening)) if (addr && addr !== '127.0.0.1') throw new Error(`port ${port} listens on ${addr}`);
};

const view = (d, v) => d.page.evaluate((x) => window.view(x), v);
const spot = async (d, ...res) => {
  const ok = await d.page.evaluate((r) => window.spot(...r), res);
  if (res.length && !ok) throw new Error(`no line of .agnt.kdl matches ${res.join(', ')}`);
};
// Type into the terminal without clicking it: the pointer stays parked in the
// empty corner of the side panel, off the terminal text and the caption band.
const term = (d) => d.page.frameLocator('#term1');
const focusTerm = (d) => term(d).locator('.xterm-helper-textarea').focus();
// agnt must never call this project empty while it is being set up. A watcher
// inside the terminal's own page reads the screen every 50 ms for the whole
// take; it also has to have seen known text, so a blind watcher fails too.
const termFrame = async (d) => (await d.page.locator('#term1').elementHandle()).contentFrame();
const watchScreen = async (d) => (await termFrame(d)).evaluate(() => {
  const w = (window.__seen = {empty: '', known: false, errors: ''});
  setInterval(() => {
    const b = window.term.buffer.active;
    let s = '';
    for (let i = 0; i < window.term.rows; i++) s += (b.getLine(b.viewportY + i)?.translateToString(true) ?? '') + '\n';
    if (/Wrote \.agnt\.kdl/.test(s)) w.known = true;
    const m = s.match(/.*empty project.*/i);
    if (m && !w.empty) w.empty = m[0];
    const e = s.match(/.*(■|process exited).*/); // ■: running with errors
    if (e && !w.errors) w.errors = e[0];
  }, 50);
});
const assertNeverEmpty = async (d) => {
  const w = await (await termFrame(d)).evaluate(() => window.__seen);
  if (w.empty) throw new Error(`agnt called the project empty: ${w.empty.trim()}`);
  if (!w.known) throw new Error('the screen watcher never saw the AI\'s "Wrote .agnt.kdl" line, so it proves nothing');
};
// agnt restarting a script itself is neither an error on the status bar nor
// an incident for the AI.
const assertCleanRestart = async (d) => {
  const {errors} = await (await termFrame(d)).evaluate(() => window.__seen);
  if (errors) throw new Error(`agnt shows its own restart as an error: ${errors.trim()}`);
  const {aiExits} = await state();
  if (aiExits) throw new Error(`agnt told the AI about its own restart: ${aiExits.slice(0, 300)}`);
};
const typeIn = async (d, text, {delay = 38} = {}) => {
  await focusTerm(d);
  await d.page.keyboard.type(text, {delay});
  await d.sleep(200);
  await d.page.keyboard.press('Enter');
};
// Ctrl+C ends the AI stand-in and with it the session and its processes.
const closeSession = async (d, cut) => {
  d.mark(`${cut}-a`);
  await focusTerm(d);
  await d.page.keyboard.press('Control+c');
  await until('the session closed and its processes stopped', (s) => s.sessions === 0 && !s.proxy && !APP.some((n) => s[n]), 25000);
  await d.sleep(500);
  await d.page.keyboard.type('clear');
  await d.page.keyboard.press('Enter');
  await d.sleep(400);
  d.mark(`${cut}-b`);
};

export async function setup(d) {
  await d.page.frameLocator('#term1').locator('.xterm-screen').waitFor({timeout: 15000});
  await d.page.waitForTimeout(500);
  assertNothingRuns(await state(), 'before agnt init');
  await watchScreen(d);
  await d.moveTo(1845, 890, {ms: 0});
  return {};
}

export default async function run(d) {
  d.push('#desk', {scale: 1.03, ms: 3600}).catch(() => {});
  const vo0 = d.say('n0', {wait: false});
  await d.sleep(600);
  await typeIn(d, 'ls');
  await vo0;

  d.beat('init');
  d.unfocus({ms: 900, wait: false}).catch(() => {});
  const vo1 = d.say('n1', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, and agnt init sets up a project', {mode: 'stamp', at: 'bottom', holdMs: 3200, sfx: false});
  await typeIn(d, 'agnt init');
  const wrote = await until('the AI got agnt\'s setup prompt and wrote .agnt.kdl', (s) => s.setupPrompt && s.config, 25000);
  if (wrote.approved) throw new Error('a file the AI wrote is already approved');
  await view(d, 'file');
  await vo1;
  await assertNeverEmpty(d);

  // The file, part by part.
  d.beat('scripts');
  const vo2 = d.say('n2', {wait: false});
  await spot(d, '^    (api|worker|web) \\{', '^        (run|ports)');
  await vo2;
  const vo2b = d.say('n2b', {wait: false});
  await spot(d, 'depends-on "api"', 'url-matchers "API');
  await d.label('#hit', 'ready when it prints its URL', {tone: 'info', only: true});
  await vo2b;

  d.beat('extras');
  const vo3 = d.say('n3', {wait: false});
  await spot(d, 'on-start');
  await d.label('#hit', 'hook: loads sample data', {tone: 'info', only: true});
  await vo3;
  const vo3b = d.say('n3b', {wait: false});
  await spot(d, 'auto-restart');
  await d.label('#hit', 'restarts by itself', {tone: 'info', only: true});
  await vo3b;
  const vo3c = d.say('n3c', {wait: false});
  await spot(d, '^proxies', 'script "web"', 'listen-port');
  await d.label('#file div:nth-last-child(6)', 'agnt\'s proxy, on a fixed port', {tone: 'info', only: true});
  await vo3c;
  await d.clearLabels();
  await spot(d);

  // Your AI wrote it; you approve it.
  d.beat('approve');
  const vo4 = d.say('n4', {wait: false});
  assertNothingRuns(await state(), 'after the AI wrote the file');
  await d.label('#chip', 'nothing runs yet', {tone: 'warn', only: true});
  await vo4;
  await d.clearLabels();
  await closeSession(d, 'c1');
  const vo4b = d.say('n4b', {wait: false});
  await typeIn(d, 'agnt allow && git add .agnt.kdl');
  await until('agnt allow approved the file', (s) => s.approved, 8000);
  await d.label('#chip', 'approved by you', {tone: 'good', only: true});
  await vo4b;
  await d.sleep(500);
  await d.clearLabels();

  // One command, everything in order.
  d.beat('run');
  await view(d, 'status');
  const vo5 = d.say('n5', {wait: false});
  await typeIn(d, 'agnt run claude');
  const on = await until('the API, worker, web page and proxy are up', (s) => s.api && s.worker && s.web && s.proxy && s.seeded, 30000);
  const tick = 100; // clock ticks per second on Linux
  for (const n of ['worker', 'web']) {
    if (on[n].start - on.api.start < tick) throw new Error(`${n} started ${on[n].start - on.api.start} ticks after the API: it did not wait for it to be ready`);
  }
  assertLoopback(on);
  console.log(`  order: worker +${(on.worker.start - on.api.start) / tick}s, web +${(on.web.start - on.api.start) / tick}s after the API`);
  await d.label('#r-api', '', {tone: 'good'});
  await vo5;
  await d.clearLabels();

  // An update your AI makes.
  d.beat('ask');
  const vo6 = d.say('n6', {wait: false});
  await typeIn(d, 'add a mail catcher');
  await until('the AI added the mail script', (s) => /\bmail \{/.test(s.config), 8000);
  await d.sleep(1800);
  const edited = await state();
  if (edited.mail) throw new Error('the unapproved mail script is running');
  if (edited.approved) throw new Error('the edited file still counts as approved');
  for (const n of ['api', 'worker', 'web']) if (edited[n]?.pid !== on[n].pid) throw new Error(`${n} did not keep running through the edit`);
  await d.label('#r-mail', '', {tone: 'warn', only: true});
  await vo6;
  await d.clearLabels();

  d.beat('changed');
  await closeSession(d, 'c2');
  const vo6b = d.say('n6b', {wait: false});
  await typeIn(d, 'agnt run claude');
  const told = await until('agnt said the file changed', (s) => /^changed \.agnt\.kdl: its scripts, hooks and proxies were not run/.test(s.aiSaw), 20000);
  console.log('  ai saw:', told.aiSaw);
  await d.sleep(1200);
  assertNothingRuns(await state(), 'changed .agnt.kdl');
  await vo6b;

  d.beat('again');
  await closeSession(d, 'c3');
  const vo7 = d.say('n7', {wait: false});
  await typeIn(d, 'git diff .agnt.kdl', {delay: 30});
  await d.sleep(1500);
  await typeIn(d, 'agnt allow', {delay: 30});
  await until('the change is approved', (s) => s.approved, 8000);
  await d.sleep(300);
  await typeIn(d, 'clear; agnt run claude', {delay: 30});
  await vo7;
  d.mark('up-a'); // the rest of the wait for four processes is cut
  const four = await until('all four scripts and the proxy are up', (s) => APP.every((n) => s[n]) && s.proxy, 30000);
  assertLoopback(four);
  await d.sleep(600); // the panel reads the OS every 300 ms
  d.mark('up-b');
  await d.label('#r-mail', '', {tone: 'good', only: true});
  await d.sleep(1100);
  await d.clearLabels();

  // A small edit in agnt's own editor, applied live.
  d.beat('live');
  d.mark('ov-a');
  await focusTerm(d);
  await d.page.keyboard.press('Control+ArrowRight');
  await d.sleep(900);
  await d.page.keyboard.type(':config', {delay: 40});
  await d.page.keyboard.press('Enter');
  await d.sleep(1200);
  d.mark('ov-b');
  const vo8 = d.say('n8', {wait: false});
  await d.sleep(500);
  for (let i = 0; i < 12; i++) { await d.page.keyboard.press('ArrowDown'); await d.sleep(70); }
  await d.page.keyboard.press('End');
  for (const k of ['Backspace', 'Backspace', '1', '"']) { await d.sleep(220); await d.page.keyboard.press(k); }
  await d.sleep(700);
  await (await termFrame(d)).evaluate(() => { window.__seen.errors = ''; });
  await d.page.keyboard.press('Control+s');
  const live = await until('the saved edit restarted the worker', (s) => s.worker && s.worker.pid !== four.worker.pid && s.worker.every === '1', 20000);
  if (!live.approved) throw new Error('the editor did not keep the approval');
  for (const n of ['api', 'web', 'mail']) if (live[n]?.pid !== four[n].pid) throw new Error(`${n} was restarted too`);
  console.log(`  live edit: worker pid ${four.worker.pid} -> ${live.worker.pid}; the others kept theirs`);
  await vo8;
  const vo8b = d.say('n8b', {wait: false});
  await d.label('#r-worker', '', {tone: 'good', only: true});
  await vo8b;
  await d.clearLabels();

  const vo9 = d.say('n9a', {wait: false, breathMs: 0}).then((r) => { d.mark('tagline'); return r; });
  await vo9;
  await assertNeverEmpty(d);
  await assertCleanRestart(d);
  await d.sleep(700);
}
