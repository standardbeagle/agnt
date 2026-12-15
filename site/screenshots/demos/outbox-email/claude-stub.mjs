#!/usr/bin/env node
// The outbox-email demo's scripted AI session, installed as `claude` (a canned
// stand-in, not a model). It reads its terminal input the way a coding tool
// does, shows every message agnt sends into the session, and logs each one
// verbatim to $OE_AI_LOG so the take can check it. Told about the email, it
// makes the real edits in the template, has the shop send the order email
// again, and reads the new one back from agnt's own outbox (the OUTBOX verb
// the `outbox` MCP tool uses).
import fs from 'node:fs';
import net from 'node:net';

// `agnt run claude` asks `claude mcp get <name>`; answer yes, so agnt adds
// nothing to this stand-in's argv.
if (process.argv[2] === 'mcp') process.exit(0);

const c = {dim: '\x1b[2m', b: '\x1b[1m', cy: '\x1b[36m', y: '\x1b[33m', g: '\x1b[32m', o: '\x1b[0m'};
const out = (s) => process.stdout.write(s.replace(/\n/g, '\r\n'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (o) => fs.appendFileSync(process.env.OE_AI_LOG, JSON.stringify({at: Date.now(), ...o}) + '\n');
const wrap = (text, w) => text.split('\n').flatMap((l) => {
  const rows = [];
  let row = '';
  for (const word of l.split(' ')) {
    if (row && row.length + 1 + word.length > w) { rows.push(row); row = word; } else row = row ? row + ' ' + word : word;
  }
  rows.push(row);
  return rows;
});

const TEMPLATE = 'emails/order.html';
const EDITS = [
  {from: '{{first_name}}', to: '{{name}}'},
  {from: '>Totl<', to: '>Total<'},
  {from: 'background:#e0457b', to: 'background:#1d3fbb'},
];
const daemon = (line, data) => new Promise((resolve, reject) => {
  const s = net.createConnection(process.env.AGNT_SOCKET);
  let buf = '';
  const b64 = Buffer.from(JSON.stringify(data)).toString('base64');
  s.on('connect', () => s.write(`${line} -- ${b64.length}\n${b64};;\n`));
  s.on('data', (d) => {
    buf += d;
    const i = buf.indexOf(';;');
    if (i < 0) return;
    s.destroy();
    const r = buf.slice(0, i).trim();
    try { resolve(JSON.parse(Buffer.from(r.slice(r.indexOf('\n') + 1), 'base64').toString('utf8'))); } catch { reject(new Error(r)); }
  });
  s.on('error', reject);
});

// The screen: a transcript, a status line, and an input box between two rules,
// the frame agnt reads to see whether a typed message was submitted.
const cols = () => process.stdout.columns || 80;
const history = [];
let status = '', input = '', drawn = false;
const footer = () => {
  const rule = c.dim + '─'.repeat(cols()) + c.o;
  return `${status}\n${rule}\n${c.dim}>${c.o} ${input.replace(/\s+/g, ' ').slice(-(cols() - 4))}\n${rule}`;
};
const paint = (text) => {
  out((drawn ? '\r\x1b[3A\x1b[J' : '') + (text === undefined ? '' : text + '\n') + footer());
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
  if (!/corrections? on an email/.test(msg)) return;
  await spin(`Reading ${TEMPLATE}`, 4600);
  let t = fs.readFileSync(TEMPLATE, 'utf8');
  for (const e of EDITS) {
    if (!t.includes(e.from)) throw new Error(`${e.from} is not in the template`);
    t = t.replace(e.from, e.to);
  }
  fs.writeFileSync(TEMPLATE, t);
  print(`${c.g}●${c.o} Edit ${TEMPLATE}\n${EDITS.map((e) => `${c.dim}  - ${e.from}${c.o}\n${c.g}  + ${e.to}${c.o}`).join('\n')}`);
  log({fixed: TEMPLATE});
  const number = msg.match(/order (\d+) is confirmed/)[1];
  await spin('Sending the order email again', 2200);
  const r = await fetch(`http://127.0.0.1:${process.env.OE_SHOP_PORT}/api/orders/${number}/resend`, {method: 'POST'});
  if (!r.ok) throw new Error('resend answered ' + r.status);
  const here = {directory: process.cwd()};
  const list = await daemon('OUTBOX LIST', here);
  const shown = await daemon(`OUTBOX SHOW ${list.messages[0].id}`, here);
  const html = shown.message.html;
  const ok = html.includes('Thanks, Rae!') && html.includes('>Total<') && /id="track"[^>]*background:#1d3fbb/.test(html) && !html.includes('{{');
  print(`${c.g}●${c.o} outbox show ${shown.message.id}\n${ok ? `${c.g}  Thanks, Rae!  ·  Total  ·  blue button${c.o}` : '  the email is still wrong'}`);
  log({checked: shown.message.id, ok});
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
