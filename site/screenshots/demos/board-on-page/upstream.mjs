// Per-demo upstream: a dev server for the working copy (seed.mjs). /app.js is
// src/main.tsx bundled with webpack and Babel from the docs site's own
// node_modules, rebuilt when a source file is added or changed, so the page
// the browser shows always comes from the .tsx files. PORT comes from the
// engine. Loopback only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {seed, APP} from './seed.mjs';

seed();
const require = createRequire(import.meta.url);
const webpack = require('webpack');
const SRC = path.join(APP, 'src'), DIST = path.join(APP, '..', 'dist');
const compiler = webpack({
  mode: 'production', target: 'web', context: APP, entry: path.join(SRC, 'main.tsx'), performance: false, cache: {type: 'memory'},
  output: {path: DIST, filename: 'app.js'},
  resolve: {extensions: ['.tsx', '.ts', '.js']},
  module: {rules: [{test: /\.tsx?$/, loader: require.resolve('babel-loader'), options: {
    babelrc: false, configFile: false,
    presets: [require.resolve('@babel/preset-typescript'), [require.resolve('@babel/preset-react'), {runtime: 'automatic'}]],
  }}]},
});
const stamp = () => fs.readdirSync(SRC, {recursive: true}).sort().map((f) => { const s = fs.statSync(path.join(SRC, f)); return f + s.mtimeMs + ':' + s.size; }).join();
let built = '', queue = Promise.resolve();
const build = () => (queue = queue.catch(() => {}).then(() => new Promise((done, fail) => {
  const now = stamp();
  if (now === built) return done();
  compiler.run((err, stats) => {
    if (err || stats.hasErrors()) return fail(err || new Error(stats.toString({all: false, errors: true})));
    built = now;
    done();
  });
})));
await build();

const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'};
http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  let file = path.join(APP, 'index.html');               // every route is the same shell
  if (p.startsWith('/api/')) file = path.join(APP, 'data', path.basename(p) + '.json');
  else if (path.extname(p)) file = path.join(p === '/app.js' ? DIST : APP, path.basename(p));
  try {
    if (p === '/app.js') await build();
    const body = fs.readFileSync(file);
    res.writeHead(200, {'content-type': TYPES[path.extname(file)] || 'text/plain', 'cache-control': 'no-store'});
    res.end(body);
  } catch (e) {
    console.error(e.message);
    res.writeHead(e.code === 'ENOENT' ? 404 : 500); res.end(e.message);
  }
}).listen(Number(process.env.PORT), '127.0.0.1');
