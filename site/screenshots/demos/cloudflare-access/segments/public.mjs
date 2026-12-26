// Act 2, in a real browser at the public hostname. Cold, the browser gets
// Cloudflare Access's sign-in page (Cloudflare's own page, served from the
// team domain). Then the same browser presents the demo's Access service
// token (added to its requests off camera, never rendered) and loads the
// hostname again: through Cloudflare's edge, through the named tunnel, past
// agnt's own Access check, into the proxied app with agnt's chrome around it.
// The app's page reports how the request reached it.
import {HOSTNAME, TEAM, PUBLIC, STAND_IN, accessHeaders} from './shared.mjs';

const app = (d) => d.page.frameLocator('iframe#__devtool_content_frame');

export async function setup(d) {
  await d.page.waitForURL((u) => u.host === TEAM, {timeout: 30000});
  await d.page.waitForLoadState('networkidle', {timeout: 20000}).catch(() => {});
  await d.moveTo(1500, 900, {ms: 0});
}

export default async function run(d) {
  const pg = d.page;
  d.beat('login');
  const vo6 = d.say('n6', {wait: false});
  await d.push(pg.locator('body'), {scale: 1.1, ms: 5600});
  await vo6;

  // The allowed visitor: the service token on every request to the hostname.
  const headers = accessHeaders();
  await pg.route(`https://${HOSTNAME}/**`, (route) => route.continue({headers: {...route.request().headers(), ...headers}}));
  // The load itself (a blank page while agnt's chrome boots) is spliced out
  // between the nav and app marks (demo.json keep); the line starts on the app.
  await d.unfocus({ms: 500});
  d.mark('nav');
  // d.goto waits for agnt's chrome and brings the stage zoom back.
  await d.goto(PUBLIC);
  await app(d).getByText('Mudlark staging build').waitFor({timeout: 30000});
  await d.sleep(600);
  d.mark('app');
  d.beat('allowed');
  const vo7 = d.say('n7', {wait: false});
  await d.sleep(5200);
  await d.badge('Dana is in', `for this recording, service token "${STAND_IN}" stands in for her emailed sign-in code`, {mode: 'stamp', at: 'bottom', holdMs: 5200, sfx: false, tone: 'good'});
  await vo7;

  // What the app saw: https, at the public hostname, vouched for by Access.
  const reached = (await app(d).locator('tr', {hasText: 'Reached at'}).locator('td').textContent()).trim();
  if (reached !== `https://${HOSTNAME}`) throw new Error(`the app saw the request as ${reached}, not https://${HOSTNAME}`);
  const access = (await app(d).locator('tr', {hasText: 'Cloudflare Access'}).locator('td').textContent()).trim();
  if (!/verified/.test(access)) throw new Error(`the app did not see an Access-verified request (${access})`);
  d.beat('https');
  const vo8 = d.say('n8', {wait: false});
  await d.push(app(d).locator('.panel'), {scale: 1.35, ms: 1500, wait: true});
  await d.label(app(d).locator('tr', {hasText: 'Reached at'}).locator('td'), 'https, at the address you shared', {tone: 'good', side: 'bottom'});
  await vo8;

  d.beat('guard');
  await d.label(app(d).locator('tr', {hasText: 'Cloudflare Access'}).locator('td'), 'checked again by agnt', {tone: 'good', only: true, side: 'bottom'});
  await d.say('n9');

  // Tagline, said over a slow pull back; the cut is the hesitation.
  await d.clearLabels();
  const vt = d.say('n10a', {wait: false, breathMs: 0});
  await d.unfocus({ms: 2600, wait: false});
  await vt;
  d.mark('tagline');
  await d.sleep(700);
}
