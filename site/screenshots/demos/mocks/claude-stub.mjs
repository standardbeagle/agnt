#!/usr/bin/env node
// The mocks demo's scripted AI session, installed as `claude` (a canned
// stand-in, not a model). It reads its terminal input the way a coding tool
// does and logs what it was told and did to $MK_AI_LOG, so the take can check
// it. What it does is real: it calls agnt's `mocks` tool through `agnt mcp`,
// the server Claude Code starts, reads the shop's orders, and edits the
// webhook code on disk.
import fs from 'node:fs';
import {startMCP} from './mcp.mjs';

// `agnt run claude` asks `claude mcp get <name>`; answer yes, so agnt adds
// nothing to this stand-in's argv.
if (process.argv[2] === 'mcp') process.exit(0);

const c = {dim: '\x1b[2m', b: '\x1b[1m', cy: '\x1b[36m', y: '\x1b[33m', g: '\x1b[32m', r: '\x1b[31m', o: '\x1b[0m'};
const out = (s) => process.stdout.write(s.replace(/\n/g, '\r\n'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (o) => fs.appendFileSync(process.env.MK_AI_LOG, JSON.stringify({at: Date.now(), ...o}) + '\n');
const wrap = (text, w) => text.split('\n').flatMap((l) => {
  const rows = [];
  let row = '';
  for (const word of l.split(' ')) {
    if (row && row.length + 1 + word.length > w) { rows.push(row); row = word; } else row = row ? row + ' ' + word : word;
  }
  rows.push(row);
  return rows;
});

const CODE = 'webhook.mjs';
const FIX = {before: "  order.status = 'paid';\n", line: "  if (order.status === 'paid') return;\n"};
const orders = async () => (await fetch(`http://127.0.0.1:${process.env.SHOP_PORT}/api/orders`)).json();
let mcp;
const mocks = async (args) => {
  if (!mcp) { mcp = startMCP({cwd: process.cwd(), env: {}}); await mcp.init(); }
  const r = await mcp.call('mocks', args);
  if (r.isError) throw new Error(r.text);
  return r.structured.result;
};

// The screen: a transcript, a status line, and an input box between two rules,
// the frame agnt reads to see whether a typed message was submitted.
const cols = () => process.stdout.columns || 80;
const history = [];
let status = '', input = '', drawn = false;
const footer = () => {
  const rule = c.dim + '─'.repeat(cols()) + c.o;
  const typed = input.replace(/\s+/g, ' ').slice(-(cols() - 4));
  // The cursor ends after what is typed, not after the lower rule.
  return `${status}\n${rule}\n${c.dim}>${c.o} ${typed}\n${rule}\r\x1b[1A\x1b[${2 + typed.length}C`;
};
const paint = (text) => {
  out((drawn ? '\r\x1b[2A\x1b[J' : '') + (text === undefined ? '' : text + '\n') + footer());
  drawn = true;
};
const print = (text) => { history.push(text); paint(text); };
process.stdout.on('resize', () => { drawn = false; out('\x1b[2J\x1b[H' + history.slice(-12).map((h) => h + '\n').join('')); paint(); });
const spin = async (what, ms) => {
  const until = Date.now() + ms, g = '✻✽✶✢';
  for (let i = 0; Date.now() < until; i++) { status = `${c.cy}${g[i % 4]}${c.o} ${what}…`; paint(); await sleep(120); }
  status = '';
  paint();
};

let chain = Promise.resolve();
async function handle(msg, rx) {
  log({msg, rx});
  print(`${c.y}> ${wrap(msg, Math.max(40, cols() - 4)).join('\n  ')}${c.o}`);
  if (/webhook again|twice too/.test(msg)) {
    await spin('Asking agnt which webhooks it sent', /too/.test(msg) ? 300 : 1300);
    const {deliveries} = await mocks({action: 'log', service: 'stripe'});
    const first = deliveries.find((x) => x.type === 'payment_intent.succeeded');
    if (first?.state !== 'delivered') throw new Error('no delivered payment webhook to send again');
    const sent = await mocks({action: 'event', service: 'stripe', event: 'redeliver', params: {event_id: first.event_id}});
    if (sent.state !== 'delivered' || sent.event_id !== first.event_id) throw new Error('not delivered again: ' + JSON.stringify(sent));
    const [order] = await orders();
    print(`${c.g}●${c.o} ${c.b}agnt mocks${c.o} redeliver\n  ${sent.type}\n${c.dim}  ${sent.event_id}${c.o}\n  the shop answered ${sent.status}`);
    print(`${order.boxes_sent > 1 ? c.r : c.g}●${c.o} Order ${order.order}: ${c.b}${order.boxes_sent} ${order.boxes_sent === 1 ? 'box' : 'boxes'}${c.o} packed`);
    log({redelivered: sent.event_id, order: order.order, boxes: order.boxes_sent});
  } else if (/fix it/.test(msg)) {
    await spin(`Reading ${CODE}`, 3200);
    print(`${c.g}●${c.o} The shop packs a box every time Stripe says\n  "paid", even for an order it has packed.`);
    await spin(`Editing ${CODE}`, 2200);
    const code = fs.readFileSync(CODE, 'utf8');
    if (code.split(FIX.before).length !== 2) throw new Error('the line to guard is not there');
    fs.writeFileSync(CODE, code.replace(FIX.before, FIX.line + FIX.before));
    print(`${c.g}●${c.o} Edit ${CODE}\n${c.g}  +${FIX.line.trimEnd()}${c.o}\n${c.dim}   ${FIX.before.trimEnd()}\n     order.boxes_sent += 1; // tell the kitchen${c.o}`);
    log({fixed: CODE});
  }
}

print(`${c.cy}●${c.o} ${c.b}Claude${c.o}  ready in ${process.cwd().split('/').pop()}`);
log({started: true});
process.stdin.setRawMode?.(true);
process.stdin.setEncoding('utf8');
let buf = '';
// agnt sends a message of several lines as one bracketed paste; the lines in
// it are not submits.
let pasting = false;
process.stdout.write('\x1b[?2004h');
process.stdin.on('data', (d) => {
  for (const part of d.split(/(\x1b\[20[01]~)/)) {
    if (part === '\x1b[200~') { pasting = true; continue; }
    if (part === '\x1b[201~') { pasting = false; continue; }
    for (const ch of part) {
      if (ch === '\x03') { out('\n'); process.stdin.setRawMode?.(false); process.exit(0); }
      if (ch === '\r' && !pasting) { const m = buf.trim(), rx = Date.now(); buf = ''; input = ''; paint(); if (m) chain = chain.then(() => handle(m, rx)).catch((e) => { log({error: String(e)}); print('  ' + e.message); }); } else buf += ch === '\r' ? '\n' : ch;
    }
  }
  input = buf; paint();
});
