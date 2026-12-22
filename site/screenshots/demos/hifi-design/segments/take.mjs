// One board, from wireframe to a finished look. The user opens agnt's design
// board from the panel's Tools menu and opens a ferry timetable they saved as a
// wireframe. By hand they turn one crossing into a component, add two copies
// with their own times, link a card to the Seats page, press Play and switch to
// Hi-fi. Then they save and ask Claude to change the board. The scripted AI
// edits the saved JSON (the colour and corner tokens, and the component), checks and
// exports it with agnt's real `board` MCP tool, and the open board reloads the
// file by itself. The take throws unless all three crossings really changed in
// the open editor, none of their times did, and the link still opens Seats.
import fs from 'node:fs';
import path from 'node:path';
import {panelMessage, proxyPath, reload} from './ai.mjs';
import {startMCP} from './mcp.mjs';
import {seed} from '../seed.mjs';
import {sayOver, closePanel, openPanel, openBoard, B, bclick, fill, inBoard, boardToast, typeMessage, send, laneLog, cut} from './hand.mjs';

const SLUG = 'tickets', NAVY = '#12324a', ROUND = '18px';
const ASK = 'On the tickets board: use our navy #12324a, rounder corners, and make the Choose button stand out.';
const TIMES = ['09:40', '11:10', '12:40'];

// The crossings as the open editor shows them now.
const cards = (d) => inBoard(d, (root) => [...root.querySelectorAll('.frame .agb *')].filter((e) => e.classList.contains('boxed')).map((e) => {
  const b = e.querySelector('.s-button');
  return {time: e.querySelector('.s-heading').textContent, radius: getComputedStyle(e).borderRadius, button: getComputedStyle(b).backgroundColor};
}));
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
    await d.badge('agnt', 'wraps your AI coding tools · an augmented view of the browser', {mode: 'stamp', at: 'bottom', holdMs: 3000, sfx: false});
    await openBoard(d);
    await bclick(d, B(d, '.bar button', {hasText: /^Open$/}), {after: 500});
    await bclick(d, B(d, '.grid button', {hasText: 'Tickets'}), {after: 600});
    await bclick(d, B(d, '.bar [data-bp="tablet"]'), {after: 300});
    await vo2;

    // 2. A component and two copies, each with its own time.
    const vo3 = sayOver(d, 'n3');
    await bclick(d, B(d, '.tree div', {hasText: /^Crossing$/}));
    await bclick(d, B(d, '.insp .chip', {hasText: 'Make component'}), {after: 450});
    for (const t of TIMES.slice(1)) {
      await bclick(d, B(d, '.pal button', {hasText: '◆ Crossing'}), {after: 250});
      await fill(d, B(d, '.insp input[aria-label^="Heading"]'), t);
    }
    const made = await cards(d);
    if (made.map((c) => c.time).join() !== TIMES.join()) throw new Error('expected three crossings: ' + JSON.stringify(made));
    await vo3;

    // 3. A link, and Play.
    const vo4 = sayOver(d, 'n4');
    await bclick(d, B(d, '.tree div', {hasText: '◆ Crossing'}));
    const links = B(d, '.insp select[aria-label="Links to page"]').first();
    await links.scrollIntoViewIfNeeded();
    const lb = await d.boxOf(links);
    await d.moveTo(lb.x + lb.width / 2, lb.y + lb.height / 2, {ms: 380});
    await links.selectOption('seats');
    d.sfx('click');
    await d.sleep(350);
    await play(d);
    await bclick(d, B(d, '.frame [data-link="seats"]'), {after: 700});
    if (await pageName(d) !== 'Seats') throw new Error('the link did not open the Seats page: ' + await pageName(d));
    await vo4;
    await play(d);
    await d.cf().evaluate(() => 0);
    await B(d, 'select.pages').selectOption('p:home');
    await d.sleep(200);

    // 4. Wireframe → Hi-fi, then Save.
    const vo5 = sayOver(d, 'n5');
    await bclick(d, B(d, '.bar [data-fid="hifi"]'), {after: 900});
    await vo5;
    const vo6 = sayOver(d, 'n6');
    await bclick(d, B(d, '.bar button', {hasText: /^Save$/}));
    await boardToast(d, /Saved .*tickets\.json/);
    const before = await cards(d);

    // 5. The user asks Claude to change the board.
    await openPanel(d);
    await typeMessage(d, ASK);
    await vo6;
    await send(d);
    const vo7 = sayOver(d, 'n7');
    const pm = await panelMessage(d, (m) => m.message.includes('tickets board'));
    const file = path.join(await proxyPath(d.env), '.agnt', 'designs', SLUG + '.json');
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const comp = Object.values(doc.components || {})[0];
    if (!comp || comp.name !== 'Crossing') throw new Error('the saved board has no Crossing component');
    const show = laneLog(d);
    await d.lane(640, {reflow: false});
    await show({t: 'call', s: 'proxylog  panel_message'}, {t: 'user', s: cut(pm.message.split('\n')[0], 110)});
    await d.sleep(600);
    doc.tokens['color.primary'] = NAVY;
    doc.tokens['radius.md'] = ROUND;
    const btn = comp.root.children.find((c) => c.stencil === 'button');
    btn.variant = 'primary';
    fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
    await show({t: 'call', s: `Edit .agnt/designs/${SLUG}.json`}, {t: 'ok', s: `+ color.primary ${NAVY}`}, {t: 'ok', s: `+ radius.md ${ROUND}`}, {t: 'ok', s: '+ Crossing: primary button'});
    const check = await mcp.call('board', {action: 'validate', proxy_id: d.env.PROXY_ID, slug: SLUG});
    if (check.isError || !/is valid/.test(check.text)) throw new Error('board validate: ' + check.text);
    await show({t: 'call', s: 'board {action: "validate"}'}, {t: 'ok', s: 'Board tickets is valid'});
    const out = await mcp.call('board', {action: 'export', proxy_id: d.env.PROXY_ID, slug: SLUG});
    if (out.isError || !/Exported board/.test(out.text)) throw new Error('board export: ' + out.text);
    await show({t: 'call', s: 'board {action: "export"}'}, {t: 'ok', s: `${SLUG}.html rewritten`});
    await vo7;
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
    if (after.some((c, i) => c.button !== 'rgb(18, 50, 74)' || c.button === before[i].button || c.radius === before[i].radius)) throw new Error('a crossing did not follow: ' + JSON.stringify({before, after}));
    d.mark('restyled');
    d.beat('restyled');
    d.sfx('chime');
    const vo8 = sayOver(d, 'n8');
    await d.push(B(d, '.frame').first(), {scale: 1.12, ms: 3000, pad: 20});
    await vo8;
    await d.unfocus({ms: 400});

    // 7. Play again: the link survived.
    const vo9 = sayOver(d, 'n9');
    await play(d);
    await bclick(d, B(d, '.frame [data-link="seats"]'), {after: 500});
    if (await pageName(d) !== 'Seats') throw new Error('after the reload the link no longer opens Seats');
    await vo9;
    const vo10 = sayOver(d, 'n10a', {breathMs: 0});
    await d.hideCursor();
    await d.push(B(d, '.frame').first(), {scale: 1.08, ms: 2400, pad: 20});
    await vo10;
    d.mark('tagline');
    await d.sleep(600);
  } finally {
    mcp.close();
  }
}
