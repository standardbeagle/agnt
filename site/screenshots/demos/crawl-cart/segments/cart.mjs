// A made-up tea shop's cart, worked through from a model by `agnt crawl run`.
// Real: the shop, its model, both crawl runs in their own Chromium, the failing
// steps, the edit on disk, and the same steps done by hand in the page. The
// tries on screen are drawn from the run's own files. The only stand-in is the
// AI. Every claim in the narration is checked here; the take throws if the first
// run does not find the fault or the fixed shop does not pass with the same seed.
import {state, until, sayOver, TTY} from './shared.mjs';

const LANE = 1010;
const WORDS = {'add-tea': 'add', 'use-code': 'code', 'remove-tea': 'remove', undo: 'undo', 'check-out': 'check out'};
const BREAKS = ['add-tea', 'use-code', 'remove-tea', 'undo'];
const fail = (what, x) => { throw new Error(`${what}: ${typeof x === 'string' ? x : JSON.stringify(x)}`); };
const crawls = (s) => s.ai.filter((x) => x.ran);

export async function setup(d) {
  await d.cf().waitForSelector('#nothing', {timeout: 15000});
  const s = await state();
  for (const k of ['shop', 'proxy']) if (s[k] !== '127.0.0.1') fail(`${k} is not on loopback`, String(s[k]));
  if (s.runs.length) fail('a crawl ran before the take', s.runs.map((r) => r.summary));
  await d.page.evaluate(([src, w, z]) => {
    const t = document.createElement('iframe');
    t.id = '__cc_term'; t.name = '__cc_term'; t.src = src;
    t.style.cssText = `position:fixed;left:0;top:0;width:${w / z}px;height:100%;border:0;background:#0b0e14;z-index:2147483646;transform:translateX(-102%);transition:transform .45s cubic-bezier(.2,.8,.2,1);box-shadow:0 0 40px #0007;`;
    const p = document.createElement('div');
    p.id = '__cc_sheet';
    p.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#10141d;color:#d7dce5;box-sizing:border-box;padding:26px 44px;font:20px/1.4 "Segoe UI",Roboto,"Helvetica Neue",sans-serif;opacity:0;pointer-events:none;transition:opacity .35s;';
    document.documentElement.append(t, p);
  }, [TTY, LANE, d.uiZoom]);
  await d.page.frameLocator('#__cc_term').locator('.xterm-screen').waitFor({timeout: 15000});
  await d.moveTo(1300, 860, {ms: 0});
  return {};
}

const terminal = (d, on) => d.page.evaluate((x) => { document.getElementById('__cc_term').style.transform = x ? 'none' : 'translateX(-102%)'; }, on);
const sheet = (d, on) => d.page.evaluate((x) => { document.getElementById('__cc_sheet').style.opacity = x ? 1 : 0; }, on);

