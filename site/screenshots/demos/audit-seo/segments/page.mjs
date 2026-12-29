// "Great page. Called Home." agnt's SEO / Meta audit on a synthetic event
// page. One take against the real agnt stack: the scripted AI runs
// window.__devtool.auditPageQuality() through PROXY EXEC, edits the working
// copy, reloads and runs it again. /preview (drawn by the demo's own server
// from the page's current tags) shows what the tags amount to. Findings and
// scores on screen are read live; the take throws when they do not match the
// voice.
import {resetWorkCopy, WORK} from '../upstream.mjs';
import {applyEdits, execJSON} from './shared.mjs';

const LANE = 600;
const H = 'index.html';
const T = 'See Saturn at open night | Northlight Observatory, £8';
const D = 'Look through the big telescope at Saturn and the Moon on Friday 9 October from 19:30. Hot chocolate in the courtyard, £8 a ticket, and under-12s come in free.';
const U = 'https://northlight.example/';

const audit = (d) => execJSON(d, `(function(){ var r = window.__devtool.auditPageQuality({raw:true});
  return {score: r.score, grade: r.grade, issues: r.fixable.map(function(x){return {type: x.type, count: x.count || 1, severity: x.severity}})}; })()`);
const pageWords = (d) => execJSON(d, `window.__devtool.auditPageQuality().raw.pageContent.bodyTextSample`);

// Open another page of the app through the proxy (real PROXY EXEC).
const open = async (d, url, sel) => {
  await d.agentExec(`setTimeout(function(){location.href=${JSON.stringify(url)}},30); "opening"`);
  await d.sleep(450);
  await d.cf().waitForFunction((s) => document.readyState === 'complete' && !!document.querySelector(s) &&
    !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), sel, {timeout: 15000});
};

const TAGS = [
  [H, '<html>', '<html lang="en">'],
  [H, '<title>Home</title>', [`<title>${T}</title>`, `<meta name="description" content="${D}">`, `<link rel="canonical" href="${U}">`,
    ...[['title', T], ['description', D], ['image', U + 'saturn.png'], ['url', U], ['type', 'website']].map(([k, v]) => `<meta property="og:${k}" content="${v}">`),
    ...[['card', 'summary_large_image'], ['title', T], ['description', D], ['image', U + 'saturn.png']].map(([k, v]) => `<meta name="twitter:${k}" content="${v}">`),
    `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Event","name":"Saturn open night","startDate":"2026-10-09T19:30","location":"Northlight Observatory"}</script>`].join('\n')],
];
const BODY = [
  [H, '<div class="big">See Saturn through the big telescope</div>', '<h1 class="big">See Saturn through the big telescope</h1>'],
  [H, '<h3>Inside the dome</h3>', '<h2>Inside the dome</h2>'],
  [H, '<h3>Walk the Moon map</h3>', '<h2>Walk the Moon map</h2>'],
  [H, '<h3>Getting here</h3>', '<h2>Getting here</h2>'],
  [H, '<img src="/saturn.svg">', '<img src="/saturn.svg" alt="Saturn and its rings">'],
  [H, '<img src="/dome.svg">', '<img src="/dome.svg" alt="The dome with its roof open and the telescope raised">'],
  [H, '<img src="/moon.svg">', '<img src="/moon.svg" alt="The Moon with a route between three craters">'],
  [H, 'href="javascript:void(0)"', 'href="/tickets"'],
  [H, '<a href="/dome">Read more</a>', '<a href="/dome">See inside the dome</a>'],
  [H, '<a href="/moon">Read more</a>', '<a href="/moon">Explore the Moon map</a>'],
  [H, '<a href="/travel">Read more</a>', '<a href="/travel">Plan your journey</a>'],
];

export async function setup(d) {
  resetWorkCopy();
  await d.goto(d.env.PROXY_URL);
  await d.cf().waitForFunction(() => document.readyState === 'complete' && !!document.querySelector('.cards'), undefined, {timeout: 20000});
  await d.sleep(700);
  return {};
}

export default async function run(d) {
  try { await film(d); } catch (e) { console.error('  FILM FAILED:', e && e.stack); throw e; }
}

