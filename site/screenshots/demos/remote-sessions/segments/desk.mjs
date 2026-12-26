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
  const drift = d.push('#desk', {scale: 1.035, ms: 12000});
  drift.catch(() => {});
  const vo0 = d.say('n0', {wait: false});
  await d.sleep(2200);
  await d.badge('the job', '12 checkout test files to move to the new cart', {mode: 'stamp', at: 'middle', holdMs: 3800, sfx: false});
  await d.sleep(4600);
  await typeIn(d, 1, CMD);
  await until('agnt ssh connected and the session exists on devbox', (s) => s.conns >= 1 && s.sessions >= 1, 25000, true);
  await vo0;

  // What agnt is, and who owns the session.
  const vo1 = d.say('n1', {wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, keeps their sessions on the dev box', {mode: 'stamp', at: 'bottom', holdMs: 3800, sfx: false});
  await vo1;
  d.beat('connected');
  const vo1b = d.say('n1b', {wait: false});
  await d.sleep(500);
  await typeIn(d, 1, 'agnt run claude');
  await until('the AI session started on devbox', (s) => s.progress.total > 0, 15000);
  await d.sleep(3000); // the label comes with its words
  await d.badge('session harbor-shop', 'owned by agnt on the dev box, not by your laptop', {mode: 'stamp', at: 'bottom', holdMs: 5000, sfx: false});
  await vo1b;
  await until('the AI has migrated two files', (s) => s.progress.done >= 2, 20000);
  await d.clearLabels();

  // The Wi-Fi drops: the relay cuts the real TCP link.
  d.beat('drop');
  const before = (await state()).progress.done;
  await post('/drop?ms=9000');
  const vo2 = d.say('n2', {wait: false});
  await d.label('#pill', 'TCP link cut', {tone: 'bad'});
  await vo2;
  const vo3 = d.say('n3', {wait: false});
  await until('the link is restored', (s) => s.link === 'up', 15000);
  await d.clearLabels(); // the pill is green again; agnt ssh is still backing off
  const back = await until('agnt ssh reconnected through the restored link', (s) => s.link === 'up' && s.conns >= 1, 30000);
  await vo3;
  await d.clearLabels();

  // Back: same session, and the work that ran while the link was down.
  d.beat('back');
  const vo4 = d.say('n4', {wait: false});
  const now = (await state()).progress.done;
  const offline = now - before;
  if (offline < 2) throw new Error(`no progress while the link was down (before ${before}, now ${now}, reconnect state ${JSON.stringify(back)})`);
  await d.sleep(2000);
  await d.badge(files(offline), 'migrated while the link was down', {tone: 'good', mode: 'stamp', at: 'bottom', holdMs: 4200, sfx: false});
  await vo4;
  await d.clearLabels();

  // Close the terminal: ttyd hangs up the shell and agnt ssh with it.
  d.beat('crash');
  const vo5 = d.say('n5', {wait: false});
  await d.sleep(2400);
  await d.page.evaluate(() => window.closeTerm());
  const gone = await until('the client is gone and the session still runs on devbox', (s) => s.conns === 0 && s.sessions >= 1, 15000, true);
  const atClose = gone.progress.done;
  await vo5;

  // A new terminal, the same command, the same session.
  d.beat('reattach');
  const vo6 = d.say('n6', {wait: false});
  await d.sleep(500);
  await d.page.evaluate(() => window.openTerm('Terminal — new window'));
  await termReady(d, 2);
  await typeIn(d, 2, CMD);
  await until('the new terminal reattached', (s) => s.conns >= 1, 25000);
  const re = await state(true);
  if (re.sessions !== 1) throw new Error(`expected exactly one harbor-shop session on devbox after reattach, saw ${re.sessions}`);
  const closed = re.progress.done - atClose;
  await d.badge('same session', closed > 0 ? `${files(closed)} done while no terminal was open` : 'its scrollback replayed', {tone: 'good', mode: 'stamp', at: 'bottom', holdMs: 3000, sfx: false});
  await vo6;

  // The last file lands live in the reattached terminal.
  await d.clearLabels();
  d.beat('done');
  const vo6b = d.say('n6b', {wait: false});
  if (re.progress.total !== 12) throw new Error(`narration says twelve files, the stub has ${re.progress.total}`);
  await post('/finish');
  await until('the migration finished', (s) => s.progress.finished, 15000);
  await d.sleep(1300);
  await d.badge(`all ${re.progress.total} files`, 'migrated on the dev box', {tone: 'good', mode: 'stamp', at: 'bottom', holdMs: 9000});
  await vo6b;

  const vo7 = d.say('n7a', {wait: false, breathMs: 0}).then((r) => { d.mark('tagline'); return r; });
  await vo7;
  await d.sleep(700);
}
