// The site's videos (static/**/*.webm) are not on main. `go install` downloads
// the whole repository and refuses more than 500 MB, so they live on the
// `site-media` branch, at the same paths they have under static/, and
// media.commit names the commit of that branch this checkout uses.
//
//   node scripts/media.mjs                  put the pinned videos into static/
//                                           (npm run build and npm start; not a
//                                           prebuild hook, which npm skips
//                                           under ignore-scripts)
//   node scripts/media.mjs --force          the same, replacing local videos
//                                           that differ from the pinned ones
//   node scripts/media.mjs publish <file>…  add videos from static/ to the
//                                           branch, push it, and pin the result
//   node --test scripts/media.test.mjs
//
// Commits on the branch are never rewritten: a release's docs are built from
// the commit that release pinned.
import {execFileSync, spawn} from 'node:child_process';
import {createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';

export const BRANCH = 'site-media';
const UPSTREAM = 'https://github.com/standardbeagle/agnt.git';
const VIDEO_RE = /^(?:video|img)\/[A-Za-z0-9][A-Za-z0-9._-]*\.webm$/;

const git = (site, args, opts = {}) =>
  execFileSync('git', args, {cwd: site, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts}).trim();

const succeeds = (fn) => { try { fn(); return true; } catch { return false; } };

const pinFile = (site) => path.join(site, 'media.commit');

export function pinnedCommit(site) {
  const commit = readFileSync(pinFile(site), 'utf8').trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`media: ${pinFile(site)} does not hold a commit id`);
  return commit;
}

// The commit's videos as Map(path under static/ -> blob id).
function videosOf(site, commit) {
  const out = git(site, ['ls-tree', '-r', '-z', '--full-tree', commit]);
  const videos = new Map();
  for (const entry of out.split('\0').filter(Boolean)) {
    const [meta, file] = entry.split('\t');
    if (VIDEO_RE.test(file)) videos.set(file, meta.split(' ')[2]);
  }
  return videos;
}

const blobOf = (site, file) => git(site, ['hash-object', '--no-filters', '--', file]);

// From origin, else from agnt's public repository: a fork's origin may lack the
// branch, and a copied checkout may have no origin. The commit id is the content,
// so it does not matter which one answers.
function ensureCommit(site, commit, upstream) {
  if (succeeds(() => git(site, ['cat-file', '-e', `${commit}^{commit}`]))) return;
  // Only a shallow clone (CI) gets a shallow fetch: --depth in a full clone
  // would turn that clone into a shallow one.
  const shallow = git(site, ['rev-parse', '--is-shallow-repository']) === 'true';
  const errors = [];
  for (const source of ['origin', upstream]) {
    try {
      git(site, ['fetch', '--no-tags', ...(shallow ? ['--depth=1'] : []), source, commit]);
      return;
    } catch (e) {
      errors.push(`${source}: ${String(e.stderr || e.message).trim()}`);
    }
  }
  throw new Error(`media: cannot fetch ${commit} (branch ${BRANCH}):\n${errors.join('\n')}`);
}

// Written beside its destination and renamed, so a stopped run leaves no half video.
async function writeBlob(site, blob, dest) {
  mkdirSync(path.dirname(dest), {recursive: true});
  const part = `${dest}.part`;
  try {
    const cat = spawn('git', ['cat-file', 'blob', blob], {cwd: site, stdio: ['ignore', 'pipe', 'inherit']});
    const exited = new Promise((ok, no) => {
      cat.once('error', no);
      cat.once('close', (code) => (code === 0 ? ok() : no(new Error(`media: git cat-file ${blob} exited ${code}`))));
    });
    await Promise.all([pipeline(cat.stdout, createWriteStream(part)), exited]);
    renameSync(part, dest);
  } finally {
    rmSync(part, {force: true});
  }
}

// Pages whose film is not rendered yet. Remove an entry when its film is
// published; do not add one to get past the check.
const NOT_RENDERED = new Set(['video/outbox-email.webm', 'video/design-library.webm']);

