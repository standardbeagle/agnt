// Act 3, the requester: Maya, in her own browser, with no dev setup. She opens
// the demo link from the ticket: agnt's public plane serves the dev server's
// page through the tunnel (refetched on every load, so it is live), with
// agnt's walkthrough player and feedback widget and none of the page's own
// scripts. She leaves feedback in the demo; it reaches the AI as a
// feedback_arrival on the project's event stream (what agnt's channel
// forwards), and the AI reads the rows with PUBLISH FEEDBACK (the `publish`
// tool's feedback action). The AI edits the source; Maya reloads the same
// link and sees both changes, then signs off on the ticket. The AI releases:
// a scripted commit and tag, a real incidents check, and the ticket moved to
// Released through the tracker's API.
import fs from 'node:fs';
import path from 'node:path';
import {APP} from '../seed.mjs';
import {state, req, tracker, tunnelLive, watchFeedback, waitArrival, stopAll} from './flow.mjs';

const LANE = 660;

// Slide the ticket clear of a left lane w frame pixels wide (0 puts it back).
// Lengths on the page are multiplied by the film's uiZoom, so divide by it.
const ticketRoom = (d, w) => d.page.evaluate(([px, frame]) => {
  document.body.style.transition = 'padding-left .55s cubic-bezier(.2,.7,.2,1)';
  document.body.style.paddingLeft = Math.round(px * innerWidth / frame / document.body.currentCSSZoom) + 'px';
}, [w, 1920]);
// A line said over the action: its promise is caught here so a failure in the
// take surfaces as itself, not as the voice's closed-page rejection.
// A narration line that plays while the script acts. Its hold is caught, so a
// take that throws reports its own error instead of the hold's rejection.
// `await line.at('phrase')` holds until the voice gets to that phrase (by its
// place in the text), so a result lands with its words.
const LINES = Object.fromEntries(JSON.parse(fs.readFileSync(new URL('../demo.json', import.meta.url), 'utf8')).narration.segments.map((s) => [s.id, s.text]));
const pauses = (s) => [...s.matchAll(/<#([\d.]+)#>/g)].reduce((a, m) => a + Number(m[1]), 0);
const weight = (s) => { const t = s.replace(/<#[\d.]+#>/g, ''); return t.length + 5 * (t.match(/[.?!]/g) || []).length + 2 * (t.match(/,/g) || []).length; };
const sayOver = (d, id, o = {}) => {
  const t0 = Date.now();
  const p = d.say(id, {wait: false, ...o});
  p.catch(() => {});
  p.at = (phrase, leadMs = 150) => {
    const text = LINES[id], i = text.indexOf(phrase);
    if (i < 0) throw new Error(`${id} never says "${phrase}"`);
    const head = text.slice(0, i), sec = pauses(head) + (d.sayDurs[id] - pauses(text)) * weight(head) / weight(text);
    return d.sleep(Math.max(0, t0 + sec * 1000 - leadMs - Date.now()));
  };
  return p;
};
const say = sayOver;
const FEEDBACK = 'Love it. Make Compare lamps a primary button, and show the star rating on each review.';
const SHIP = 'Looks right. Ship it.';

// The public player positions its highlight from getBoundingClientRect, so
// under a zoomed <html> it lands off target: move the film's zoom onto the
// page's children instead (as demos/walkthrough-tour does). CSSOM only.
const ZOOM_CSS = (z) => `html{zoom:1 !important}
html>:not(head):not(body),body>:not(#__wt_player_highlight):not(#__wt_player_gesture){zoom:${z}}`;
const moveZoom = (d) => d.page.evaluate((css) => {
  const s = new CSSStyleSheet();
  s.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, s];
}, ZOOM_CSS(d.uiZoom));
const waitStep = (d, n, timeout = 15000) =>
  d.waitFor((k) => document.body.innerText.includes('Step ' + k + ' of 3'), n, {frame: 'content', timeout});
// The player does not scroll for a step whose target is below the fold: the
// requester closes the menu and scrolls down to the reviews herself.
const toReviews = async (d) => {
  if (await d.page.evaluate(() => document.querySelector('details.shop').open)) await d.click('.mega-toggle', {ms: 420, after: 200});
  await d.page.evaluate(() => new Promise((done) => {
    const top = document.querySelector('.reviews').getBoundingClientRect().top + scrollY - 40;
    scrollTo({top, behavior: 'smooth'});
    const t0 = performance.now();
    const tick = () => (Math.abs(scrollY - top) < 2 || performance.now() - t0 > 2500 ? done() : requestAnimationFrame(tick));
    tick();
  }));
};
const openShare = async (d) => {
  await d.page.waitForSelector('.reviews', {timeout: 20000});
  await d.page.evaluate(() => scrollTo(0, 0));   // a reload restores the old scroll
  await waitStep(d, 1);
  await d.stage();
  await moveZoom(d);
};

export async function setup(d) {
  if (!state.share) throw new Error('no share from the build take');
  watchFeedback(d.env);
  // A fresh quick tunnel takes a while to resolve publicly; the share fetches
  // the dev server through it, so wait until it does (off camera).
  await tunnelLive(state.tunnel.url);
  const probe = await fetch(state.share.url, {cache: 'no-store'});
  const html = await probe.text();
  if (probe.status !== 200 || !html.includes('What reviewers say')) throw new Error('the share does not serve the dev server page: ' + probe.status + ' ' + html.slice(0, 200));
  await d.page.reload({waitUntil: 'load'});
  await d.page.waitForSelector('a.link', {timeout: 10000});
  await d.page.evaluate(() => document.querySelector('a.link').scrollIntoView({block: 'center'}));
  await d.moveTo(1500, 760, {ms: 0});
  return {};
}

export default async function run(d) {
  // 1. The link on the ticket, opened by the requester.
  d.beat('link');
  const vo12 = say(d, 'n12');
  await d.label('a.link', 'from Claude · the demo link', {tone: 'info'});
  await vo12.at('She clicks on', 300);
  await d.clearLabels();
  await d.click('a.link', {ms: 520, after: 200});
  await openShare(d);
  await d.label('.hero-copy h1', "the dev server's page · through agnt's share", {tone: 'good'});
  await vo12;
  await d.clearLabels();

  // 2. The walkthrough: open Shop, see Compare lamps, then the reviews.
  const vo13 = say(d, 'n13');
  await vo13.at('So there', 1100);
  await d.click('.mega-toggle', {ms: 480, after: 250});
  await waitStep(d, 2);
  await waitStep(d, 3, 8000);
  await vo13.at('And if she scrolls', 0);
  await toReviews(d);
  await vo13;

  // 3. Feedback, right on the page.
  d.beat('feedback');
  const vo14 = say(d, 'n14');
  await vo14.at("now that she can", 0);
  await d.click(d.page.locator('#__agnt_feedback button', {hasText: 'Feedback'}));
  await vo14.at("She'd like", 500);
  await d.type('#__agnt_feedback_message', FEEDBACK, {delay: 42});
  await vo14.at('and sends it', 500);
  await d.click(d.page.locator('#__agnt_feedback_panel button', {hasText: 'Send'}));
  await d.waitFor(() => /feedback was sent/i.test(document.body.innerText), undefined, {frame: 'content', timeout: 8000});
  await vo14;

  // 4. The AI's side: the arrival on the project's stream, the rows, the edit.
  const arrival = await waitArrival(1);
  const fb = await req('PUBLISH FEEDBACK', {id: state.share.id});
  const row = (fb.rows || []).map((r) => JSON.parse(r.body)).find((b) => b.message === FEEDBACK);
  if (!row) throw new Error('the feedback never reached the owner: ' + JSON.stringify(fb).slice(0, 300));
  await d.hideCursor();
  await d.lane(LANE, {ms: 600, reflow: false});
  d.beat('ai');
  const vo15 = say(d, 'n15');
  const log = [];
  const show = async (...l) => { log.push(...l); await d.hud(log, {title: 'Claude · via agnt', pos: 'lane', maxLines: 14}); };
  await vo15.at('agnt lets Claude');
  await show({t: 'note', s: `channel ← feedback_arrival · share ${arrival.data.share_id.slice(0, 8)}… · ${arrival.data.total} new`});
  await vo15.at('So Claude goes');
  await show({t: 'call', s: 'publish feedback'}, {t: 'out', s: `step "${row.stepId}"`}, {t: 'ok', s: `"${row.message}"`});
  const indexFile = path.join(APP, 'index.html');
  let src = fs.readFileSync(indexFile, 'utf8');
  const btn = 'class="btn btn-outline mega-compare"';
  if (src.split(btn).length !== 2) throw new Error('edit: the Compare lamps button is missing or ambiguous');
  src = src.replace(btn, 'class="btn btn-primary mega-compare"');
  const cards = src.split('<figure class="review"><blockquote>').length - 1;
  if (cards !== 3) throw new Error('edit: expected 3 review cards, found ' + cards);
  src = src.replaceAll('<figure class="review"><blockquote>', '<figure class="review"><p class="stars" aria-label="Rated 5 out of 5">★★★★★</p><blockquote>');
  fs.writeFileSync(indexFile, src);
  fs.appendFileSync(path.join(APP, 'reviews.css'), '.review .stars { margin: 0 0 12px; color: var(--brass); font-size: var(--t-20); letter-spacing: .12em; }\n' +
    // The menu sits in the site's nav, whose link colour would win over the button's.
    '.mega-compare.btn-primary { color: var(--brass-ink); }\n');
  await vo15.at('and it makes both');
  await show({t: 'call', s: 'Edit index.html  reviews.css'}, {t: 'err', s: '- <a class="btn btn-outline mega-compare">'},
    {t: 'ok', s: '+ <a class="btn btn-primary mega-compare">'}, {t: 'ok', s: '+ .mega-compare.btn-primary { color: var(--brass-ink) }'}, {t: 'ok', s: '+ <p class="stars">★★★★★</p> on each review'});
  await vo15;

  // 5. The same link, reloaded: the share refetches the dev server.
  await d.unhud();
  await d.lane(0, {ms: 500});
  const vo16 = say(d, 'n16');
  await d.page.reload({waitUntil: 'load'});
  await openShare(d);
  await vo16.at('And now her', 700);
  await d.click('.mega-toggle', {ms: 460, after: 300});
  await waitStep(d, 2);
  const primary = await d.page.evaluate(() => {
    const a = document.querySelector('.mega-compare');
    return !!a && a.classList.contains('btn-primary') && getComputedStyle(a).backgroundColor !== 'rgba(0, 0, 0, 0)';
  });
  const contrast = await d.page.evaluate(() => {
    const lum = (c) => { const [r, g, b] = c.match(/[\d.]+/g).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const cs = getComputedStyle(document.querySelector('.mega-compare'));
    const [hi, lo] = [lum(cs.color), lum(cs.backgroundColor)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  });
  if (!(contrast >= 4.5)) throw new Error(`the Compare lamps text has a contrast of ${contrast.toFixed(2)}, want 4.5 or more`);
  if (!primary) throw new Error('the reloaded share does not show Compare lamps as a primary button');
  await d.label('.mega-compare', 'primary now', {tone: 'good'});
  d.mark('updated');
  await d.sleep(2300);
  await d.clearLabels();
  await waitStep(d, 3, 8000);
  await toReviews(d);
  const stars = await d.page.evaluate(() => [...document.querySelectorAll('.review .stars')].filter((s) => { const r = s.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; }).length);
  if (stars !== 3) throw new Error('the reloaded share shows ' + stars + ' star ratings, want 3');
  await d.label('.review .stars', 'star ratings', {tone: 'good'});
  await d.sleep(1000);
  await vo16;
  await d.clearLabels();

  // 6. Sign-off on the ticket.
  d.beat('signoff');
  const vo17 = say(d, 'n17');
  // A plain page: d.goto would wait for agnt's injected bundle, which only
  // proxied pages have.
  await d.page.goto(`http://127.0.0.1:${d.env.TRACKER_PORT}/`, {waitUntil: 'load'});
  await d.stage();
  await d.page.waitForSelector('#msg', {timeout: 10000});
  await d.page.evaluate(() => document.querySelector('#say').scrollIntoView({block: 'center'}));
  await vo17.at('and she tells', 600);
  await d.type('#msg', SHIP, {delay: 45});
  await d.click('#say button', {ms: 400, after: 300});
  await d.page.waitForFunction((t) => document.body.innerText.includes(t), SHIP, {timeout: 5000});
  await vo17;

  // 7. Release.
  const t = await tracker(d.env, '/api/ticket');
  if (!t.activity.some((a) => a.who === 'Maya Lind' && a.text === SHIP)) throw new Error('the sign-off never reached the tracker');
  const inc = await req('INCIDENTS QUERY', {});
  const open = (inc.incidents || []).length;
  d.beat('release');
  const vo18 = say(d, 'n18');
  await d.hideCursor();
  // The ticket is a plain page the lane cannot narrow, so it makes room itself.
  await ticketRoom(d, LANE);
  await d.lane(LANE, {ms: 600, reflow: false});
  const rel = [];
  await vo18.at('It commits');
  const out = async (...l) => { rel.push(...l); await d.hud(rel, {title: 'Claude · via agnt', pos: 'lane', maxLines: 14}); };
  await out({t: 'call', s: 'git commit -m "LUM-42: reviews, Compare lamps, checkout"'}, {t: 'out', s: '[main 4f2c1a9] 6 files changed'});
  await vo18.at('and it tags');
  await out({t: 'call', s: 'git tag v1.4.0 && git push --follow-tags'}, {t: 'ok', s: 'released v1.4.0'});
  await vo18.at('It checks that');
  await out({t: 'call', s: 'read agnt’s alerts'}, open ? {t: 'err', s: `${open} open incidents`} : {t: 'ok', s: 'no open incidents in this session'});
  if (open) throw new Error(`the session has ${open} open incidents: ` + JSON.stringify(inc.incidents).slice(0, 300));
  await vo18.at('And then it moves');
  await tracker(d.env, '/api/ticket/comments', {who: 'Claude', kind: 'ai', at: new Date().toTimeString().slice(0, 5),
    text: 'Released in v1.4.0: reviews with star ratings, Compare lamps as a primary button, and the checkout.'});
  await tracker(d.env, '/api/ticket/status', {status: 'Released', release: 'v1.4.0'});
  await out({t: 'call', s: 'POST /api/tickets/LUM-42/status'}, {t: 'ok', s: 'Released · v1.4.0'});
  await vo18;
  await d.unhud();
  await ticketRoom(d, 0);
  await d.lane(0, {ms: 500});
  await d.page.waitForFunction(() => document.getElementById('status').textContent === 'Released', undefined, {timeout: 5000});
  await d.label('#status', 'shipped', {tone: 'good', side: 'left'});
  const vo19 = say(d, 'n19a', {breathMs: 0});
  await d.sleep(900);
  await vo19;
  d.mark('tagline');
  await d.sleep(600);
  await stopAll();
}
