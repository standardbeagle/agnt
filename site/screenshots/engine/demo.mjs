// Demo engine entry point.
//
//   node site/screenshots/engine/demo.mjs demos/<name> [--assemble-only]
//   node site/screenshots/engine/demo.mjs demos/<name> --inspect[=<seg-id>]
//   node site/screenshots/engine/demo.mjs demos/<name> --publish
//
// --publish promotes an already-rendered demo (out/<name>.webm) into the
// site's committed assets: the clip, its captions when present, a poster,
// and an animated webp when "animation" is true. It records and assembles nothing, needs only ffmpeg,
// and writes nothing when the source is missing. See lib/publish.mjs.
//
// --inspect is a read-only cut-point authoring aid: for each recorded take in
// out/.work it emits a contact sheet (one thumbnail/second) with a timeline
// strip beneath, overlaying every mark from <seg>.json at its timestamp so the
// `mark:<name>±<s>` keep-range endpoints can be picked in one look. It writes
// only out/inspect/<seg>.png, touches no mezzanine/output, needs neither the
// daemon nor edge-tts, and is a fully independent path from assembly (the
// content-keyed assembly cache is untouched). A missing take is a loud
// per-segment message, not a crash. See lib/inspect.mjs.
//
// A demo is a directory with a demo.json:
//   {
//     "name": "vhs-spiral",
//     "viewport": {"width": 1440, "height": 900},
//     "fps": 25,
//     "env": {"PROXY_ID": "demo", "PROXY_PORT": 18191, "UPSTREAM_PORT": 8021},
//     "setup": {
//       "upstream": "../serve-live.mjs",        // spawned, waited on waitFor
//       "waitFor": "http://127.0.0.1:8021/",
//       "proxy": {"id": "demo", "target": "http://127.0.0.1:8021", "port": 18191}
//                                              // + "path": the proxy's project, from the demo's folder
//                                              //   (for what agnt keeps per project, as the design library)
//     },
//     "segments": [
//       {"id": "card-intro", "type": "card", "dur": 4.5, "kicker": "...", "title": "...", "sub": "..."},
//       {"id": "attempt-1", "type": "cli", "settings": {...}, "tape": ["Type ...", ...]},
//       {"id": "fix", "type": "browser", "script": "./segments/fix.mjs",
//        "keep": [["start", "mark:bug-shown+2"], ["mark:fix-applied-0.5", "end"]]},
//       ...
//     ],
//     "narration": {"voice": "en-US-...", "rate": "+0%",
//                   "segments": [{"id": "n1", "at": "fix+0.5", "text": "..."}]}
//   }
//
// Recording order follows the segments array (cli and browser are recorded;
// cards are rendered at assembly). Output: demos/<name>/out/<name>.webm (+vtt),
// and from filmcut <name>-poster.jpg, and <name>.mp4 when "mp4" is true.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {recordCLI} from './lib/vhs.mjs';
import {recordBrowser, setupLiveStack} from './lib/browser.mjs';
import {assemble} from './lib/assemble.mjs';
import {chooseRenderer, filmcutRenderer, voiceLengths} from './lib/filmcut.mjs';
import {inspectDemo} from './lib/inspect.mjs';
import {publishDemo} from './lib/publish.mjs';
import {readJSON, readyWaits} from './lib/util.mjs';
import {synthNarration} from './lib/narration.mjs';
import {installTeardown} from './lib/procs.mjs';
import {validateDemoSpec} from './lib/schema.mjs';
import {captureSettings} from './lib/screencast.mjs';
import {useEngineFonts} from './lib/look.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const screenshotsDir = path.dirname(here);

// Decide what to do with a spec's narration given whether its voice is
// available (edge-tts on PATH, or MINIMAX_API_KEY for provider "minimax").
// Pure and side-effect-free so tests can inject the availability boolean instead
// of depending on the real PATH or environment.
//   assemble   → keep narration (or there is none); proceed normally.
//   warn-drop  → narration.optional:true but the voice is unavailable; go silent.
//   abort      → narration required but the voice is unavailable; fail loud.
export function resolveNarrationMode(spec, voiceAvailable) {
  if (!spec.narration || voiceAvailable) return {mode: 'assemble'};
  if (spec.narration.optional === true) return {mode: 'warn-drop'};
  const why = spec.narration.provider === 'minimax'
    ? 'narration.provider is "minimax" but MINIMAX_API_KEY is not set. Export it for this run'
    : 'edge-tts is not on PATH, but this demo declares narration. Install it with: pip install edge-tts';
  return {mode: 'abort', error: why + ' (or set narration.optional:true in demo.json to assemble silent).'};
}

