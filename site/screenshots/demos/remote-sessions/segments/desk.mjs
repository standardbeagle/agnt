// One take on the laptop's desk. Everything that happens to the session is
// real: `agnt ssh` connects to devbox (a real sshd) through a relay, `agnt run
// claude` starts the scripted AI stub inside the session devbox's agnt daemon
// owns, the relay cuts the TCP link (the "Wi-Fi drop"), agnt ssh reconnects on
// its own backoff, the terminal window is closed (ttyd hangs up the client),
// and a fresh `agnt ssh` reattaches. The take reads the stage's /state (the
// relay, the stub's progress file, devbox's own session list) and throws when
// a claim does not hold.
const STATE = 'http://127.0.0.1:8131';
const CMD = 'agnt ssh devbox:/tmp/harbor-shop';

const state = async (sessions = false) => (await fetch(`${STATE}/state${sessions ? '?sessions=1' : ''}`, {cache: 'no-store'})).json();
const post = (p) => fetch(STATE + p, {method: 'POST'});
const until = async (what, pred, ms, sessions = false) => {
  const t0 = Date.now();
  let s;
  while (Date.now() - t0 < ms) {
    s = await state(sessions);
    if (pred(s)) return s;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`${what}: not seen within ${ms} ms; last state ${JSON.stringify(s)}`);
};

const termReady = async (d, n) => {
  const f = d.page.frameLocator('#term' + n);
  await f.locator('.xterm-screen').waitFor({timeout: 15000});
  await d.page.waitForTimeout(400);
};
const typeIn = async (d, n, text) => {
  await d.click('#term' + n);
  await d.page.keyboard.type(text, {delay: 48});
  await d.sleep(250);
  await d.page.keyboard.press('Enter');
  // Park the pointer in the empty corner, off the output.
  await d.moveTo(1760, 900, {ms: 500});
};
const files = (n) => `${n} more ${n === 1 ? 'file' : 'files'}`;

export async function setup(d) {
  await termReady(d, 1);
  await d.moveTo(1500, 820, {ms: 0});
  return {};
}

export default async function run(d) {
  // Context, on motion: the laptop's terminal and the command that reaches the dev box.
  const drift = d.push('#desk', {scale: 1.035, ms: 3600});
  drift.catch(() => {});
  const vo0 = d.say('n0', {wait: false});
  await d.sleep(900);
  await typeIn(d, 1, CMD);
  await until('agnt ssh connected and the session exists on devbox', (s) => s.conns >= 1 && s.sessions >= 1, 25000, true);
  await vo0;

  // What agnt is, and who owns the session.
  d.beat('connected');
  const vo1 = d.say('n1', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools · keeps their sessions on the dev box', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await d.sleep(600);
  await typeIn(d, 1, 'agnt run claude');
  await until('the AI session started on devbox', (s) => s.progress.total > 0, 15000);
  await d.label('#win1', 'session harbor-shop · owned by the dev box\'s agnt daemon', {tone: 'info'});
  await vo1;
  await until('the AI has migrated two files', (s) => s.progress.done >= 2, 20000);
  await d.clearLabels();

  // The Wi-Fi drops: the relay cuts the real TCP link.
  d.beat('drop');
  const before = (await state()).progress.done;
  await post('/drop?ms=4500');
  const vo2 = d.say('n2', {wait: false});
  await d.label('#pill', 'TCP link cut', {tone: 'bad'});
  await vo2;
  const vo3 = d.say('n3', {wait: false});
  const back = await until('agnt ssh reconnected through the restored link', (s) => s.link === 'up' && s.conns >= 1, 30000);
  await vo3;
  await d.clearLabels();

  // Back: same session, and the work that ran while the link was down.
  d.beat('back');
  const vo4 = d.say('n4', {wait: false});
  const now = (await state()).progress.done;
  const offline = now - before;
  if (offline < 1) throw new Error(`no progress while the link was down (before ${before}, now ${now}, reconnect state ${JSON.stringify(back)})`);
  await d.label('#win1', `${files(offline)} migrated while the link was down`, {tone: 'good'});
  await vo4;
  await d.clearLabels();

  // Close the terminal: ttyd hangs up the shell and agnt ssh with it.
  d.beat('crash');
  const vo5 = d.say('n5', {wait: false});
  await d.page.evaluate(() => window.closeTerm());
  const gone = await until('the client is gone and the session still runs on devbox', (s) => s.conns === 0 && s.sessions >= 1, 15000, true);
  const atClose = gone.progress.done;
  await vo5;

  // A new terminal, the same command, the same session.
  d.beat('reattach');
  const vo6 = d.say('n6', {wait: false});
  await d.page.evaluate(() => window.openTerm('Terminal — new window'));
  await termReady(d, 2);
  await typeIn(d, 2, CMD);
  await until('the new terminal reattached', (s) => s.conns >= 1, 25000);
  const re = await state(true);
  if (re.sessions !== 1) throw new Error(`expected exactly one harbor-shop session on devbox after reattach, saw ${re.sessions}`);
  const closed = re.progress.done - atClose;
  await d.label('#win2', closed > 0 ? `same session · ${files(closed)} done while no terminal was open` : 'same session · its scrollback replayed', {tone: 'good'});
  await vo6;

  // The last file lands live in the reattached terminal.
  await post('/finish');
  await until('the migration finished', (s) => s.progress.finished, 15000);
  await d.clearLabels();
  d.beat('done');
  const vo6b = d.say('n6b', {wait: false});
  await d.label('#win2', `all ${re.progress.total} files migrated on the dev box`, {tone: 'good'});
  await vo6b;

  const vo7 = d.say('n7a', {wait: false, breathMs: 0}).then((r) => { d.mark('tagline'); return r; });
  await vo7;
  await d.sleep(700);
}