// Videos the docs and components show that are not in static/. The site builds
// without them and shows a dead player.
export function missingVideos(site) {
  const missing = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, {withFileTypes: true})) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(mdx?|[jt]sx?)$/.test(e.name)) continue;
      for (const [, video] of readFileSync(p, 'utf8').matchAll(/["'`(]\/((?:video|img)\/[\w.-]+\.webm)\b/g)) {
        if (!NOT_RENDERED.has(video) && !existsSync(path.join(site, 'static', video))) missing.push(`${path.relative(site, p)}: /${video}`);
      }
    }
  };
  for (const dir of ['docs', 'src']) if (existsSync(path.join(site, dir))) walk(path.join(site, dir));
  return missing;
}

export async function fetchVideos(site, {force = false, upstream = UPSTREAM} = {}) {
  const commit = pinnedCommit(site);
  ensureCommit(site, commit, upstream);
  const todo = [];
  const differ = [];
  for (const [file, blob] of videosOf(site, commit)) {
    const dest = path.join(site, 'static', file);
    if (existsSync(dest)) {
      if (blobOf(site, dest) === blob) continue;
      if (!force) { differ.push(file); continue; }
    }
    todo.push([blob, dest]);
  }
  // A differing file may be a new take that is published nowhere yet.
  if (differ.length) {
    throw new Error(`media: these videos in static/ differ from the pinned ones:\n  ${differ.join('\n  ')}\n` +
      'Publish yours with `npm run media -- publish <file>`, or replace them with `npm run media -- --force`.');
  }
  for (const [blob, dest] of todo) await writeBlob(site, blob, dest);
  const missing = missingVideos(site);
  if (missing.length) {
    throw new Error(`media: the site shows videos that are not on the ${BRANCH} branch at the pinned commit:\n  ${missing.join('\n  ')}\n` +
      'Add them with `npm run media -- publish <file>`.');
  }
  return todo.length;
}

export function publishVideos(site, files) {
  if (!files.length) throw new Error('media: name the videos to publish, e.g. `npm run media -- publish video/intro.webm`');
  const videos = files.map((f) => f.replace(/\\/g, '/').replace(/^(?:\.\/)?(?:site\/)?static\//, ''));
  for (const v of videos) {
    if (!VIDEO_RE.test(v)) throw new Error(`media: ${v} is not video/<name>.webm or img/<name>.webm`);
    if (!statSync(path.join(site, 'static', v), {throwIfNoEntry: false})?.isFile()) throw new Error(`media: static/${v} does not exist`);
  }
  // On top of the branch's tip, not the pin: another pull request may have
  // published in the meantime.
  const ref = `refs/remotes/origin/${BRANCH}`;
  git(site, ['fetch', '--no-tags', 'origin', `+refs/heads/${BRANCH}:${ref}`]);
  const tip = git(site, ['rev-parse', ref]);
  const tmp = mkdtempSync(path.join(path.resolve(site, git(site, ['rev-parse', '--git-dir'])), 'site-media-'));
  try {
    const env = {...process.env, GIT_INDEX_FILE: path.join(tmp, 'index')};
    git(site, ['read-tree', tip], {env});
    for (const v of videos) {
      const blob = git(site, ['hash-object', '-w', '--no-filters', '--', path.join(site, 'static', v)]);
      git(site, ['update-index', '--add', '--cacheinfo', `100644,${blob},${v}`], {env});
    }
    const tree = git(site, ['write-tree'], {env});
    let commit = tip;
    if (tree !== git(site, ['rev-parse', `${tip}^{tree}`])) {
      commit = git(site, ['commit-tree', tree, '-p', tip, '-m', `docs(site): publish ${videos.join(', ')}`]);
      git(site, ['push', 'origin', `${commit}:refs/heads/${BRANCH}`]); // never forced
    }
    writeFileSync(pinFile(site), commit + '\n');
    return commit;
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const site = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const args = process.argv.slice(2);
  try {
    if (args[0] === 'publish') {
      const commit = publishVideos(site, args.slice(1));
      console.log(`media: ${BRANCH} is at ${commit}; commit site/media.commit with your change`);
    } else if (args.length === 0 || (args.length === 1 && args[0] === '--force')) {
      const n = await fetchVideos(site, {force: args[0] === '--force'});
      console.log(n ? `media: wrote ${n} videos` : 'media: videos are up to date');
    } else {
      throw new Error('usage: media.mjs [--force] | media.mjs publish <file>…');
    }
  } catch (e) {
    console.error(e.stderr ? `${e.message}\n${e.stderr}` : e.message);
    process.exit(1);
  }
}
