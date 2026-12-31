#!/usr/bin/env node
// The crawl-cart demo's scripted AI session, installed as `claude` (a canned
// stand-in, not a model). It shows every message typed to it and logs it to
// $CC_AI_LOG so the take can check it. Asked to run the cart's model, it runs
// the real `agnt crawl run` and prints what the command prints. Asked for the
// fix, it makes one real edit in cart.mjs and runs the same command again.
import fs from 'node:fs';
import {spawn} from 'node:child_process';

// `agnt run claude` asks `claude mcp get <name>`; answer yes, so agnt adds
// nothing to this stand-in's argv.
if (process.argv[2] === 'mcp') process.exit(0);

const c = {dim: '\x1b[2m', b: '\x1b[1m', cy: '\x1b[36m', y: '\x1b[33m', g: '\x1b[32m', r: '\x1b[31m', o: '\x1b[0m'};
const out = (s) => process.stdout.write(s.replace(/\n/g, '\r\n'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (o) => fs.appendFileSync(process.env.CC_AI_LOG, JSON.stringify({at: Date.now(), ...o}) + '\n');

const RUN = ['crawl', 'run', '--model', 'cart', '--seed', '42'];
const FILE = 'cart.mjs';
const EDIT = {from: '  for (const code of cart.removed.codes) useCode(cart, code);', to: '  cart.codes = cart.removed.codes;'};

// The screen: a transcript, a status line, and an input box between two rules.
const cols = () => process.stdout.columns || 80;
const wrap = (text) => text.split('\n').flatMap((l) => {
  const indent = l.match(/^ */)[0], w = Math.max(40, cols() - 6), rows = [];
  let row = '';
  for (const word of l.trim().split(' ')) {
    if (row && indent.length + row.length + 1 + word.length > w) { rows.push(indent + row); row = word; } else row = row ? row + ' ' + word : word;
  }
  return [...rows, indent + row];
});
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

// The real command. Its progress is printed line by line as it comes, cut to
// the width of the terminal, and its output at the end.
const crawl = () => new Promise((resolve, reject) => {
  print(`${c.g}●${c.o} ${c.b}agnt ${RUN.join(' ')}${c.o}`);
  const p = spawn('agnt', RUN, {stdio: ['ignore', 'pipe', 'pipe']});
  let stdout = '', stderr = '';
  p.stdout.on('data', (d) => { stdout += d; });
  let part = '';
  p.stderr.on('data', (d) => {
    stderr += d;
    const lines = (part + d).split('\n');
    part = lines.pop();
    for (const l of lines.filter((x) => x.trim())) print(`${/^FAILED/.test(l) ? c.r : /^PASSED/.test(l) ? c.g : c.dim}  ${l.slice(0, cols() - 4)}${c.o}`);
  });
  p.on('error', reject);
  p.on('exit', (code) => {
    status = '';
    const lines = stdout.trim().split('\n'), end = lines.findIndex((l) => l.startsWith('Run '));
    const tone = code ? c.r : c.g;
    print([...wrap(lines.slice(0, end < 0 ? undefined : end).join('\n')).map((l) => `${/^ +(\d+\. |cart\.)/.test(l) ? c.b : tone}  ${l}${c.o}`), ...(end < 0 ? [] : [`${c.dim}  … +${lines.length - end} lines${c.o}`])].join('\n'));
    log({ran: RUN.join(' '), code, stdout, ...(code ? {stderr: stderr.slice(-3000)} : {})});
    resolve({code, stdout});
  });
});

let chain = Promise.resolve();
async function handle(msg) {
  log({msg});
  print(`${c.y}> ${msg}${c.o}`);
  if (/fix/i.test(msg)) {
    await spin(`Reading ${FILE}`, 2600);
    const t = fs.readFileSync(FILE, 'utf8');
    if (t.split(EDIT.from).length !== 2) throw new Error(`the line to fix is not in ${FILE}`);
    fs.writeFileSync(FILE, t.replace(EDIT.from, EDIT.to));
    print(`${c.g}●${c.o} Edit ${FILE}\n${c.r}  - ${EDIT.from.trim()}${c.o}\n${c.g}  + ${EDIT.to.trim()}${c.o}`);
    log({fixed: FILE});
    // `node --watch` starts the shop again with the new file.
    await spin('Waiting for the shop', 2500);
    await crawl();
  } else if (/model/i.test(msg)) {
    const {code} = await crawl();
    if (code === 1) print(`${c.g}●${c.o} The shop breaks after "undo". Shall I fix it?`);
  }
}

print(`${c.cy}●${c.o} ${c.b}Claude${c.o}  ready in ${process.cwd().split('/').pop()}`);
log({started: true});
process.stdin.setRawMode?.(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  for (const ch of d.replace(/\x1b\[20[01]~/g, '')) {
    if (ch === '\x03') { out('\n'); process.stdin.setRawMode?.(false); process.exit(0); }
    if (ch === '\x7f') input = input.slice(0, -1);
    else if (ch === '\r') { const m = input.trim(); input = ''; if (m) chain = chain.then(() => handle(m)).catch((e) => { log({error: String(e)}); print('  ' + e.message); }); } else input += ch;
  }
  paint();
});
