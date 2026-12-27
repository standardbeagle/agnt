// media.mjs against real git repositories in a temp dir: a bare origin with a
// site-media branch, and clones of it.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, beforeEach, test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {BRANCH, fetchVideos, missingVideos, pinnedCommit, publishVideos} from './media.mjs';

for (const who of ['AUTHOR', 'COMMITTER']) {
  process.env[`GIT_${who}_NAME`] = 'Test';
  process.env[`GIT_${who}_EMAIL`] = 'test@example.com';
}

const git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
const roots = [];
let root, origin;

const write = (dir, file, text) => {
  mkdirSync(path.dirname(path.join(dir, file)), {recursive: true});
  writeFileSync(path.join(dir, file), text);
};
const clone = (name, ...args) => {
  git(root, 'clone', '-q', ...args, pathToFileURL(origin).href, name);
  return path.join(root, name, 'site');
};
const read = (site, video) => readFileSync(path.join(site, 'static', video), 'utf8');
const tip = () => git(origin, 'rev-parse', BRANCH);

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'media-test-'));
  roots.push(root);
  origin = path.join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true'); // as GitHub does
  const seed = path.join(root, 'seed');
  git(root, 'init', '-q', '-b', BRANCH, seed);
  git(seed, 'remote', 'add', 'origin', origin);
  write(seed, 'video/a.webm', 'a1');
  write(seed, 'img/b.webm', 'b1');
  write(seed, 'README.md', 'not a video');
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'media');
  const pin = git(seed, 'rev-parse', 'HEAD');
  git(seed, 'checkout', '-q', '--orphan', 'main');
  git(seed, 'rm', '-rqf', '.');
  write(seed, 'site/media.commit', pin + '\n');
  write(seed, 'site/docs/page.md', '<ModeVideo src="/video/a.webm" />\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'main');
  git(seed, 'push', '-q', 'origin', 'main', BRANCH);
});
after(() => roots.forEach((r) => rmSync(r, {recursive: true, force: true})));

test('a shallow single-branch clone, as CI makes it, gets the pinned videos', async () => {
  const site = clone('ci', '--depth=1');
  assert.equal(await fetchVideos(site), 2);
  assert.equal(read(site, 'video/a.webm'), 'a1');
  assert.equal(read(site, 'img/b.webm'), 'b1');
  assert.deepEqual(readdirSync(path.join(site, 'static')).sort(), ['img', 'video'], 'only videos are written');
  assert.equal(await fetchVideos(site), 0, 'a second run has nothing to do');
});

test('a full clone stays a full clone', async () => {
  const site = clone('full', '--single-branch');
  await fetchVideos(site);
  assert.equal(git(site, 'rev-parse', '--is-shallow-repository'), 'false');
});

test('a local video that differs is kept, and replaced only with force', async () => {
  const site = clone('dev');
  write(site, 'static/video/a.webm', 'a new take');
  await assert.rejects(fetchVideos(site), /differ from the pinned ones:\s+video\/a\.webm/);
  assert.equal(read(site, 'video/a.webm'), 'a new take');
  await fetchVideos(site, {force: true});
  assert.equal(read(site, 'video/a.webm'), 'a1');
});

test('a page that shows a video the branch lacks fails the fetch', async () => {
  const site = clone('dev');
  write(site, 'src/pages/index.jsx', "useBaseUrl('/video/nowhere.webm')");
  await assert.rejects(fetchVideos(site), /nowhere\.webm/);
  assert.deepEqual(missingVideos(site), [`${path.join('src', 'pages', 'index.jsx')}: /video/nowhere.webm`]);
});

test('a pinned commit that origin does not have fails with its id', async () => {
  const site = clone('dev');
  writeFileSync(path.join(site, 'media.commit'), 'f'.repeat(40));
  await assert.rejects(fetchVideos(site, {upstream: origin}), /cannot fetch f{40}/);
});

test('a checkout without an origin gets the videos from the public repository', async () => {
  const site = clone('copy', '--single-branch');
  git(site, 'remote', 'remove', 'origin');
  assert.equal(await fetchVideos(site, {upstream: pathToFileURL(origin).href}), 2);
  assert.equal(read(site, 'video/a.webm'), 'a1');
});

test('publish adds the named video, keeps the others and pins the new commit', async () => {
  const site = clone('dev');
  await fetchVideos(site);
  write(site, 'static/video/new.webm', 'n1');
  write(site, 'static/video/a.webm', 'local, not named');
  const commit = publishVideos(site, ['site/static/video/new.webm']);
  assert.equal(commit, tip());
  assert.equal(pinnedCommit(site), commit);
  assert.equal(git(origin, 'show', `${BRANCH}:video/new.webm`), 'n1');
  assert.equal(git(origin, 'show', `${BRANCH}:video/a.webm`), 'a1');
  assert.equal(git(site, 'status', '--porcelain', '--', 'media.commit'), 'M site/media.commit', 'the checkout has only the new pin');
  assert.equal(publishVideos(site, ['video/new.webm']), commit, 'publishing the same bytes again adds no commit');
});

test('publish builds on what somebody else published since the pin', () => {
  const one = clone('one');
  const two = clone('two');
  write(one, 'static/video/one.webm', '1');
  write(two, 'static/video/two.webm', '2');
  const first = publishVideos(one, ['video/one.webm']);
  publishVideos(two, ['video/two.webm']);
  assert.equal(git(origin, 'show', `${BRANCH}:video/one.webm`), '1');
  assert.equal(git(origin, 'rev-parse', `${BRANCH}^`), first);
});

test('publish refuses what is not a video of the site', () => {
  const site = clone('dev');
  const before = tip();
  for (const bad of ['../x.webm', 'video/../../x.webm', 'video/a.vtt', 'video/absent.webm']) {
    assert.throws(() => publishVideos(site, [bad]), /media:/, bad);
  }
  assert.throws(() => publishVideos(site, []), /name the videos/);
  assert.equal(tip(), before);
  assert.ok(!existsSync(path.join(root, 'x.webm')));
});
