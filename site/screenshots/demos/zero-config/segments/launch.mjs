// One word in an ordinary npm project. Real: the project has a `dev` script and
// no .agnt.kdl; `agnt` finds the one coding tool on PATH, writes the config,
// runs `npm run dev` and puts a proxy in front. The panel and every check read
// the process table, /proc/net/tcp, the disk and agnt's own daemon.
import {state, until, sayOver} from './shared.mjs';

const typeIn = async (d, text, {delay = 45} = {}) => {
  await d.click('#term1');
  await d.page.keyboard.type(text, {delay});
  await d.sleep(260);
  await d.page.keyboard.press('Enter');
  await d.moveTo(1000, 640, {ms: 450});
};

export async function setup(d) {
  await d.page.frameLocator('#term1').locator('.xterm-screen').waitFor({timeout: 15000});
  await d.page.waitForTimeout(600);
  const s = await state();
  if (s.kdl || s.dev || s.proxy || s.aiPid) throw new Error('the stage is not clean: ' + JSON.stringify(s));
  await d.moveTo(1000, 640, {ms: 0});
  return {};
}

export default async function run(d) {
  d.push('#desk', {scale: 1.03, ms: 3600}).catch(() => {});
  const vo0 = sayOver(d, 'n0');
  await d.sleep(500);
  await typeIn(d, "ls -A; grep '\"dev\"' package.json", {delay: 30});
  await vo0;

  d.unfocus({ms: 600, wait: false});
  d.beat('run');
  const vo1 = sayOver(d, 'n1');
  await typeIn(d, 'clear; agnt', {delay: 60});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'middle', holdMs: 3400, sfx: false});
  const up = await until('the AI tool, the dev server and the proxy are up', (s) => !!(s.aiPid && s.dev && s.proxy && s.kdl), 30000);
  if (!/run "npm run dev"/.test(up.kdl)) throw new Error('the generated config does not run npm run dev: ' + up.kdl);
  if (up.proxy.host !== '127.0.0.1') throw new Error('the proxy listens on ' + up.proxy.host);
  if (!up.proxy.target.endsWith(':' + up.devPort)) throw new Error('the proxy targets ' + up.proxy.target);
  await vo1;

  d.beat('up');
  const vo2 = sayOver(d, 'n2');
  for (const id of ['#r-ai', '#r-dev', '#r-proxy']) { await d.label(id, '', {tone: 'good'}); await d.sleep(850); }
  await vo2;
  const vo2b = sayOver(d, 'n2b');
  await d.label('#r-kdl', '', {tone: 'good', only: true});
  await vo2b;
  await d.clearLabels();
  // Nothing about approval reached the AI: agnt wrote this file itself.
  const told = (await state()).ai.filter((x) => x.msg);
  if (told.length) throw new Error('the first run should be quiet; the AI was told: ' + JSON.stringify(told));
}
