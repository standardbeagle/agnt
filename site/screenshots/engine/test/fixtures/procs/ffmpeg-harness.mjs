// An ffmpeg step the way assembly runs it, for test/procs.test.mjs:
//   node ffmpeg-harness.mjs async|sync <workDir>
// async: ffAsync (tracked process group, event loop free); sync: the old
// execFileSync `ff`. Writes <workDir>/ready just before the encode starts.
import fs from 'node:fs';
import path from 'node:path';
import {ff, ffAsync} from '../../../lib/util.mjs';
import {installTeardown} from '../../../lib/procs.mjs';

const [mode, work] = process.argv.slice(2);
installTeardown();
// A long synthetic encode (~minutes at realtime speed).
const args = ['-re', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25:duration=4', '-f', 'null', '-'];
fs.writeFileSync(path.join(work, 'ready'), '');
if (mode === 'sync') ff(args);
else await ffAsync(args);
fs.writeFileSync(path.join(work, 'done'), '');
