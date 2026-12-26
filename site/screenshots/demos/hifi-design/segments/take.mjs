// One board, from wireframe to a finished page. The user opens agnt's design
// board from the panel's Tools menu, opens a ferry timetable they saved as a
// wireframe and switches it to Hi-fi at once; the rest of the film stays there.
// By hand they upload a picture, turn one crossing into a component, add two
// copies with their own times, link a card to the Seats page and press Play.
// Then they save and ask Claude for the brand look. The scripted AI edits the
// saved JSON (restyle.mjs), checks and exports it with agnt's real `board` MCP
// tool, and the open board reloads the file by itself. The take throws unless
// the picture landed, all three crossings really changed in the open editor,
// none of their times did, the link still opens Seats, and no wireframe mark
// is drawn over the Hi-fi design.
import fs from 'node:fs';
import path from 'node:path';
import {panelMessage, proxyPath, reload} from './ai.mjs';
import {startMCP} from './mcp.mjs';
import {seed, PICTURE} from '../seed.mjs';
import {restyle, CORAL, ROUND} from './restyle.mjs';
import {sayOver, closePanel, openPanel, openBoard, B, bclick, fill, inBoard, boardToast, typeMessage, send, laneLog, cut} from './hand.mjs';

const SLUG = 'tickets';
const ASK = 'On the tickets board: use our navy #12324a and coral #c8401c, put the title on the picture, and make each crossing look like a ferry ticket.';
const CORAL_RGB = `rgb(${[1, 3, 5].map((i) => parseInt(CORAL.slice(i, i + 2), 16)).join(', ')})`;
// cue(d, id)(f): wait until the line `id` is a fraction f of the way through.
const cue = (d, id) => { const t = d.now(), ms = d.sayDurs[id] * 1000; return (f) => d.sleep(Math.max(0, t + ms * f - d.now())); };
const TIMES = ['09:40', '11:10', '12:40'];

// The crossings as the open editor shows them now.
const cards = (d) => inBoard(d, (root) => [...root.querySelectorAll('.frame .agb *')].filter((e) => e.classList.contains('boxed')).map((e) => {
  const b = e.querySelector('.s-button');
  return {time: e.querySelector('.s-heading').textContent, radius: getComputedStyle(e).borderRadius, button: getComputedStyle(b).backgroundColor};
}));
// Outlines on the resting design: none may show in Hi-fi.
const outlined = (d) => inBoard(d, (root) => [...root.querySelectorAll('.frame .s-instance, .frame [data-link]')]
  .filter((e) => !e.matches('.sel, .hover') && getComputedStyle(e).outlineStyle !== 'none').length);
const pageName = (d) => inBoard(d, (root) => root.querySelector('select.pages').selectedOptions[0].textContent);
const play = (d) => bclick(d, B(d, '.bar button', {hasText: /^Play$/}), {after: 300});

export async function setup(d) {
  seed();
  await reload(d);
  await closePanel(d);
  const mcp = startMCP({cwd: await proxyPath(d.env), env: {AGNT_SOCKET: d.env.AGNT_SOCKET || ''}});
  await mcp.init();
  await d.sleep(400);
  return {mcp};
}

