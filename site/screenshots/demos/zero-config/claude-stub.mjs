#!/usr/bin/env node
// The zero-config demo's scripted AI session, installed as `claude` (a canned
// stand-in, not a model). It reads its terminal input the way a coding tool
// does, shows every message agnt types into the session, and logs each one
// verbatim to $ZC_AI_LOG so the take can check it. For the three planted bugs
// it makes the real one-line edit in the project; the story is what arrives,
// not how the fix is found.
import fs from 'node:fs';
import {execFile} from 'node:child_process';

// `agnt run claude` asks `claude mcp get <name>`; answer yes, so agnt adds
// nothing to this stand-in's argv.
if (process.argv[2] === 'mcp') process.exit(0);

const c = {dim: '\x1b[2m', b: '\x1b[1m', cy: '\x1b[36m', y: '\x1b[33m', g: '\x1b[32m', o: '\x1b[0m'};
const out = (s) => process.stdout.write(s.replace(/\n/g, '\r\n'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (o) => fs.appendFileSync(process.env.ZC_AI_LOG, JSON.stringify({at: Date.now(), ...o}) + '\n');
const wrap = (text, w) => text.split('\n').flatMap((l) => {
  const rows = [];
  let row = '';
  for (const word of l.split(' ')) {
    if (row && row.length + 1 + word.length > w) { rows.push(row); row = word; } else row = row ? row + ' ' + word : word;
  }
  rows.push(row);
  return rows;
});

const FIXES = [
  {re: /Build failed.*src\/cart\.ts/, file: 'src/cart.ts', from: 'l.price * l.qty, 0;', to: 'l.price * l.qty, 0);'},
  {re: /\/api\/checkout/, file: 'server/checkout.ts', busyMs: 16500, from: 'customer.address.zip', to: 'customer.address?.zip'},
  {re: /'off'|main\.ts/, file: 'src/main.ts', from: 'total(coupon.off)', to: 'total(coupon?.off)'},
];
// Marks what it was told as read, as a real AI's get_incidents pull does.
const pull = () => new Promise((r) => execFile('agnt', ['incidents', 'read'], () => r()));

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

// Working: the spinner is terminal output, so agnt sees a busy session.
const spin = async (what, ms) => {
  const until = Date.now() + ms, g = '✻✽✶✢';
  for (let i = 0; Date.now() < until; i++) { status = `${c.cy}${g[i % 4]}${c.o} ${what}…`; paint(); await sleep(120); }
  status = '';
  paint();
};

let chain = Promise.resolve();
async function handle(msg, rx) {
  log({msg, rx});
  const w = Math.max(40, (process.stdout.columns || 80) - 4);
  const rows = wrap(msg, w);
  const shown = rows.slice(0, 12);
  print(`${c.y}> ${shown.join(`\n  `)}${c.o}` + (rows.length > shown.length ? `\n${c.dim}  … ${rows.length - shown.length} more lines${c.o}` : ''));
  if (/^\[agnt\]/.test(msg)) await pull();
  await spin('Reading', 900);
  const fix = FIXES.find((f) => f.re.test(msg) && fs.readFileSync(f.file, 'utf8').includes(f.from));
  if (!fix) return;
  // Working: the spinner is terminal output, so agnt sees a busy session.
  log({working: fix.file});
  await spin(`Working on ${fix.file}`, fix.busyMs || 2000);
  fs.writeFileSync(fix.file, fs.readFileSync(fix.file, 'utf8').replace(fix.from, fix.to));
  print(`${c.g}●${c.o} Edit ${fix.file}\n${c.dim}  + ${fix.to}${c.o}`);
  log({fixed: fix.file});
}

print(`${c.cy}●${c.o} ${c.b}Claude${c.o}  ready in ${process.cwd().split('/').pop()}`);
log({started: true, argv: process.argv.slice(2).length});
process.stdin.setRawMode?.(true);
process.stdin.setEncoding('utf8');
let buf = '';
process.stdin.on('data', (d) => {
  for (const ch of d) {
    if (ch === '\x03') { out('\n'); process.stdin.setRawMode?.(false); process.exit(0); }
    if (ch === '\r') { const m = buf.trim(), rx = Date.now(); buf = ''; input = ''; paint(); if (m) chain = chain.then(() => handle(m, rx)).catch((e) => log({error: String(e)})); } else buf += ch;
  }
  input = buf; paint();
});