// The file itself: the three actions the story needs, as written.
const drawModel = async (d, text) => {
  const block = (name) => {
    const b = text.match(new RegExp(`^    action "${name}" \\{\\n[\\s\\S]*?^    \\}`, 'm'))?.[0];
    if (!b) fail('the model has no action', name);
    return b.split('\n').filter((l) => !/^\s*(roles|control) /.test(l)).map((l) => l.slice(4));
  };
  const lines = ['use-code', 'remove-tea', 'undo'].flatMap((n, i) => [...(i ? [''] : []), ...block(n)]);
  const hot = lines.lastIndexOf('    move from="RemovedWithCode" to="WithCode" { set "total" 1900; }');
  if (hot < 0) fail('the undo line is not in the model', text);
  await d.page.evaluate(([lines, hot]) => {
    const p = document.getElementById('__cc_sheet');
    p.replaceChildren();
    const h = document.createElement('div');
    h.textContent = 'models/cart.kdl'; h.style.cssText = 'color:#8b95a9;font-size:20px;margin-bottom:12px;';
    p.append(h);
    for (const [i, l] of lines.entries()) {
      const e = document.createElement('div');
      e.style.cssText = 'font:23px/1.6 "JetBrains Mono","DejaVu Sans Mono",Menlo,Consolas,monospace;white-space:pre;padding:0 10px;border-radius:6px;width:max-content;transition:background .4s,color .4s,opacity .4s;';
      for (const part of l.split(/("[^"]*"|\b\d+\b)/)) {
        const s = document.createElement('span');
        s.textContent = part;
        if (/^"/.test(part)) s.style.color = '#8fd3a8'; else if (/^\d+$/.test(part)) s.style.color = '#f3c969';
        e.append(s);
      }
      if (i === hot) e.dataset.hot = '';
      p.append(e);
    }
  }, [lines, hot]);
};
const lightModel = (d) => d.page.evaluate(() => {
  for (const e of document.querySelectorAll('#__cc_sheet > div + div')) {
    if ('hot' in e.dataset) e.style.background = '#35507a'; else e.style.opacity = 0.45;
  }
});

// One tile per try of the run, in the run's order, with its steps and result.
const drawTries = (d, run) => d.page.evaluate(([list, words]) => {
  const p = document.getElementById('__cc_sheet');
  p.replaceChildren();
  const g = document.createElement('div');
  g.style.cssText = 'display:grid;grid-template-columns:repeat(5,1fr);grid-auto-rows:1fr;gap:9px;height:100%;';
  for (const s of list) {
    const e = document.createElement('div'), bad = s.outcome !== 'pass';
    const steps = s.steps.filter((x) => !x.refused).map((x) => words[x.do]), refused = s.steps.filter((x) => x.refused).length;
    e.textContent = [steps.join(' › '), refused ? `${refused} that must not work` : ''].filter(Boolean).join(', then ');
    e.dataset.tone = bad ? 'bad' : 'good';
    e.style.cssText = 'display:flex;align-items:center;padding:4px 12px;border-radius:8px;font-size:17px;line-height:1.25;background:#1b2230;color:#d7dce5;border:2px solid #2b3550;transition:background .3s,border-color .3s,color .3s,opacity .4s;';
    g.append(e);
  }
  p.append(g);
}, [run.scenarios, WORDS]);
// Each tile takes its colour in turn, over `ms`.
const colourTries = (d, ms) => d.page.evaluate((ms) => {
  const tiles = [...document.querySelectorAll('#__cc_sheet [data-tone]')];
  for (const [i, e] of tiles.entries()) setTimeout(() => {
    const bad = e.dataset.tone === 'bad';
    e.style.background = bad ? '#7c2222' : '#173a2a'; e.style.borderColor = bad ? '#ff7a6b' : '#2f7a56'; e.style.color = '#fff';
  }, i * ms / tiles.length);
}, ms);
const onlyBad = (d) => d.page.evaluate(() => { for (const e of document.querySelectorAll('#__cc_sheet [data-tone=good]')) e.style.opacity = 0.25; });

const total = (d) => d.cf().locator('#total').textContent();
const QUICK = {ms: 280, after: 80};
const press = async (d, sel, wait) => { await d.click(sel, QUICK); await d.cf().waitForSelector(wait, {timeout: 5000}); };
const useCode = async (d) => {
  await d.click('input[name=code]', QUICK);
  await d.page.keyboard.type('TEA5', {delay: 60});
  await press(d, '#code-form button', '.code');
};
const expectTotal = async (d, want) => { const t = await total(d); if (t !== want) fail(`the page should say ${want}`, t); };
// The shop as it is on disk now; the crawl left it with an empty cart.
const reload = async (d) => {
  await d.cf().evaluate(() => location.reload()).catch(() => {});
  await d.sleep(600);
  await d.cf().waitForSelector('#nothing', {timeout: 10000});
};
const tell = async (d, text) => {
  await d.page.frameLocator('#__cc_term').locator('.xterm-helper-textarea').focus();
  await d.page.keyboard.type(text, {delay: 34});
  await d.sleep(250);
  await d.page.keyboard.press('Enter');
  await until('the AI got the message', (s) => s.ai.some((x) => x.msg === text), 8000);
};

export default async function run(d) {
  // ---- the way everybody tests it --------------------------------------------
  d.push('#cart', {scale: 1.06, ms: 9000}).catch(() => {});
  const vo0 = sayOver(d, 'n0');
  await d.sleep(1300);
  await press(d, '#add', '#code-form');
  await d.sleep(500);
  await useCode(d);
  await expectTotal(d, '$19.00');
  await d.moveTo(1560, 860, {ms: 600});
  await vo0;

  // ---- people do not ---------------------------------------------------------
  d.beat('people');
  const vo1 = sayOver(d, 'n1');
  d.unfocus({ms: 700, wait: false});
  await d.moveTo('#cart .line button', {ms: 1500});
  await vo1;

  d.beat('agnt');
  const vo2 = sayOver(d, 'n2');
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3600, sfx: false});
  await vo2;

  // ---- the file --------------------------------------------------------------
  await drawModel(d, (await state()).model);
  d.beat('model');
  await sheet(d, true);
  await sayOver(d, 'n3');
  const vo3b = sayOver(d, 'n3b');
  await lightModel(d);
  await vo3b;

  // ---- the run ---------------------------------------------------------------
  await terminal(d, true);
  await sheet(d, false);
  d.beat('run');
  const vo4 = sayOver(d, 'n4');
  await tell(d, 'Run the cart model and tell me what breaks');
  await vo4;
  d.mark('w1-a');
  const s1 = await until('the first run ended', (s) => (crawls(s)[0] ? s : null), 240000);
  const [c1, r1] = [crawls(s1)[0], s1.runs[0]];
  if (c1.code !== 1 || c1.ran !== 'crawl run --model cart --seed 42') fail('the first run did not find the fault', c1);
  const bad = r1.scenarios.filter((x) => x.outcome !== 'pass');
  if (r1.scenarios.length !== 35 || bad.length !== 4 || r1.summary.errors) fail('the narration says 35 tries and 4 failures', r1.summary);
  for (const b of bad) {
    if (b.failure.shortest.map((x) => x.split(' ')[0]).join() !== BREAKS.join()) fail('another fault', b);
    const m = b.failure.mismatches;
    if (m.length !== 1 || m[0].expected !== '1900' || m[0].observed !== '1400') fail('not the $14 fault', b);
  }
  // Planned: a try that fails at undo never makes the step after it, so those
  // pairs are covered only once the shop is fixed.
  const cov = r1.coverage, left = cov.items.pairs.filter((x) => x.status !== 'covered');
  if (cov.transitions.covered !== cov.transitions.total || left.some((x) => x.first.action !== 'undo')) fail('the run left out more than what follows the failing undo', {transitions: cov.transitions, left});
  if (!/data-mismatch in 4 scenario/.test(c1.stdout) || !/cart\.total: expected 1900, observed 1400/.test(c1.stdout)) fail('the command does not name the fault', c1.stdout);
  console.log('  first run:', JSON.stringify(r1.summary), JSON.stringify({pairs: cov.pairs, transitions: cov.transitions}));
  await drawTries(d, r1);
  await reload(d);
  await d.sleep(500);
  d.mark('w1-b');

  // ---- what it tried ---------------------------------------------------------
  await sheet(d, true);
  d.beat('tries');
  const vo5 = sayOver(d, 'n5');
  await d.sleep(500);
  await colourTries(d, 5200);
  await vo5;
  const vo5b = sayOver(d, 'n5b');
  await onlyBad(d);
  d.sfx('thud');
  await vo5b;
  await sheet(d, false);
  d.beat('steps');
  await sayOver(d, 'n6');

  // ---- the same by hand ------------------------------------------------------
  await terminal(d, false);
  d.beat('hand');
  const vo7 = sayOver(d, 'n7');
  await d.sleep(350);
  await press(d, '#add', '#code-form');
  await useCode(d);
  await expectTotal(d, '$19.00');
  await vo7;
  const vo7a = sayOver(d, 'n7a');
  await press(d, '.line button', '#undo');
  await press(d, '#undo', '.line');
  await d.moveTo(1560, 860, {ms: 500});
  await expectTotal(d, '$14.00');
  if (await d.cf().locator('.code').count() !== 2) fail('the code should be in the cart twice', await d.cf().locator('#cart').textContent());
  await vo7a;
  const vo7b = sayOver(d, 'n7b');
  await d.focus('#cart', {scale: 1.35, wait: false});
  await vo7b;

  // ---- the fix ---------------------------------------------------------------
  d.unfocus({ms: 500, wait: false});
  await terminal(d, true);
  d.beat('fix');
  const vo8 = sayOver(d, 'n8');
  await tell(d, 'Yes, fix it');
  await until('the AI fixed cart.mjs', (s) => s.ai.some((x) => x.fixed) && /^  cart\.codes = cart\.removed\.codes;$/m.test(s.cart), 12000);
  await vo8;
  d.mark('w2-a');
  const s2 = await until('the second run ended', (s) => (crawls(s)[1] ? s : null), 240000);
  const [c2, r2] = [crawls(s2)[1], s2.runs[1]];
  if (c2.code !== 0 || c2.ran !== c1.ran) fail('the fixed shop does not pass the same run', c2);
  if (r2.summary.passed !== 35 || r2.scenarios.map((x) => x.name).join() !== r1.scenarios.map((x) => x.name).join()) fail('the second run is not the same 35 tries', r2.summary);
  for (const k of ['transitions', 'pairs', 'refusals']) if (r2.coverage[k].covered !== r2.coverage[k].total) fail(`the second run does not cover all ${k}`, r2.coverage[k]);
  console.log('  second run:', JSON.stringify(r2.summary));
  await drawTries(d, r2);
  // Put the tea and the code in the cart again, off screen.
  await terminal(d, false);
  await reload(d);
  await press(d, '#add', '#code-form');
  await useCode(d);
  await expectTotal(d, '$19.00');
  await sheet(d, true);
  await d.sleep(600);
  d.mark('w2-b');

  // ---- it holds --------------------------------------------------------------
  d.beat('pass');
  const vo9 = sayOver(d, 'n9');
  await colourTries(d, 1800);
  await vo9;
  await sheet(d, false);
  d.beat('again');
  const vo10 = sayOver(d, 'n10');
  await d.sleep(500);
  await press(d, '.line button', '#undo');
  await d.sleep(500);
  await press(d, '#undo', '.line');
  await d.moveTo(1560, 860, {ms: 500});
  await expectTotal(d, '$19.00');
  if (await d.cf().locator('.code').count() !== 1) fail('the code should be in the cart once', await total(d));
  d.sfx('chime');
  await vo10;
  d.push('#cart', {scale: 1.1, ms: 9000}).catch(() => {});
  await sayOver(d, 'n11');

  await d.say('n12a', {breathMs: 0});
  d.mark('tagline');
  await d.sleep(700);
}
