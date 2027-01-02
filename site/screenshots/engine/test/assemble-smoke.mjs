// Assembly smoke: stage the committed ci-fixture takes, run the REAL
// `demo.mjs ... --assemble-only` CLI, and assert it produced a playable video
// of the expected duration. This is the regression guard for the whole
// splice → normalize → concat → mux pipeline, and it runs with ffmpeg + node
// only — no Chrome, no VHS, no edge-tts, no daemon (the fixture is card-less
// and declares no narration or setup).
//
// The film is then checked as its users check it, with ffprobe and as the source
// of an MP4: which colours it says it has, its length and its frame rate. A
// reader of our own would agree with our own mistakes.
//
// Loud-skips (exit 0, prints SKIP) when ffmpeg/ffprobe are absent so it is safe
// to wire into a make target anywhere. Run via `make demo-filmcut-check` (the
// default renderer) and `make demo-assemble-check` (ffmpeg).
import {execFileSync, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const engineDir = path.dirname(here);
const screenshotsDir = path.dirname(engineDir);
const demoDir = path.join(screenshotsDir, 'demos', 'ci-fixture');

const have = (bin) => spawnSync(bin, ['-version'], {stdio: 'ignore'}).status === 0;
if (!have('ffmpeg') || !have('ffprobe')) {
  console.log('SKIP assemble-smoke: ffmpeg/ffprobe not on PATH (make demo-assemble-check needs them)');
  process.exit(0);
}

// Expected total: clip-a (3.0s straight) + clip-b (keep-spliced 1.5s + 1.0s =
// 2.5s) ≈ 5.5s. Tolerance absorbs vp9 keyframe/duration rounding across the
// splice + concat, but is tight enough that a broken pipeline (empty output,
// dropped segment, un-spliced take) falls outside it.
const EXPECTED = 5.5;
const TOLERANCE = 0.75;

let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures++; };

// --- stage committed takes into the (gitignored) work dir --------------------
// out/ is gitignored, so the takes live tracked under takes/ and are copied to
// the names assembly reads (out/.work/<seg-id>.{webm,json}).
const workDir = path.join(demoDir, 'out', '.work');
fs.rmSync(path.join(demoDir, 'out'), {recursive: true, force: true});
fs.mkdirSync(workDir, {recursive: true});
for (const f of fs.readdirSync(path.join(demoDir, 'takes'))) {
  fs.copyFileSync(path.join(demoDir, 'takes', f), path.join(workDir, f));
}

// --- run the real CLI --------------------------------------------------------
const run = spawnSync('node',
  [path.join(engineDir, 'demo.mjs'), 'demos/ci-fixture', '--assemble-only'],
  {cwd: screenshotsDir, encoding: 'utf8'});
if (run.stdout) process.stdout.write(run.stdout);
if (run.stderr) process.stderr.write(run.stderr);
check(run.status === 0, `--assemble-only exits 0 (got ${run.status})`);

// --- assert a playable output of the expected length -------------------------
const out = path.join(demoDir, 'out', 'ci-fixture.webm');
const exists = fs.existsSync(out) && fs.statSync(out).size > 0;
check(exists, `output exists and is non-empty: ${path.relative(screenshotsDir, out)}`);

