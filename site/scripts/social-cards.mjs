// Per-page Open Graph cards for the docs site: static/img/social/<doc-id>.png,
// one per doc, plus the site-wide fallback static/img/agnt-social-card.png
// that non-doc pages use (themeConfig.image). src/theme/DocItem/Metadata
// points each doc's og:image at its card.
//
//   node scripts/social-cards.mjs                render every card
//   node scripts/social-cards.mjs --only a,b     render only these doc ids
//                                                ("site" = the fallback card)
//   node scripts/social-cards.mjs --check        render nothing; fail if any doc
//                                                has no card (npm prebuild)
//   node --test scripts/social-cards.test.mjs    sizes, strays, built og:image
//
// Render on a fleet runner, not the hub. The card reads the doc's title, its
// front-matter description (else its first paragraph) and, when the page shows
// a demo, that demo's poster frame, or a clean frame from the demo video when
// agnt's badge covers the poster (see chooseShot). A title too long to sit
// beside the frame gets a card without it. Fonts are vendored in
// scripts/fonts (SIL OFL) so every machine renders the same card. A title or
// description that does not fit is a hard error, never a clipped card.
import {fileURLToPath, pathToFileURL} from 'node:url';
import {readdirSync, readFileSync, existsSync, mkdirSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.join(here, '..');
const docsDir = path.join(site, 'docs');
const imgDir = path.join(site, 'static', 'img');
export const cardDir = path.join(imgDir, 'social');
export const fallbackCard = path.join(imgDir, 'agnt-social-card.png');

// --- the doc index ---------------------------------------------------------

function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, {withFileTypes: true})) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (/\.mdx?$/.test(e.name) && !e.name.startsWith('_')) out.push(p);
  }
  return out;
}

// The docs use single-line front matter values, plain or quoted.
function frontMatter(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(src);
  if (!m) return {fm: {}, body: src};
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v.startsWith('"') && v.endsWith('"')) v = JSON.parse(v);
    else if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1).replace(/''/g, "'");
    else v = v.replace(/\s+#.*$/, ''); // a trailing YAML comment
    fm[kv[1]] = v;
  }
  return {fm, body: src.slice(m[0].length)};
}

const plain = (s) =>
  s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|\W)[*_]([^*_]+)[*_](?=\W|$)/g, '$1$2')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();

// The first prose paragraph: what Docusaurus itself falls back to.
function firstParagraph(body) {
  const para = [];
  let fence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const t = line.trim();
    if (!t) { if (para.length) break; continue; }
    if (/^(import |export |#|<|:::|\||>|- |\* |\d+\. )/.test(t)) { if (para.length) break; continue; }
    para.push(t);
  }
  return plain(para.join(' '));
}

const SECTIONS = {
  api: 'Reference',
  concepts: 'Concept',
  demos: 'Demo',
  features: 'Feature',
  guides: 'Guide',
  'use-cases': 'Use case',
};
const ROOT_SECTIONS = {
  intro: 'Introduction',
  'getting-started': 'Get started',
  'agnt-kdl': 'Reference',
  roadmap: 'Roadmap',
  scenarios: 'Scenarios',
};

export function collectDocs() {
  return walk(docsDir)
    .map((file) => {
      const rel = path.relative(docsDir, file).replace(/\\/g, '/');
      const dir = path.posix.dirname(rel);
      const base = path.posix.basename(rel).replace(/\.mdx?$/, '');
      const src = readFileSync(file, 'utf8');
      const {fm, body} = frontMatter(src);
      const id = (dir === '.' ? '' : dir + '/') + (fm.id || base);
      const h1 = /^#\s+(.+)$/m.exec(body);
      const title = plain(fm.title || (h1 && h1[1]) || base);
      const description = plain(fm.description || firstParagraph(body));
      // The first demo on the page: its poster, and the video it fronts.
      const tag = /<\w+[^>]*\bposter="\/img\/([\w-]+-poster\.webp)"[^>]*>/.exec(body);
      const poster = tag || /\/img\/([\w-]+-poster\.webp)/.exec(body);
      const video = tag && /\bsrc="\/((?:video|img)\/[\w-]+\.webm)"/.exec(tag[0]);
      const section = dir === '.' ? ROOT_SECTIONS[base] || 'Docs' : SECTIONS[dir.split('/')[0]] || 'Docs';
      return {
        id,
        file: rel,
        title,
        description,
        section,
        poster: poster && existsSync(path.join(imgDir, poster[1])) ? poster[1] : null,
        video: video && existsSync(path.join(site, 'static', video[1])) ? video[1] : null,
        image: fm.image || null,
        draft: fm.draft === 'true',
      };
    })
    // Draft docs are not in a production build, so they get no card.
    .filter((d) => !d.draft)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export const cardPath = (id) => path.join(cardDir, `${id}.png`);

// --- the card --------------------------------------------------------------

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]);
const fileUrl = (p) => pathToFileURL(p).href;

