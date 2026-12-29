import { walk } from './walk.mjs';

await walk('page-audit', async ({ page, press, check, shot }) => {
  await press('I’ve seen that page');
  await press('Run the design audit');
  await page.waitForSelector('body[data-score]');
  await shot('audited');
  await press('Next');
  await press('Apply the edits and score it again');
  await page.waitForSelector('body[data-after]');
  const [before, after] = await page.evaluate(() => [+document.body.dataset.score, +document.body.dataset.after]);
  check(before === 46 && after >= 95, `the score rises from ${before} to ${after}`);
});