// Whether the spec's narration voice can run here.
export const narrationVoiceAvailable = (spec, {env = process.env, hasEdge = () => spawnSync('which', ['edge-tts']).status === 0} = {}) =>
  spec.narration?.provider === 'minimax' ? Boolean(env.MINIMAX_API_KEY) : hasEdge();

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (!isMain) {
  // Imported (e.g. by the test harness): expose the pure helpers only, run nothing.
} else {

const demoArg = process.argv[2];
const assembleOnly = process.argv.includes('--assemble-only');
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const only = onlyArg ? new Set(onlyArg.slice(7).split(',')) : null;
if (!demoArg) {
  console.error('usage: node engine/demo.mjs <demo-dir> [--assemble-only] [--only=id1,id2] [--inspect[=id]] [--publish]');
  process.exit(2);
}
useEngineFonts();   // before any browser or ffmpeg starts: both read the bundled faces
const demoDir = path.resolve(screenshotsDir, demoArg);
const spec = readJSON(path.join(demoDir, 'demo.json'));
spec.viewport = spec.viewport || {width: 1440, height: 900};
// These change how every take is recorded, how the film is built and what comes with it:
// a malformed block stops here with the schema's message, not mid-render.
{
  const bad = validateDemoSpec(spec).errors.filter((e) => /^(capture|output|poster|mp4|animation)\b/.test(e));
  if (bad.length) { console.error(bad.join('\n')); process.exit(2); }
}

// --inspect: read-only cut-point authoring aid over existing takes. Runs before
// the narration gate and any live-stack setup — it needs neither edge-tts nor
// the daemon — and exits without recording or assembling.
const inspectArg = process.argv.find((a) => a === '--inspect' || a.startsWith('--inspect='));
if (inspectArg) {
  const only = inspectArg.startsWith('--inspect=') ? inspectArg.slice('--inspect='.length) : null;
  const {results, missing} = inspectDemo(spec, {
    demoDir,
    workDir: path.join(demoDir, 'out', '.work'),
    outDir: path.join(demoDir, 'out'),
  }, {only});
  if (!results.length) {
    console.error('inspect: nothing rendered' + (missing ? ` (${missing} take(s) missing — record them first)` : ''));
    process.exit(1);
  }
  process.exit(0);
}

// --publish: promote the rendered output into site/static. Like --inspect
// it runs before the narration gate and the live stack — it only reads the
// assembled output — and exits without recording or assembling.
if (process.argv.includes('--publish')) {
  try {
    publishDemo({
      demoDir,
      docsSiteDir: path.dirname(screenshotsDir),
      dirName: path.basename(demoDir),
      specName: spec.name,
      animation: spec.animation === true,
    });
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  process.exit(0);
}

// Narration needs edge-tts. A demo written WITH narration must fail loud rather
// than silently assemble silent — unless it explicitly opted into that fallback.
const narration = resolveNarrationMode(spec, narrationVoiceAvailable(spec));
if (narration.mode === 'abort') {
  console.error(narration.error);
  process.exit(1);
} else if (narration.mode === 'warn-drop') {
  console.warn(`narration voice unavailable (${spec.narration.provider === 'minimax' ? 'MINIMAX_API_KEY not set' : 'edge-tts not on PATH'}) — dropping optional narration, assembling silent`);
  delete spec.narration;
}

// The renderer of this run (AGNT_DEMO_RENDERER). A missing program stops here,
// before anything is recorded.
let keepFrames;
try { keepFrames = chooseRenderer() === filmcutRenderer; } catch (e) { console.error(e.message); process.exit(2); }

const workDir = path.join(demoDir, 'out', '.work');
const outDir = path.join(demoDir, 'out');
fs.mkdirSync(workDir, {recursive: true});

const env = {
  AGNT_SOCKET: process.env.AGNT_SOCKET,
  ...(spec.env || {}),
};
if (spec.setup?.proxy) {
  env.PROXY_ID = spec.setup.proxy.id;
  env.PROXY_URL = env.PROXY_URL || `http://127.0.0.1:${spec.setup.proxy.port}/`;
}
if (spec.setup?.waitFor) env.UPSTREAM_URL = spec.setup.waitFor;

// Every child from here on (upstream, browsers, vhs) runs in its own process
// group and is stopped as a group on any exit: normal, a thrown take, SIGINT,
// SIGTERM, SIGHUP, or the engine killed outright (lib/procs.mjs).
installTeardown();

// Narration first: takes pace themselves to each line's spoken length
// (d.say / tape `Say`), so the durations must exist before anything records.
const sayDurs = spec.narration ? synthNarration(spec, workDir, {lengths: voiceLengths}) : {};
if (assembleOnly) {
  await assemble(spec, {demoDir, workDir, outDir, sayDurs});
  process.exit(0);
}

// A caption band records every take `captionBand` px short (see normalize).
const band = spec.captionBand || 0;
const recordView = {width: spec.viewport.width, height: spec.viewport.height - band};
const terminal = {Width: recordView.width, Height: recordView.height, ...(spec.terminal || {})};
if (spec.narration) {
  const total = Object.values(sayDurs).reduce((a, b) => a + b, 0);
  console.log(`narration: ${Object.keys(sayDurs).length} lines, ${total.toFixed(1)}s spoken`);
}

let stack = {stop: async () => {}};
try {
  const waits = readyWaits(spec.setup);   // setup.*Ms readiness waits, defaults otherwise
  if (spec.setup) stack = await setupLiveStack(demoDir, spec.setup, env);

  for (const seg of spec.segments) {
    if (only && !only.has(seg.id)) continue;
    if (seg.type === 'cli') {
      console.log('segment', seg.id, '(cli/vhs)');
      await recordCLI(seg, {demoDir, workDir, terminal, sayDurs, waits});
    } else if (seg.type === 'browser') {
      console.log('segment', seg.id, '(browser)');
      await recordBrowser(seg, {demoDir, workDir, viewport: recordView, env, sayDurs, uiZoom: spec.uiZoom || 1, quiet: spec.quietIndicator === true, waits,
        capture: captureSettings(spec), keepFrames});
    }
  }
} finally {
  await stack.stop();
}

await assemble(spec, {demoDir, workDir, outDir, sayDurs});

// The video is written. Exit instead of waiting for the event loop to drain: a
// socket or pipe some dependency left open kept a finished take alive for half
// an hour, holding the render lock and the runner's booking. The 'exit' hook in
// lib/procs.mjs still stops anything this run started.
process.exit(0);

}