// doc.shot: the image URL for the right-hand frame (a poster, or a clean
// frame pulled from the demo video), or null for a typographic card.
function cardHTML(doc) {
  const logo = readFileSync(path.join(here, 'standard-beagle-logo.svg'), 'utf8');
  const mark = readFileSync(path.join(imgDir, 'logo.svg'), 'utf8');
  const shot = doc.shot ? `<figure class="shot"><img src="${doc.shot}" alt=""></figure>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Montserrat";src:url("${fileUrl(path.join(here, 'fonts', 'Montserrat-latin.woff2'))}") format("woff2");font-weight:100 900}
@font-face{font-family:"Nunito";src:url("${fileUrl(path.join(here, 'fonts', 'Nunito-latin.woff2'))}") format("woff2");font-weight:200 1000}
*{box-sizing:border-box;margin:0}
html,body{width:1200px;height:630px;overflow:hidden}
body{background:#f1faf7;color:#1d2a27;font-family:"Nunito",sans-serif;display:flex;flex-direction:column}
.main{flex:1;display:flex;align-items:center;gap:40px;padding:0 64px}
.main.has-shot{padding-right:48px}
.text{flex:1;min-width:0}
.eyebrow{font:700 22px/1 "Montserrat";letter-spacing:.14em;text-transform:uppercase;color:#b94402;margin-bottom:22px}
h1{font-family:"Montserrat";font-weight:800;color:#08312a;letter-spacing:-.015em;line-height:1.08}
.desc{margin-top:20px;line-height:1.38;font-weight:500;color:#3d4c48}
.shot{flex:none;position:relative;width:580px;height:380px;border-radius:12px;overflow:hidden;border:1px solid #c9d8d3;background:#fff;box-shadow:0 2px 6px rgba(8,49,42,.12)}
/* The frame shows the top 88% of the 16:9 image at full height, centred
   left-right: the bottom 12% is the video's burned-in caption band. */
.shot img{position:absolute;top:0;left:50%;height:${(100 / 0.88).toFixed(2)}%;width:auto;transform:translateX(-50%);display:block}
.foot{flex:none;height:96px;background:#fff;border-top:1px solid #dfe7e4;display:flex;align-items:center;justify-content:space-between;padding:0 64px}
.brand{display:flex;align-items:center}
.brand svg{height:38px;width:auto;display:block}
.brand .prod svg{width:32px;height:32px;margin-right:12px}
.prod{display:flex;align-items:center;margin-left:18px;padding-left:18px;border-left:2px solid #dfe7e4;font:800 32px/38px "Montserrat";letter-spacing:-.01em;color:#08312a}
.url{font:600 24px/1 "Montserrat";color:#08312a}.url b{color:#e05403;font-weight:700}
.rule{position:absolute;left:0;top:0;width:12px;height:534px;background:#e05403}
</style></head><body><div class="rule"></div>
<div class="main${shot ? ' has-shot' : ''}"><div class="text"><p class="eyebrow">${esc(doc.section)}</p><h1 id="t">${esc(doc.title)}</h1>${doc.description ? `<p class="desc" id="d">${esc(doc.description)}</p>` : ''}</div>${shot}</div>
<div class="foot"><div class="brand">${logo}<span class="prod">${mark}agnt</span></div><span class="url">dev.standardbeagle.com/<b>agnt</b></span></div>
</body></html>`;
}