async function film(d) {
  const log = [];
  const show = async (...ls) => { log.push(...ls); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 17}); };

  const vo1 = d.say('n1', {wait: false});
  await d.push('.hero', {scale: 1.1, ms: 7600, wait: true});
  d.unfocus({ms: 500, wait: false});
  await d.sleep(500);
  await open(d, '/preview', '#search');
  await vo1;
  d.beat('home');
  const vo2 = d.say('n2', {wait: false});
  await d.label('#search', 'title: Home · no description', {tone: 'bad'});
  await d.sleep(6000);
  await d.label('#share', 'no picture, no title', {tone: 'bad'});
  await vo2;

  await d.clearLabels();
  const vo3 = d.say('n3', {wait: false});
  await open(d, '/', '.cards');
  await d.lane(LANE, {fit: 'scale'});
  await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3400, sfx: false});
  await vo3;
  const vo3b = d.say('n3b', {wait: false});
  await show({t: 'user', s: 'can people find this page?'}, {t: 'call', s: 'audit the page for search'});
  const a0 = await audit(d);
  console.log('  before:', JSON.stringify(a0));
  const n = (a, t) => (a.issues.find((x) => x.type === t) || {}).count || 0;
  if (a0.grade !== 'F') throw new Error('the voice says F; measured ' + a0.grade);
  for (const [t, c] of [['missing-description', 1], ['missing-og-tags', 1], ['missing-h1', 1], ['missing-alt', 3], ['generic-link-text', 3], ['uncrawlable-links', 1]]) {
    if (n(a0, t) !== c) throw new Error(`the voice needs ${c} × ${t}; the audit has ${n(a0, t)}`);
  }
  await vo3b;

  d.beat('grade');
  const vo4 = d.say('n4', {wait: false});
  await show({t: 'err', s: `grade ${a0.grade} · ${a0.score}/100`});
  for (const x of a0.issues) { await show({t: 'warn', s: x.type + (x.count > 1 ? ` ×${x.count}` : '')}); await d.sleep(220); }
  await d.score('SEO / Meta  {n}/100', a0.score, {tone: 'bad'});
  await d.sleep(3000);
  await d.label('.big', 'not marked as a heading', {tone: 'bad'});
  await vo4;

  const vo5 = d.say('n5', {wait: false});
  await d.label('.hero img', 'no description', {tone: 'bad', only: true});
  await d.label('article:nth-child(1) img', 'no description', {tone: 'bad'});
  await d.label('article:nth-child(2) img', 'no description', {tone: 'bad'});
  await d.sleep(2300);
  for (const i of [1, 2, 3]) await d.label(`article:nth-child(${i}) a`, '“Read more”', {tone: 'warn', only: i === 1});
  await d.sleep(4300);
  await d.label('.cta', 'not a real link', {tone: 'bad', only: true});
  await vo5;

  await d.clearLabels();
  d.beat('fix');
  const vo6 = d.say('n6', {wait: false});
  const words = await pageWords(d);
  if (!/Saturn/.test(words) || !/Friday 9 October/.test(words)) throw new Error('the report does not carry the page text: ' + words.slice(0, 200));
  await show({t: 'note', s: ''}, {t: 'out', s: '“…' + words.slice(words.indexOf('Open night'), words.indexOf('Open night') + 40).trim() + '…”'});
  await d.label('.hero p', 'the page’s own words', {tone: 'good'});
  await d.sleep(5400);
  applyEdits(WORK, TAGS);
  await show({t: 'call', s: 'Edit index.html'}, {t: 'ok', s: '+ <title>See Saturn at open night…'}, {t: 'ok', s: '+ description, link preview tags'});
  await vo6;
  await d.clearLabels();
  const vo7 = d.say('n7', {wait: false});
  applyEdits(WORK, BODY);
  await show({t: 'ok', s: '+ <h1>, alt text ×3'}, {t: 'ok', s: '+ links that say where they go'});
  await d.sleep(2200);
  await open(d, '/', '.cards');
  await d.label('h1', 'main heading', {tone: 'good'});
  await d.label('article:nth-child(1) a', 'See inside the dome', {tone: 'good'});
  await vo7;

  await d.clearLabels();
  const a1 = await audit(d);
  console.log('  after:', JSON.stringify(a1));
  if (a1.grade !== 'A') throw new Error('the voice says A; measured ' + JSON.stringify(a1));
  d.beat('after');
  const vo8 = d.say('n8', {wait: false});
  await show({t: 'note', s: ''}, {t: 'call', s: 'reload, audit again'});
  await d.sleep(2700); // the A lands with the voice
  await show({t: 'ok', s: `${a0.score} → ${a1.score}/100`});
  await d.score('SEO / Meta  {n}/100', a1.score, {tone: 'good'});
  await d.badge(`${a0.grade} → ${a1.grade}`, `${a0.score} → ${a1.score}, same page, same audit`, {mode: 'stamp', at: 'bottom', tone: 'good', holdMs: 1700});
  await vo8;

  await d.unhud();
  await d.unpill();
  await d.lane(0, {ms: 500});
  await open(d, '/preview', '#search');
  const p = await d.cf().evaluate(() => ({t: document.querySelector('#search .t').textContent, img: !!document.querySelector('#share img')?.naturalWidth}));
  if (!/Saturn/.test(p.t) || !p.img) throw new Error('the preview did not change: ' + JSON.stringify(p));
  d.beat('preview');
  const vo9 = d.say('n9', {wait: false});
  await d.sleep(2300);
  await d.label('#search', 'title and summary', {tone: 'good'});
  await d.sleep(1700);
  await d.label('#share', 'title and picture', {tone: 'good'});
  await d.sleep(2600);
  await d.clearLabels();
  d.push('#search', {scale: 1.15, ms: 6000});
  await vo9;

  await d.hideCursor();
  const vo10 = d.say('n10a', {wait: false, breathMs: 0});
  d.unfocus({ms: 1600, wait: false});
  await vo10;
  d.mark('tagline');
  await d.sleep(700);
}
