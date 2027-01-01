// CLI segment: render a VHS tape from the demo spec and record it.
//
// Segment shape (in demo.json):
//   {
//     "id": "attempt-1",
//     "type": "cli",
//     "cwd": "./scratch",              // relative to the demo dir
//     "settings": {"FontSize": 22, "Theme": "Catppuccin Mocha", ...},
//     "tape": [ "Type \"claude\"", "Enter", "Sleep 1s", ... ],
//     "loop": 0                         // optional, VHS Set LoopOffset passthroughs live in settings
//   }
// `tape` lines are raw VHS commands — the engine adds Output + Set lines and
// runs `vhs`. Output is normalized to the demo mezzanine by the caller.
import {runGroup} from './procs.mjs';
import {dropOtherForm} from './screencast.mjs';
import {raiseHint, readyWaits} from './util.mjs';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_SETTINGS = {
  Shell: 'bash',
  FontSize: 22,
  Width: 1440,
  Height: 900,
  Theme: 'Catppuccin Mocha',
  Padding: 24,
  TypingSpeed: '60ms',
  // VHS synthesizes frame timestamps at the nominal framerate; under load the
  // capture loop drops frames and wall-clock time compresses (observed 3.5x
  // speedup at 25fps on a loaded 6-core box). Framerate 10 keeps tape time
  // honest; terminal content stays legible at 10fps.
  Framerate: 10,
  PlaybackSpeed: 1.0,
};

// Parse a VHS duration token ("500ms", "2.5s", "3") → seconds.
export const vhsSeconds = (tok) => {
  const m = String(tok).trim().match(/^([\d.]+)(ms|s|m)?$/);
  if (!m) return 0;
  const v = parseFloat(m[1]);
  return m[2] === 'ms' ? v / 1000 : m[2] === 'm' ? v * 60 : v;
};

// Rewrite `Say <id>` lines into `Sleep <dur>` and estimate where on the tape's
// recorded timeline each one falls. VHS does not record between Hide and Show,
// so hidden time is not counted. The estimate covers typing (chars x typing
// speed, honouring `Type@<speed>`), key presses (one typing interval each, with
// a `@<speed>` / count suffix) and Sleeps — good to a few hundred ms at
// Framerate 10, which is what keeps tape time honest in the first place.
// Returns {tape, marks:[{name:'say:<id>', tMs}]}.
export const expandSays = (tape, typingSpeed, sayDurs, breathMs = 350) => {
  const base = vhsSeconds(typingSpeed);
  let t = 0, hidden = false;
  const out = [], marks = [];
  for (const line of tape) {
    const say = line.match(/^Say\s+([A-Za-z0-9_-]+)\s*$/);
    if (say) {
      const id = say[1];
      if (!(id in sayDurs)) throw new Error(`tape line "${line}": no narration line ${id}`);
      const sec = sayDurs[id] + breathMs / 1000;
      if (!hidden) marks.push({name: 'say:' + id, tMs: Math.round(t * 1000)});
      if (!hidden) t += sec;
      out.push(`Sleep ${sec.toFixed(2)}s`);
      continue;
    }
    out.push(line);
    if (/^Hide\b/.test(line)) { hidden = true; continue; }
    if (/^Show\b/.test(line)) { hidden = false; continue; }
    if (hidden) continue;
    let m;
    if ((m = line.match(/^Sleep\s+(\S+)/))) { t += vhsSeconds(m[1]); continue; }
    if ((m = line.match(/^Type(?:@(\S+))?\s+(["'`])([\s\S]*)\2\s*$/))) {
      const speed = m[1] ? vhsSeconds(m[1]) : base;
      t += m[3].length * speed;
      continue;
    }
    if ((m = line.match(/^(Enter|Backspace|Tab|Space|Up|Down|Left|Right|Escape|Ctrl\+\S+)(?:@(\S+))?(?:\s+(\d+))?/))) {
      const speed = m[2] ? vhsSeconds(m[2]) : base;
      t += speed * (m[3] ? parseInt(m[3], 10) : 1);
    }
  }
  return {tape: out, marks};
};

export const recordCLI = async (seg, {demoDir, workDir, terminal = {}, sayDurs = {}, waits = readyWaits()}) => {
  const out = path.join(workDir, seg.id + '.webm');
  // Precedence: engine defaults < demo-level `terminal` < segment `settings`.
  const settings = {...DEFAULT_SETTINGS, ...terminal, ...(seg.settings || {})};
  const lines = [`Output "${out}"`];
  for (const [k, v] of Object.entries(settings)) {
    const val = typeof v === 'string' && /\s/.test(v) ? `"${v}"` : String(v);
    lines.push(`Set ${k} ${val}`);
  }
  if (!seg.tape?.length) throw new Error(`cli segment ${seg.id}: empty tape`);
  const {tape, marks} = expandSays(seg.tape, settings.TypingSpeed, sayDurs);
  lines.push(...tape);
  fs.writeFileSync(path.join(workDir, seg.id + '.json'), JSON.stringify({events: marks}, null, 2));

  const tapePath = path.join(workDir, seg.id + '.tape');
  fs.writeFileSync(tapePath, lines.join('\n') + '\n');

  const cwd = seg.cwd ? path.resolve(demoDir, seg.cwd) : demoDir;
  fs.mkdirSync(cwd, {recursive: true});
  // Its own process group (vhs runs ttyd and a browser), stopped as one on a
  // signal or a timeout.
  await runGroup('vhs', [tapePath], {cwd, timeoutMs: waits.vhsTimeoutMs}).catch((e) => {
    throw new Error(/timed out/.test(e.message) ? `cli segment ${seg.id}: vhs did not finish ${raiseHint('vhsTimeoutMs', waits.vhsTimeoutMs)}` : e.message);
  });
  if (!fs.existsSync(out)) throw new Error(`cli segment ${seg.id}: vhs produced no output at ${out}`);
  dropOtherForm(workDir, seg.id, out);
  return out;
};