if (exists) {
  const FPS = JSON.parse(fs.readFileSync(path.join(demoDir, 'demo.json'), 'utf8')).fps;
  const probe = (file) => {
    const r = JSON.parse(execFileSync('ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
        'stream=codec_name,color_range,color_space,color_primaries,color_transfer,r_frame_rate,avg_frame_rate,nb_frames:format=duration', '-of', 'json', file], {encoding: 'utf8'}));
    return {...r.streams[0], seconds: parseFloat(r.format.duration)};
  };
  const ffmpeg = (...args) => execFileSync('ffmpeg', ['-nostdin', '-y', '-v', 'error', ...args], {stdio: 'inherit'});
  // What the pixels are: sRGB as BT.601 (ffprobe calls it bt470bg) in limited range. Chromium ignores the
  // matrix of an HD MP4 that names no primaries and transfer. Only filmcut promises these labels.
  const LABELS = {color_range: 'tv', color_space: 'bt470bg', color_primaries: 'bt709', color_transfer: 'iec61966-2-1'};
  const labelled = (name, v, keys = Object.keys(LABELS)) => process.env.AGNT_DEMO_RENDERER === 'ffmpeg' ||
    check(keys.every((k) => v[k] === LABELS[k]), `${name} says which colours it has (${keys.map((k) => v[k]).join(', ')})`);

  const film = probe(out);
  check(film.codec_name === 'vp9', `output carries a VP9 video stream (codec=${film.codec_name || 'none'})`);
  check(Math.abs(film.seconds - EXPECTED) <= TOLERANCE,
    `duration ${film.seconds.toFixed(2)}s within ${EXPECTED}±${TOLERANCE}s`);
  check(film.r_frame_rate === `${FPS}/1`, `frame rate is ${FPS} (got ${film.r_frame_rate})`);
  labelled('the film', film);

  // The VP9 packets without their container: the container must not be the only one to say it.
  const bare = path.join(workDir, 'bare.ivf');
  ffmpeg('-i', out, '-map', '0:v', '-c', 'copy', bare);
  labelled('its VP9 stream alone', probe(bare), ['color_range', 'color_space']);   // all that VP9 can say

  // What filmcut makes in the same run: the film's MP4 ("mp4" in demo.json), with a picture per tick, and its poster.
  const ticks = Math.round(film.seconds * FPS), own = path.join(demoDir, 'out', 'ci-fixture.mp4'), poster = path.join(demoDir, 'out', 'ci-fixture-poster.jpg');
  if (process.env.AGNT_DEMO_RENDERER === 'ffmpeg') check(!fs.existsSync(own) && !fs.existsSync(poster), 'ffmpeg makes no MP4 and no poster');
  else {
    check(fs.existsSync(own) && fs.existsSync(poster), 'filmcut leaves an MP4 and a poster beside the film');
    const mp4 = probe(own);
    labelled('the MP4', mp4);
    check(mp4.codec_name === 'h264' && Math.abs(mp4.seconds - film.seconds) <= 1.5 / FPS, `the MP4 is H.264 and as long as the film (${mp4.codec_name}, ${mp4.seconds.toFixed(3)}s, ${film.seconds.toFixed(3)}s)`);
    check(mp4.avg_frame_rate === `${FPS}/1` && +mp4.nb_frames === ticks, `the MP4 has a picture per tick (${mp4.nb_frames} of ${ticks}, rate ${mp4.avg_frame_rate})`);
  }

  // An MP4 made from the film, as others make one; one without a range is refused by BeagleTerm.
  const toMP4 = (name, ...more) => {
    const mp4 = path.join(workDir, name);
    ffmpeg('-i', out, ...more, '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-c:v', 'libx264', '-preset', 'slow', '-crf', '20',
      '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', mp4);
    return probe(mp4);
  };
  const delivered = toMP4('delivered.mp4');
  labelled('an MP4 made from it', delivered);
  check(Math.abs(delivered.seconds - film.seconds) <= 1.5 / FPS,
    `the MP4 is as long as the film (${delivered.seconds.toFixed(3)}s, ${film.seconds.toFixed(3)}s)`);

  // A held picture is one long frame. What filmcut's README tells users to pass writes it once per tick instead.
  const even = toMP4('even.mp4', '-vf', `fps=${FPS}`);
  check(even.avg_frame_rate === `${FPS}/1` && Math.abs(even.nb_frames - ticks) <= 1,
    `an MP4 made with -vf fps=${FPS} has a picture per tick (${even.nb_frames} of ${ticks}, rate ${even.avg_frame_rate})`);
}

if (failures > 0) {
  console.error(`\nassemble-smoke: ${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nassemble-smoke: ok');
