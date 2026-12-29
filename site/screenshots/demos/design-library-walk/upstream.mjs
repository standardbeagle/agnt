// Upstream for the design-library-walk demo: Roomkey, a four-page React booking app on
// loopback, React from the site's own node_modules (flow-history's shim). Each
// source file is compiled as it is asked for and served under its own name, as
// a development server does, so React can say which file drew what. On start
// the app is reset from app-src/ into app/; the AI's scripted edits only ever
// touch app/.
import fs from 'node:fs';
import http from 'node:http';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {vendorReact} from '../flow-history/upstream.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SRC = path.join(here, 'app-src');
export const APP = path.join(here, 'app');

export function resetApp() {
  fs.rmSync(APP, {recursive: true, force: true});
  fs.cpSync(SRC, APP, {recursive: true});
}

// compile turns one JSX file into JavaScript, with the site's own Babel.
const site = createRequire(path.resolve(here, '../../../package.json'));
const compile = (file) => site('@babel/core').transformSync(fs.readFileSync(file, 'utf8'), {
  filename: file, babelrc: false, configFile: false, retainLines: true,
  presets: [[site.resolve('@babel/preset-react'), {runtime: 'classic'}]],
}).code;
// sourceFile is the file of the app at an address, null when there is none.
function sourceFile(p) {
  const f = path.join(APP, p);
  return p.startsWith('/src/') && f.startsWith(path.join(APP, 'src') + path.sep) && fs.existsSync(f) ? f : null;
}

const TYPES = {'.js': 'text/javascript', '.css': 'text/css'};

export function serve(port) {
  const vendor = vendorReact();
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    const send = (code, type, body) => { res.writeHead(code, {'Content-Type': type, 'Cache-Control': 'no-store'}); res.end(body); };
    try {
      if (p === '/vendor/react.js') return send(200, TYPES['.js'], vendor);
      if (['/styles.css', '/font.css'].includes(p)) return send(200, TYPES[path.extname(p)], fs.readFileSync(path.join(APP, p)));
      const src = sourceFile(p);
      if (src) return send(200, TYPES['.js'], src.endsWith('.jsx') ? compile(src) : fs.readFileSync(src));
      // Re-imported when it changes, so an edit lands without a restart.
      const f = path.join(APP, 'pages.mjs');
      const {PAGES} = await import(pathToFileURL(f).href + '?v=' + fs.statSync(f).mtimeMs);
      if (PAGES[p]) return send(200, 'text/html; charset=utf-8', PAGES[p]);
      return send(404, 'text/plain', 'not found');
    } catch (e) {
      return send(500, 'text/plain', String((e && e.stack) || e));
    }
  });
  server.listen(port, '127.0.0.1');
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetApp();
  serve(Number(process.env.PORT || 18900));
}
