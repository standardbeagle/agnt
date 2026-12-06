// Runs the engine's live-stack and browser-take code the way demo.mjs does,
// for test/procs.test.mjs:
//   node harness.mjs <mode> <workDir> <port>
// mode: normal | throw | signal (waits for the test to signal or kill it).
// Writes <workDir>/ready once the browser is up and the take is running.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {recordBrowser, setupLiveStack} from '../../../lib/browser.mjs';
import {installTeardown} from '../../../lib/procs.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const [mode, workDir, port] = process.argv.slice(2);
installTeardown();
const url = `http://127.0.0.1:${port}/`;
const env = {UPSTREAM_URL: url};
const stack = await setupLiveStack(here, {upstream: './upstream.mjs', waitFor: url, stopGraceMs: 1500}, env);
try {
  await recordBrowser({id: 'take', type: 'browser', raw: true, url, script: './segment.mjs', keepHead: true,
    args: {mode, work: workDir}},
  {demoDir: here, workDir, viewport: {width: 640, height: 360}, env});
} finally {
  await stack.stop();
}
fs.writeFileSync(path.join(workDir, 'done'), 'ok');
