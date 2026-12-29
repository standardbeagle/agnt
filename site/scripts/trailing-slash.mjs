// Adds X/index.html beside each built X.html so trailing-slash links resolve
// on GitHub Pages while canonical URLs stay slash-free (run at the end of build).
import {existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const SKIP = new Set(['index.html', '404.html']);
const REDIRECT =
  "<script>{const p=location.pathname.replace(/\\/+$/,'');if(p&&p!==location.pathname)location.replace(p+location.search+location.hash)}</script>";

function walkHtml(dir, out = []) {
  for (const e of readdirSync(dir, {withFileTypes: true})) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkHtml(p, out);
    else if (e.name.endsWith('.html') && !SKIP.has(e.name)) out.push(p);
  }
  return out;
}

function redirectHtml(name, html) {
  if (/<meta\b[^>]*\bname="generator"[^>]*\bcontent="Docusaurus\b/i.test(html) && /<head(?:\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}\n${REDIRECT}`);
  }
  const target = `../${encodeURIComponent(name)}`;
  const canon = html.match(/<link\b[^>]*\brel="canonical"[^>]*>/i)?.[0] ?? '';
  return `<!doctype html><meta charset="utf-8">${canon}<meta http-equiv="refresh" content="0; url=${target}">${REDIRECT}<p><a href="${target}">Redirecting</a></p>\n`;
}

export function addTrailingSlashes(buildDir) {
  let written = 0;
  for (const file of walkHtml(buildDir)) {
    const name = path.basename(file, '.html');
    const dir = path.join(path.dirname(file), name);
    const dest = path.join(dir, 'index.html');
    const st = statSync(dir, {throwIfNoEntry: false});
    if ((st && !st.isDirectory()) || existsSync(dest)) continue;
    mkdirSync(dir, {recursive: true});
    writeFileSync(dest, redirectHtml(name, readFileSync(file, 'utf8')));
    written++;
  }
  return written;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const buildDir = process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'build');
  console.log(`trailing-slash: wrote ${addTrailingSlashes(buildDir)} pages`);
}
