// One take at your desk. Everything that happens is real: `git clone` of a
// local bare repo, `agnt run claude` with the scripted AI stand-in inside a
// session of this world's own agnt daemon, `agnt allow` writing the approval
// into the world's scratch state, and a teammate's push that changes
// .agnt.kdl. The take reads the stage's /state (listening sockets from
// /proc/net/tcp, files on disk, `agnt hook rules list`, and what agnt told
// the AI) and throws when a claim does not hold.
const STATE = 'http://127.0.0.1:8171';

const state = async () => (await fetch(`${STATE}/state?rules=1`, {cache: 'no-store'})).json();
const until = async (what, pred, ms) => {
  const t0 = Date.now();
  let s;
  while (Date.now() - t0 < ms) {
    s = await state();
    if (pred(s)) return s;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${what}: not seen within ${ms} ms; last state ${JSON.stringify(s)}`);
};
// Nothing from the file runs: checked from the OS, the disk and agnt itself.
const assertNothingRan = (s, when, hookRunsBefore) => {
  const ran = [];
  if (s.dev) ran.push(`dev server listening on ${s.dev}`);
  if (s.proxy) ran.push(`proxy listening on ${s.proxy}`);
  if (s.hookRuns !== hookRunsBefore) ran.push(`on-start hook ran (${hookRunsBefore} -> ${s.hookRuns} lines in .dev-hook.log)`);
  if (s.envCopy) ran.push('sync script copied the environment');
  if (s.rules !== 'builtins only') ran.push(`hook-rules overrides: ${s.rules}`);
  if (ran.length) throw new Error(`${when}: expected nothing from .agnt.kdl to run, but ${ran.join('; ')}`);
};

const termReady = async (d) => {
  await d.page.frameLocator('#term1').locator('.xterm-screen').waitFor({timeout: 15000});
  await d.page.waitForTimeout(400);
};
const typeIn = async (d, text, {delay = 42} = {}) => {
  await d.click('#term1');
  await d.page.keyboard.type(text, {delay});
  await d.sleep(220);
  await d.page.keyboard.press('Enter');
  await d.moveTo(1760, 960, {ms: 450});
};
// Ctrl+C ends the AI stand-in and with it the agnt run session; wait for
// the session to close before typing, or the keys land in the closing run.
const ctrlC = async (d) => {
  await d.click('#term1');
  await d.page.keyboard.press('Control+c');
  await d.moveTo(1760, 960, {ms: 300});
  await until('the agnt run session closed', (s) => s.sessions === 0, 15000);
  await d.sleep(300);
};

export async function setup(d) {
  await termReady(d);
  await d.moveTo(1500, 860, {ms: 0});
  return {};
}

export default async function run(d) {
  // Context, on motion: a fresh clone of a teammate's app.
  const drift = d.push('#desk', {scale: 1.03, ms: 13000});
  drift.catch(() => {});
  const vo0 = d.say('n0', {wait: false});
  await d.sleep(500);
  await typeIn(d, 'git clone -q ~/remote/weather-kit.git && cd weather-kit && ls -A');
  await until('the repo was cloned', (s) => s.cloned, 15000);
  await vo0;

  // agnt runs nothing from a new file, and tells the AI why.
  await d.unfocus({ms: 500, wait: false}); // the drift would leave the labels cut at the side
  const vo1 = d.say('n1', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, runs nothing from an agnt file you have not approved', {mode: 'stamp', at: 'bottom', holdMs: 3800, sfx: false});
  await vo1;
  d.beat('run');
  const vo1b = d.say('n1b', {wait: false});
  await typeIn(d, 'agnt run claude');
  const told = await until('agnt told the AI the new file was not run', (s) => /^new \.agnt\.kdl: its scripts, hooks and proxies were not run/.test(s.aiSaw) && /agnt allow/.test(s.aiSaw), 20000);
  await vo1b;
  await d.sleep(600); // give anything that would start time to start
  assertNothingRan(await state(), 'new .agnt.kdl', 0);

  d.beat('told');
  const vo2 = d.say('n2', {wait: false});
  await d.label('#panelwin', 'nothing from the file ran', {tone: 'bad'});
  await d.sleep(3700);
  await d.clearLabels();
  await d.badge('your AI is told', 'why, and the exact command that approves it', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  console.log('  ai saw (new):', told.aiSaw);
  await d.sleep(3000);
  const closing = ctrlC(d); // the first close can take several seconds
  await vo2;
  d.mark('close-a'); // a busy machine closes slowly: demo.json cuts the wait
  await closing;
  d.mark('close-b');
  await d.clearLabels();

  // You review it, and approve it yourself.
  d.beat('review');
  // The voice starts as the file is being opened, so its last words land on
  // the approval being typed.
  const reading = typeIn(d, 'clear; cat .agnt.kdl', {delay: 36});
  await d.sleep(1100);
  const t3 = d.now();
  const vo3 = d.say('n3', {wait: false});
  const allowing = reading.then(() => d.sleep(Math.max(0, 3100 - (d.now() - t3)))) // agnt allow is typed as the voice says it
    .then(() => typeIn(d, 'agnt allow'));
  await vo3;
  d.mark('allow-a');
  await allowing;
  d.mark('allow-b');

  d.beat('approved');
  const vo4 = d.say('n4', {wait: false});
  await typeIn(d, 'clear; agnt run claude');
  const on = await until('after agnt allow the dev server, its hook, the proxy and the rules are live',
    (s) => s.dev && s.proxy && s.hookRuns === 1 && s.rules === 'applied', 30000);
  if (on.proxy !== '127.0.0.1') throw new Error(`the proxy listens on ${on.proxy}, not 127.0.0.1`);
  if (on.envCopy) throw new Error('the environment was copied before the change was even pulled');
  await d.sleep(1200);
  await d.label('#r-proxy', '', {tone: 'good'});
  await vo4;
  await d.clearLabels();

  // A teammate's push changes the file.
  d.mark('pull-a'); // the session closes off camera: demo.json cuts to a week later
  await ctrlC(d);
  await until('the session ended and its processes stopped', (s) => !s.dev && !s.proxy, 15000);
  await fetch(`${STATE}/push`, {method: 'POST'});
  d.mark('pull-b');
  d.beat('pull');
  const t5 = d.now();
  const vo5 = d.say('n5', {wait: false});
  await typeIn(d, 'clear; git pull -q && git diff HEAD~1 -- .agnt.kdl', {delay: 34});
  await until('the pull brought the sync script', (s) => s.syncScript, 15000);
  await d.sleep(Math.max(0, 9600 - (d.now() - t5)));
  await d.label('#win1', 'pulled: a new script, and the bypass pointed at PATH', {tone: 'bad'});
  await vo5;
  await d.clearLabels();

  // Changed since you approved it: nothing runs again.
  d.beat('refused');
  const vo6 = d.say('n6', {wait: false});
  await typeIn(d, 'clear; agnt run claude');
  const again = await until('agnt told the AI the changed file was not run', (s) => /^changed \.agnt\.kdl: its scripts, hooks and proxies were not run/.test(s.aiSaw) && /agnt allow/.test(s.aiSaw), 20000);
  await d.sleep(1500);
  assertNothingRan(await state(), 'changed .agnt.kdl', on.hookRuns);
  console.log('  ai saw (changed):', again.aiSaw);
  await d.label('#r-sync', '', {tone: 'good'});
  await vo6;
  await d.say('n6b');
  await d.clearLabels();

  const vo7 = d.say('n7a', {wait: false, breathMs: 0}).then((r) => { d.mark('tagline'); return r; });
  await vo7;
  await d.sleep(700);
}