// Fit the title (at most 3 lines, stepping the size down) and the description
// (at most 3 lines, stepping the size down, and only then shortened at a word
// with an ellipsis). Returns a problem string, or null when the card fits.
async function fit(page, {hasShot}) {
  return page.evaluate(({hasShot}) => {
    const lines = (el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
    const t = document.getElementById('t');
    const sizes = hasShot ? [52, 46, 42, 38, 34] : [72, 64, 56, 50, 44];
    let ok = false;
    for (const s of sizes) {
      t.style.fontSize = s + 'px';
      if (lines(t) <= 3) { ok = true; break; }
    }
    if (!ok) return `title needs more than 3 lines at ${sizes.at(-1)}px`;
    const d = document.getElementById('d');
    if (d) {
      const dsizes = hasShot ? [24, 22, 20] : [28, 26, 24];
      for (const s of dsizes) {
        d.style.fontSize = s + 'px';
        if (lines(d) <= 3) break;
      }
      const words = d.textContent.split(' ');
      while (lines(d) > 3 && words.length > 3) {
        words.pop();
        d.textContent = words.join(' ').replace(/[\s,;:.–—-]+$/, '') + '…';
      }
      if (lines(d) > 3) return 'description does not fit';
    }
    // Nothing may overflow the content area above the footer.
    const main = document.querySelector('.main').getBoundingClientRect();
    for (const el of document.querySelectorAll('.text, .shot, .brand, .url')) {
      const r = el.getBoundingClientRect();
      const box = el.closest('.foot') ? document.querySelector('.foot').getBoundingClientRect() : main;
      if (r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5 || r.right > box.right + 0.5 || r.left < box.left - 0.5) return `${el.className} overflows the card`;
    }
    const brand = document.querySelector('.brand').getBoundingClientRect();
    if (brand.right > document.querySelector('.url').getBoundingClientRect().left - 24) return 'footer brand runs into the URL';
    return null;
  }, {hasShot});
}

// --- the frame -------------------------------------------------------------
//
// Some posters were taken while agnt's own badge sat over the middle of the
// demo (a dark rounded panel: "agnt", "chaos mode"). A card never shows that.
// The badge test reads pixels on a 960x540 copy: the band where the badge sits
// is mostly dark while the page just above it is light. For a badged poster
// the card uses a frame from the page's demo video instead: every half second
// is sampled, a frame counts as clean only when that band is light page
// content (strictly stricter than "no badge"), and of the clean frames the one
// closest to the poster outside the band wins. No clean frame: a typographic
// card. Runs in the page; needs --allow-file-access-from-files for canvas reads.
const BADGE = {x0: 288, x1: 672, band: [400, 464], above: [324, 378], dark: 45};

async function chooseShot(page, doc) {
  const posterUrl = fileUrl(path.join(imgDir, doc.poster));
  const videoUrl = doc.video ? fileUrl(path.join(site, 'static', doc.video)) : null;
  return page.evaluate(async ({posterUrl, videoUrl, B}) => {
    const W = 960, H = 540;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d', {willReadFrequently: true});
    const luma = (src) => {
      g.drawImage(src, 0, 0, W, H);
      const px = g.getImageData(0, 0, W, H).data, l = new Float32Array(W * H);
      for (let i = 0; i < l.length; i++) l[i] = 0.299 * px[4 * i] + 0.587 * px[4 * i + 1] + 0.114 * px[4 * i + 2];
      return l;
    };
    const darkShare = (l, [y0, y1]) => {
      let n = 0, k = 0;
      for (let y = y0; y < y1; y++) for (let x = B.x0; x < B.x1; x++, k++) if (l[y * W + x] < B.dark) n++;
      return n / k;
    };
    const badged = (l) => darkShare(l, B.band) > 0.5 && darkShare(l, B.above) < 0.3;
    const img = new Image(); img.src = posterUrl; await img.decode();
    const pl = luma(img);
    if (!badged(pl)) return {kind: 'poster'};
    if (!videoUrl) return {kind: 'none', why: 'badged poster, no demo video'};
    const v = document.createElement('video');
    v.muted = true; v.preload = 'auto'; v.src = videoUrl;
    await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(new Error('video failed to load: ' + videoUrl)); });
    const seek = (t) => new Promise((ok) => { v.onseeked = ok; v.currentTime = t; });
    // Distance to the poster over the area above the caption band, minus the badge band.
    const diff = (l) => {
      let s = 0, k = 0;
      for (let y = 0; y < 475; y += 2) for (let x = 0; x < W; x += 2) {
        if (y >= B.band[0] - 12 && y < B.band[1] + 12 && x >= B.x0 - 16 && x < B.x1 + 16) continue;
        s += Math.abs(l[y * W + x] - pl[y * W + x]); k++;
      }
      return s / k;
    };
    let best = null;
    for (let t = 0.25; t < v.duration - 0.1; t += 0.5) {
      await seek(t);
      const l = luma(v);
      if (darkShare(l, B.band) >= 0.2) continue;
      const d = diff(l);
      if (!best || d < best.d) best = {t, d};
    }
    if (!best) return {kind: 'none', why: 'no frame of the demo video is clear of the badge'};
    await seek(best.t);
    const out = document.createElement('canvas'); out.width = 1280; out.height = 720;
    out.getContext('2d').drawImage(v, 0, 0, 1280, 720);
    // Re-check the frame actually used.
    const l = luma(out);
    if (darkShare(l, B.band) >= 0.2) return {kind: 'none', why: 'chosen frame failed the re-check'};
    return {kind: 'frame', t: best.t, diff: +best.d.toFixed(1), url: out.toDataURL('image/png')};
  }, {posterUrl, videoUrl, B: BADGE});
}

// file:// pages may read file:// images and video into a canvas (badge test).
const LAUNCH_ARGS = ['--allow-file-access-from-files', '--autoplay-policy=no-user-gesture-required'];

