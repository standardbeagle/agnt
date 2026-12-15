// Upstream for the flow-history demo: Ledgerline, a three-page React order desk
// with its own JSON API, on loopback. React comes from the site's own
// node_modules (react / react-dom development CJS builds), wrapped in a tiny
// module shim so the app needs no build step. On start the app is reset from
// app-src/ into app/ — the AI's scripted edits only ever touch app/.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SRC = path.join(here, 'app-src');
export const APP = path.join(here, 'app');

export function resetApp() {
  fs.rmSync(APP, {recursive: true, force: true});
  fs.mkdirSync(APP, {recursive: true});
  for (const f of fs.readdirSync(SRC)) fs.copyFileSync(path.join(SRC, f), path.join(APP, f));
}

// vendorReact concatenates React's CJS development builds behind a minimal
// require(): react, scheduler, react-dom, react-dom/client.
export function vendorReact() {
  const req = createRequire(path.resolve(here, '../../../package.json'));
  // Package dirs via their main entry: "exports" hides the cjs/ subpaths.
  const dir = (pkg) => path.dirname(req.resolve(pkg));
  const file = (spec) => {
    const [pkg, ...rest] = spec.split('/');
    return fs.readFileSync(path.join(dir(pkg), ...rest), 'utf8');
  };
  const mods = {
    react: file('react/cjs/react.development.js'),
    scheduler: file('scheduler/cjs/scheduler.development.js'),
    'react-dom': file('react-dom/cjs/react-dom.development.js'),
    'react-dom/client': file('react-dom/cjs/react-dom-client.development.js'),
  };
  let out = 'var process = {env: {NODE_ENV: "development"}};\n(function(){\nvar defs = {}, cache = {};\n' +
    'function require(n){ if (cache[n]) return cache[n].exports; if (!defs[n]) throw new Error("vendor: no module " + n);' +
    ' var m = cache[n] = {exports: {}}; defs[n](m, m.exports, require); return m.exports; }\n';
  for (const [name, src] of Object.entries(mods)) {
    out += `defs[${JSON.stringify(name)}] = function (module, exports, require) {\n${src}\n};\n`;
  }
  out += 'window.React = require("react"); window.ReactDOMClient = require("react-dom/client");\n})();\n';
  return out;
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Ledgerline</title>
<link rel="stylesheet" href="/styles.css"></head><body><div id="root"></div>
<script src="/vendor/react.js"></script><script src="/app.js"></script></body></html>`;

async function loadAPI() {
  const f = path.join(APP, 'api.mjs');
  const v = fs.statSync(f).mtimeMs;
  return import(pathToFileURL(f).href + '?v=' + v);
}

export function serve(port) {
  const vendor = vendorReact();
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    try {
      if (u.pathname.startsWith('/api/')) {
        const api = await loadAPI();
        const r = api.route(req.method, req.url);
        if (!r) { res.writeHead(404, {'Content-Type': 'application/json'}); res.end('{"error":"not found"}'); return; }
        const [status, body, delay] = r;
        await new Promise((ok) => setTimeout(ok, delay || 0));
        res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
        res.end(JSON.stringify(body));
        return;
      }
      if (u.pathname === '/vendor/react.js') { res.writeHead(200, {'Content-Type': 'text/javascript'}); res.end(vendor); return; }
      if (u.pathname === '/app.js' || u.pathname === '/styles.css') {
        const body = fs.readFileSync(path.join(APP, u.pathname.slice(1)));
        res.writeHead(200, {'Content-Type': u.pathname.endsWith('.js') ? 'text/javascript' : 'text/css', 'Cache-Control': 'no-store'});
        res.end(body);
        return;
      }
      if (u.pathname === '/archivo.woff2') { res.writeHead(200, {'Content-Type': 'font/woff2'}); res.end(fs.readFileSync(path.join(here, 'fonts', 'archivo.woff2'))); return; }
      if (u.pathname === '/' || u.pathname === '/order' || u.pathname === '/cart') {
        res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
        res.end(PAGE);
        return;
      }
      res.writeHead(404); res.end();
    } catch (e) {
      res.writeHead(500, {'Content-Type': 'text/plain'}); res.end(String(e && e.stack || e));
    }
  });
  server.listen(port, '127.0.0.1');
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  resetApp();
  serve(Number(process.env.PORT || 8077));
}
