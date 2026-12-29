// Gives the live demos' files the version of their build, as ?v=<hash>. The
// site's edge cache keeps a file for hours after a deploy, so under fixed names
// a new page would run with old scripts. Run at the end of the build.
//
//   node scripts/live-version.mjs [build dir]
//   node --test scripts/live-version.test.mjs
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

// The page's import map covers every module, however it is imported. engine.js
// and worker.js read ?v from their own address and pass it on to what they load.
export function versionLiveDemos(buildDir) {
  const dir = path.join(buildDir, 'live');
  const list = (d) => readdirSync(path.join(dir, d)).filter((f) => /\.(js|css|json)$/.test(f)).map((f) => d + f).sort();
  const files = [...list(''), ...list('demos/')];
  const hash = createHash('sha256');
  for (const f of files) hash.update(f + '\0').update(readFileSync(path.join(dir, f))).update('\0');
  const v = '?v=' + hash.digest('hex').slice(0, 12);
  const imports = Object.fromEntries(files.filter((f) => f.endsWith('.js')).map((f) => ['./' + f, './' + f + v]));
  const css = 'href="live.css"', js = '<script type="module" src="live.js">';
  let pages = 0;
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.html') && f !== 'index.html')) {
    const html = readFileSync(path.join(dir, f), 'utf8');
    if (!html.includes(css) || !html.includes(js)) throw new Error(`live-version: live/${f} does not load live.css and live.js the usual way`);
    writeFileSync(path.join(dir, f), html.replace(css, `href="live.css${v}"`)
      .replace(js, `<script type="importmap">${JSON.stringify({imports})}</script>\n<script type="module" src="live.js${v}">`));
    pages++;
  }
  return {pages, v};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const buildDir = process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'build');
  const {pages, v} = versionLiveDemos(buildDir);
  console.log(`live-version: ${pages} demo pages load their files with ${v}`);
}
