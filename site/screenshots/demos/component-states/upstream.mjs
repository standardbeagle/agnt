// Upstream for component-states: Kiln, the synthetic component library an AI
// assistant built, in app/: the pages, classes and rules of the test fixture
// internal/coverage/designlib/testdata/kiln, dressed as a pottery studio. A
// new rule or class here can change the film's 137 states. Its stylesheet
// is split at its section comments into src/*.css beside this file (reset on
// every take, gitignored), and /kiln.css is bundled from those on every
// request with a standard source map, as a dev build would. So the scripted
// AI edits a source file, never the fixture, and the edit shows on the next
// crawl. Loopback only; PORT comes from the engine.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE = path.join(here, 'app');
export const SRC = path.join(here, 'src');
const ROUTES = {'/': 'index.html', '/settings': 'settings.html', '/billing': 'billing.html'};
const SECTIONS = {'/* Buttons */': 'buttons.css', '/* Fields */': 'fields.css', '/* Badges and toggles */': 'controls.css'};
const ORDER = ['base.css', ...Object.values(SECTIONS)];

// Write Kiln's own source files again, as the fixture has them.
export function resetSources() {
  const files = {'base.css': ''};
  let at = 'base.css';
  for (const row of fs.readFileSync(path.join(FIXTURE, 'kiln.css'), 'utf8').split(/(?<=\n)/)) {
    at = SECTIONS[row.trim()] || at;
    files[at] = (files[at] || '') + row;
  }
  if (Object.keys(files).length !== ORDER.length) throw new Error('kiln.css lost a section: ' + Object.keys(files));
  fs.mkdirSync(SRC, {recursive: true});
  for (const [name, css] of Object.entries(files)) fs.writeFileSync(path.join(SRC, name), css);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const vlq = (n) => {
  let v = n < 0 ? (-n << 1) | 1 : n << 1, out = '';
  do { const d = v & 31; v >>= 5; out += B64[v ? d | 32 : d]; } while (v);
  return out;
};

// Concatenate the sources with a version 3 source map: one segment at the
// start of each line and after each `{` and `;`, where a rule or a
// declaration begins.
export function bundle() {
  const text = ORDER.map((f) => fs.readFileSync(path.join(SRC, f), 'utf8'));
  const mappings = [];
  let pSrc = 0, pLine = 0, pCol = 0;
  text.forEach((css, src) => css.split(/(?<=\n)/).filter(Boolean).forEach((row, line) => {
    const segs = [];
    let gen = 0;
    for (let i = 0; i < row.length; i++) {
      if ((i && !'{;'.includes(row[i - 1])) || '}\n'.includes(row[i])) continue;
      segs.push(vlq(i - gen) + vlq(src - pSrc) + vlq(line - pLine) + vlq(i - pCol));
      gen = i; pSrc = src; pLine = line; pCol = i;
    }
    mappings.push(segs.join(','));
  }));
  return {
    css: text.join('') + '/*# sourceMappingURL=kiln.css.map */\n',
    map: JSON.stringify({version: 3, file: 'kiln.css', sources: ORDER.map((f) => 'src/' + f), sourcesContent: text, names: [], mappings: mappings.join(';')}),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.env.KEEP_WORK) resetSources();
  const PORT = Number(process.env.PORT) || 8394;
  http.createServer((req, res) => {
    const {pathname} = new URL(req.url, 'http://x');
    const send = (type, body) => { res.writeHead(200, {'Content-Type': type, 'Cache-Control': 'no-store'}); res.end(body); };
    if (ROUTES[pathname]) return send('text/html; charset=utf-8', fs.readFileSync(path.join(FIXTURE, ROUTES[pathname])));
    if (pathname === '/kiln.css') return send('text/css; charset=utf-8', bundle().css);
    if (pathname === '/epilogue.woff2') return send('font/woff2', fs.readFileSync(path.join(FIXTURE, 'epilogue.woff2')));
    if (pathname === '/kiln.css.map') return send('application/json', bundle().map);
    res.writeHead(404); res.end('not found');
  }).listen(PORT, '127.0.0.1', () => console.log(`kiln upstream on http://127.0.0.1:${PORT}/`));
}
