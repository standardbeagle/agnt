import { walk } from './walk.mjs';

await walk('design-library', async ({ page, press, check, shot, app }) => {
  const differences = () => page.getAttribute('body', 'data-differences');
  await press('I’ve had a look');
  await press('Build it');
  await page.waitForSelector('body[data-differences]', { timeout: 60_000 });
  check(await differences() === '14', 'all 14 planted slips are found, got ' + await differences());
  const library = () => page.frames().filter((f) => /design-library\/?(#|\?|$)/.test(f.url())).pop();
  if (process.env.LIST) {
    const lib = library();
    const text = await lib.evaluate(() => document.body.innerText);
    console.log(text.split('\n').filter((l) => /usually|instead of|^Remove/.test(l)).join('\n'));
  }
  await shot('library');
  await press('Show the differences');
  await shot('differences');
  await press('Next');
  await press('Make the fix');
  await app().waitForFunction(() => { const c = document.querySelector('.lesson-card-feature'); return c && getComputedStyle(c).paddingTop === '24px'; });
  await shot('fixed');
  await press('Next');
  await press('Build it again');
  await page.waitForFunction(() => document.body.dataset.differences !== '14', null, { timeout: 60_000 });
  check(await differences() === '13', 'the fixed slip is gone, got ' + await differences());
  const left = await library().evaluate(() => document.body.innerText);
  check(/instead of/.test(left) && !/23px instead of 24px/.test(left), 'the library on show lists the rest and not the fixed one');
});
