// endAt on a spliced take. endAt names a take mark, so it is take time; the
// trim it becomes is applied to the spliced footage. Before the fix the take
// time was used as the trim unchanged, so the cut landed late by everything
// the keep ranges spliced out (or not at all). Real ffmpeg, a synthetic take.
// First: every temp file this file makes goes in a sandbox removed at exit.
import {tempDir} from './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {assemble, endAtSec, segmentTrimSec} from '../lib/assemble.mjs';
import {probeDur} from '../lib/util.mjs';

const haveFfmpeg = spawnSync('ffmpeg', ['-version'], {stdio: 'ignore'}).status === 0;

// A 10 s take; keep 0-3 s and 6-10 s (7 s of footage); endAt at take 8 s,
// which is 3 + 2 = 5 s into the spliced footage.
const marks = [{name: 'a', tMs: 3000}, {name: 'b', tMs: 6000}, {name: 'c', tMs: 8000}, {name: 'gone', tMs: 4500}];
const keep = [['start', 'mark:a'], ['mark:b', 'end']];

test('segmentTrimSec maps endAt through the keep ranges', () => {
  assert.equal(segmentTrimSec({id: 's', keep, endAt: 'mark:c'}, marks, 10), 5);
  assert.equal(segmentTrimSec({id: 's', keep, endAt: 'mark:c+0.5'}, marks, 10), 5.5);
  // Without keep it is the take time, as before.
  assert.equal(segmentTrimSec({id: 's', endAt: 'mark:c'}, marks, 10), endAtSec({id: 's', endAt: 'mark:c'}, marks, 10));
  // endAt inside footage the splice removed has no place to cut.
  assert.throws(() => segmentTrimSec({id: 's', keep, endAt: 'mark:gone'}, marks, 10), /cut away/);
  // No endAt: the segment's own trimSeconds (already spliced time) stands.
  assert.equal(segmentTrimSec({id: 's', keep, trimSeconds: 4}, marks, 10), 4);
});

test('assemble cuts a spliced take at its endAt', {skip: !haveFfmpeg && 'ffmpeg is not installed', timeout: 120000}, async (t) => {
  const dir = tempDir(t, 'agnt-endat-');
  const workDir = path.join(dir, 'out', '.work');
  fs.mkdirSync(workDir, {recursive: true});
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25:duration=10',
    '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '200k', path.join(workDir, 'take.webm')]);
  assert.equal(r.status, 0, String(r.stderr));
  fs.writeFileSync(path.join(workDir, 'take.json'), JSON.stringify({events: marks}));
  const spec = {name: 'endat', viewport: {width: 320, height: 180}, fps: 25, audio: false,
    segments: [{id: 'take', type: 'browser', script: './none.mjs', keep, endAt: 'mark:c'}]};
  const was = process.env.AGNT_DEMO_RENDERER;
  process.env.AGNT_DEMO_RENDERER = 'ffmpeg';   // filmcut's own tests cover its cuts
  t.after(() => { if (was === undefined) delete process.env.AGNT_DEMO_RENDERER; else process.env.AGNT_DEMO_RENDERER = was; });
  const {out} = await assemble(spec, {demoDir: dir, workDir, outDir: path.join(dir, 'out')});
  const dur = probeDur(out);
  assert.ok(Math.abs(dur - 5) < 0.15, `spliced take cut at endAt: expected ~5 s, got ${dur.toFixed(2)} s`);
  fs.rmSync(dir, {recursive: true, force: true});
});