export default async function run(d) {
  const {mcp} = d.prep;
  try {
    // 1. Tools → Design board → Open → the saved wireframe.
    await d.sleep(600);
    const vo2 = sayOver(d, 'n2');
    await d.badge('agnt', 'wraps your AI coding tools, adds an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3000, sfx: false});
    await vo2;
    const vo2b = sayOver(d, 'n2b'), in2b = cue(d, 'n2b');
    await openBoard(d);
    await in2b(0.5);
    await bclick(d, B(d, '.bar button', {hasText: /^Open$/}), {after: 400});
    await bclick(d, B(d, '.grid button', {hasText: 'Tickets'}), {after: 400});
    await bclick(d, B(d, '.bar [data-bp="tablet"]'), {after: 200});
    await vo2b;

    // 2. Hi-fi, for the rest of the film, and the user's own picture.
    const vo3 = sayOver(d, 'n3'), in3 = cue(d, 'n3');
    await in3(0.54);
    await bclick(d, B(d, '.bar [data-fid="hifi"]'), {after: 500});
    d.mark('hifi');
    await vo3;
    const vo4 = sayOver(d, 'n4'), in4 = cue(d, 'n4');
    await in4(0.16);
    await bclick(d, B(d, '.tree div', {hasText: /^Navbar/}), {after: 120});
    const [chooser] = await Promise.all([
      d.page.waitForEvent('filechooser', {timeout: 8000}),
      bclick(d, B(d, '.pal button', {hasText: 'Upload image'}), {after: 100}),
    ]);
    await chooser.setFiles(PICTURE);
    await d.waitFor(() => {
      const img = document.querySelector('[data-agnt-board]').shadowRoot.querySelector('.frame .agb img.s-img');
      return !!img && img.complete && img.naturalWidth > 1000;
    }, undefined, {timeout: 8000});
    d.sfx('pop');
    const order = await inBoard(d, (root) => [...root.querySelector('.frame .agb').children].map((e) => e.localName));
    if (order[1] !== 'img') throw new Error('the picture is not under the navbar: ' + order);
    await vo4;

    // 3. A component and two copies, each with its own time.
    const vo5 = sayOver(d, 'n5'), in5 = cue(d, 'n5');
    await in5(0.34);
    await bclick(d, B(d, '.tree div', {hasText: /^Crossing$/}));
    await bclick(d, B(d, '.insp .chip', {hasText: 'Make component'}), {after: 400});
    await in5(0.7);
    for (const t of TIMES.slice(1)) {
      await bclick(d, B(d, '.pal button', {hasText: '◆ Crossing'}), {after: 200});
      await fill(d, B(d, '.insp input[aria-label^="Heading"]'), t);
    }
    const made = await cards(d);
    if (made.map((c) => c.time).join() !== TIMES.join()) throw new Error('expected three crossings: ' + JSON.stringify(made));
    await vo5;

    // 4. A link, and Play.
    const vo6 = sayOver(d, 'n6'), in6 = cue(d, 'n6');
    await bclick(d, B(d, '.tree div', {hasText: '◆ Crossing'}));
    const links = B(d, '.insp select[aria-label="Links to page"]').first();
    await links.scrollIntoViewIfNeeded();
    const lb = await d.boxOf(links);
    await d.moveTo(lb.x + lb.width / 2, lb.y + lb.height / 2, {ms: 380});
    await links.selectOption('seats');
    d.sfx('click');
    await in6(0.4);
    await play(d);
    await in6(0.6);
    await bclick(d, B(d, '.frame [data-link="seats"]'), {after: 900});
    if (await pageName(d) !== 'Seats') throw new Error('the link did not open the Seats page: ' + await pageName(d));
    await vo6;
    // The next line starts while the board goes back to its first page.
    const vo7 = sayOver(d, 'n7'), in7 = cue(d, 'n7');
    await play(d);
    await B(d, 'select.pages').selectOption('p:home');
    await d.sleep(200);

    // 5. Save, then the user asks Claude for the rest.
    await in7(0.2);
    await bclick(d, B(d, '.bar button', {hasText: /^Save$/}));
    const saved = boardToast(d, /Saved .*tickets\.json/);
    await openPanel(d);
    await saved;
    const before = await cards(d);
    if (await outlined(d)) throw new Error('wireframe marks are drawn over the Hi-fi design');
    await typeMessage(d, ASK);
    await vo7;
    // The next line starts as Send is pressed, so the click is not silent.
    const vo8 = sayOver(d, 'n8'), in8 = cue(d, 'n8');
    await send(d);
    const pm = await panelMessage(d, (m) => m.message.includes('tickets board'));
    const file = path.join(await proxyPath(d.env), '.agnt', 'designs', SLUG + '.json');
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const show = laneLog(d);
    await d.lane(640, {reflow: false});
    await show({t: 'call', s: 'read your message'}, {t: 'user', s: cut(pm.message.split('\n')[0], 110)});
    await in8(0.46);
    await show({t: 'call', s: `Edit .agnt/designs/${SLUG}.json`}, {t: 'ok', s: '+ tokens: navy, our own type'});
    await in8(0.56);
    await show({t: 'ok', s: '+ Hero: title on the picture'}, {t: 'ok', s: '+ Crossing: a ticket, coral button'});
    await in8(0.72); // the open board reloads as soon as the file is written: keep that for the next line
    restyle(doc);
    fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
    const check = await mcp.call('board', {action: 'validate', proxy_id: d.env.PROXY_ID, slug: SLUG});
    if (check.isError || !/is valid/.test(check.text)) throw new Error('board validate: ' + check.text);
    await show({t: 'call', s: 'check the board'}, {t: 'ok', s: 'Board tickets is valid'});
    const out = await mcp.call('board', {action: 'export', proxy_id: d.env.PROXY_ID, slug: SLUG});
    if (out.isError || !/Exported board/.test(out.text)) throw new Error('board export: ' + out.text);
    await show({t: 'call', s: 'export the board'}, {t: 'ok', s: `${SLUG}.html rewritten`});
    await vo8;
    await d.unhud();
    await d.lane(0, {ms: 450});

    // 6. The open board has the change, in all three copies.
    await d.waitFor((r) => {
      const host = document.querySelector('[data-agnt-board]');
      const el = [...host.shadowRoot.querySelectorAll('.frame .agb .boxed')];
      return el.length === 3 && el.every((e) => getComputedStyle(e).borderRadius === r);
    }, ROUND, {timeout: 10000});
    const after = await cards(d);
    console.log('  cards', JSON.stringify({before, after}));
    if (after.map((c) => c.time).join() !== TIMES.join()) throw new Error('the times changed: ' + JSON.stringify(after));
    if (after.some((c, i) => c.button !== CORAL_RGB || c.button === before[i].button || c.radius === before[i].radius)) throw new Error('a crossing did not follow: ' + JSON.stringify({before, after}));
    d.mark('restyled');
    d.beat('restyled');
    d.sfx('chime');
    const vo9 = sayOver(d, 'n9');
    await d.push(B(d, '.frame').first(), {scale: 1.2, ms: 3000, pad: 20});
    await vo9;
    await d.unfocus({ms: 400});

    // 7. Play again: the link survived.
    const vo10 = sayOver(d, 'n10'), in10 = cue(d, 'n10');
    await in10(0.38);
    await play(d);
    await in10(0.6);
    await bclick(d, B(d, '.frame [data-link="seats"]'), {after: 500});
    if (await pageName(d) !== 'Seats') throw new Error('after the reload the link no longer opens Seats');
    await vo10;
    const vo11 = sayOver(d, 'n11a', {breathMs: 0});
    await d.hideCursor();
    await d.push(B(d, '.frame').first(), {scale: 1.15, ms: 2400, pad: 20});
    await vo11;
    d.mark('tagline');
    await d.sleep(600);
  } finally {
    mcp.close();
  }
}
