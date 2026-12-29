// Act 1: the staging build on this machine, through agnt's proxy, and the
// two ways in that must fail. Both checks are real HTTP requests made during
// the take, and the take throws unless each is refused the way the narration
// says: a stranger at the public hostname is sent to Cloudflare Access's
// sign-in, and a request that skips Cloudflare and goes straight to agnt's
// tunnel ingress with a forged Access token gets agnt's 403.
import {HOSTNAME, TEAM, PUBLIC, kdlLines, policyLines, ingressPort, waitTunnelUp} from './shared.mjs';

const LANE = 820;

export async function setup(d) {
  await d.cf().waitForSelector('h1', {timeout: 15000});
  await waitTunnelUp();
  await d.moveTo(1500, 900, {ms: 0});
  return {port: ingressPort()};
}

export default async function run(d) {
  // Context first, on a slow drift.
  const vo0 = d.say('n0', {wait: false});
  await d.push('main', {scale: 1.25, ms: 13000});
  await vo0;

  const vo1 = d.say('n1', {wait: false});
  await d.unfocus({ms: 800, wait: false});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 4200, sfx: false});
  await vo1;

  // Who gets in: the Access application's real allow list.
  d.beat('who');
  const vo2 = d.say('n2', {wait: false});
  await d.sleep(4400);
  await d.lane(LANE, {ms: 600});
  await d.hud(policyLines(), {title: 'Cloudflare Access · who gets in', pos: 'lane', maxLines: 14, dim: false});
  await vo2;

  // The project's config: the real .agnt.kdl, as written.
  d.beat('config');
  const vo3 = d.say('n3', {wait: false});
  await d.unhud();
  await d.hud(kdlLines().map((s) => ({t: 'out', s})), {title: '.agnt.kdl', pos: 'lane', maxLines: 22, dim: true});
  await vo3;

  // The two refusals, as real requests.
  await d.unhud();
  await d.term(`who can reach ${HOSTNAME}?`, {height: 640});
  await d.termLine(`GET https://${HOSTNAME}/  · no sign-in`, {tone: 'prompt'});
  d.beat('stranger');
  const vo4 = d.say('n4', {wait: false});
  const r1 = await fetch(PUBLIC, {redirect: 'manual', signal: AbortSignal.timeout(10000)});
  const loc = r1.headers.get('location') || '';
  if (r1.status < 300 || r1.status >= 400 || new URL(loc, PUBLIC).host !== TEAM) {
    throw new Error(`a stranger was not sent to ${TEAM} (HTTP ${r1.status} ${loc})`);
  }
  await d.sleep(6000); // the redirect lands with the voice
  await d.termLine(`${r1.status} → ${TEAM}/cdn-cgi/access/login`, {tone: 'bad', id: 't-stranger', keep: 6});
  await d.termMark('t-stranger', 'Cloudflare Access: sign in first', {tone: 'good'});
  await vo4;

  d.beat('forged');
  const vo5 = d.say('n5', {wait: false});
  const {port} = d.prep;
  await d.sleep(1200);
  await d.termLine(`GET 127.0.0.1:${port}  · agnt's tunnel entrance · forged Access token`, {tone: 'prompt', keep: 6});
  const r2 = await fetch(`http://127.0.0.1:${port}/`, {headers: {'Cf-Access-Jwt-Assertion': 'forged'}, redirect: 'manual', signal: AbortSignal.timeout(10000)});
  if (r2.status !== 403) throw new Error(`agnt's tunnel ingress did not refuse a forged token (HTTP ${r2.status})`);
  await d.sleep(5600);
  await d.termLine(`${r2.status} Forbidden`, {tone: 'bad', id: 't-forged', keep: 6});
  await d.termMark('t-forged', 'agnt checked the token: refused', {tone: 'good'});
  await vo5;
  await d.sleep(300);
}
