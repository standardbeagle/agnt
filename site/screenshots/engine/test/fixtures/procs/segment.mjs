// A browser segment for harness.mjs. Once the take runs it writes `ready`,
// waits for the test to write `go` (the test lists the process tree first),
// then ends the way `mode` says: normal | throw | signal (never ends; the
// test signals or kills the harness).
import fs from 'node:fs';
import path from 'node:path';

export default async function run(d, {mode, work}) {
  await d.page.locator('#b').waitFor();
  fs.writeFileSync(path.join(work, 'ready'), String(process.pid));
  if (mode === 'signal') await new Promise(() => {});
  // A real Playwright wait: it rejects when the teardown closes the browser,
  // and that rejection must not exit the engine before the teardown is done.
  if (mode === 'signal-sleep') await d.sleep(600000);
  while (!fs.existsSync(path.join(work, 'go'))) await d.sleep(50);
  if (mode === 'throw') throw new Error('take: a claim did not hold');
}