async function launch() {
  const {chromium} = await import('playwright');
  try {
    return await chromium.launch({args: LAUNCH_ARGS});
  } catch (err) {
    for (const channel of ['chrome', 'chromium', 'msedge']) {
      try { return await chromium.launch({channel, args: LAUNCH_ARGS}); } catch {}
    }
    throw err;
  }
}

export const SITE_CARD = {
  id: 'site',
  section: 'Documentation',
  title: 'Your AI coding assistant sees the live browser',
  description: 'agnt shows Claude Code, Codex, Cursor and your other AI coding tools the live page, its errors and your build output.',
  poster: null,
  video: null,
};

async function render(docs, out) {
  const browser = await launch();
  const page = await browser.newPage({viewport: {width: 1200, height: 630}, deviceScaleFactor: 1});
  const problems = [];
  const shots = new Map(); // poster -> chooseShot result, shared by docs with one demo
  // A file:// page may load the file:// fonts and posters; about:blank may not.
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'agnt-cards-'));
  const htmlFile = path.join(tmp, 'card.html');
  writeFileSync(path.join(tmp, 'probe.html'), '<!doctype html><title>probe</title>');
  for (const doc of docs) {
    let shot = null;
    if (doc.poster) {
      if (!shots.has(doc.poster)) {
        await page.goto(fileUrl(path.join(tmp, 'probe.html')));
        const r = await chooseShot(page, doc);
        shots.set(doc.poster, r);
        if (r.kind === 'frame') console.log(`${doc.poster}: agnt badge over the poster; using ${doc.video} at ${r.t}s (diff ${r.diff})`);
        if (r.kind === 'none') console.log(`${doc.poster}: ${r.why}; typographic card`);
      }
      const r = shots.get(doc.poster);
      shot = r.kind === 'poster' ? fileUrl(path.join(imgDir, doc.poster)) : r.kind === 'frame' ? r.url : null;
    }
    writeFileSync(htmlFile, cardHTML({...doc, shot}));
    await page.goto(fileUrl(htmlFile), {waitUntil: 'load'});
    await page.evaluate(() => document.fonts.ready);
    const missing = await page.evaluate(() => ['Montserrat', 'Nunito'].filter((f) => !document.fonts.check(`16px "${f}"`)));
    if (missing.length) throw new Error(`fonts not loaded: ${missing.join(', ')}`);
    if (shot && !(await page.evaluate(() => document.querySelector('.shot img').naturalWidth > 0))) {
      problems.push(`${doc.id}: frame image failed to load`);
      continue;
    }
    let problem = await fit(page, {hasShot: !!shot});
    if (problem && shot) {
      // The words matter more than the picture: give a long title the full width.
      console.log(`${doc.id}: ${problem} beside the frame; typographic card`);
      writeFileSync(htmlFile, cardHTML({...doc, shot: null}));
      await page.goto(fileUrl(htmlFile), {waitUntil: 'load'});
      await page.evaluate(() => document.fonts.ready);
      problem = await fit(page, {hasShot: false});
    }
    if (problem) { problems.push(`${doc.id}: ${problem}`); continue; }
    const file = doc.id === 'site' ? fallbackCard : path.join(out, `${doc.id}.png`);
    mkdirSync(path.dirname(file), {recursive: true});
    await page.screenshot({path: file});
  }
  await browser.close();
  rmSync(tmp, {recursive: true, force: true});
  if (problems.length) throw new Error(`cards that do not fit:\n  ${problems.join('\n  ')}`);
}

// --- main ------------------------------------------------------------------

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const docs = collectDocs();
  if (args.includes('--check')) {
    const missing = docs.filter((d) => !d.image && !existsSync(cardPath(d.id))).map((d) => d.id);
    if (missing.length) {
      console.error(`social cards missing for ${missing.length} doc(s): ${missing.join(', ')}\nrun: node scripts/social-cards.mjs --only ${missing.join(',')}`);
      process.exit(1);
    }
    if (!existsSync(fallbackCard)) { console.error('site-wide social card missing'); process.exit(1); }
    console.log(`social cards: ${docs.length} docs, all present`);
  } else {
    const oi = args.indexOf('--only');
    const only = oi >= 0 ? new Set(args[oi + 1].split(',')) : null;
    const pick = [SITE_CARD, ...docs].filter((d) => !only || only.has(d.id));
    if (only && pick.length !== only.size) throw new Error(`unknown doc id in --only: ${[...only].filter((i) => !pick.some((d) => d.id === i)).join(', ')}`);
    await render(pick, cardDir);
    console.log(`wrote ${pick.length} card(s)`);
  }
}
