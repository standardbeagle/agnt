import { walk } from './walk.mjs';

await walk('replay-tests', async ({ page, press, check, shot, app }) => {
  const replayed = (how) => page.waitForSelector(`body[data-replay=${how}]`, { timeout: 30_000 });
  await press('Record');
  await page.waitForSelector('.now button:text-is("Stop recording")');
  await app().waitForFunction(() => window.__devtool_core?.isConnected(), null, { timeout: 15_000 });
  await app().click('#to-holm');
  await app().click('#hold-h1');
  await app().waitForFunction(() => /Your code is/.test(document.querySelector('#ticket').textContent));
  await press('Stop recording');
  await page.waitForSelector('body[data-steps]');
  check(await page.getAttribute('body', 'data-steps') === '3', 'three steps are recorded, got ' + await page.getAttribute('body', 'data-steps'));
  await press('Switch the server off and replay');
  await replayed('passed');
  check(await page.evaluate(() => /Your code is/.test(document.querySelector('.stage iframe').contentDocument.querySelector('#ticket').textContent)), 'the booking replays with the server off');
  check(await app().evaluate(async () => (await fetch('/api/sailings?to=Holm')).status) === 502, 'and the server really is off');
  await shot('replayed');
  await press('Tidy the code and replay');
  await replayed('failed');
  check(/#hold-h1/.test(await page.textContent('.replay li.bad')), 'the rename is caught at the missing button');
  await shot('caught');
  await press('Undo it and replay');
  await replayed('passed');
  check(true, 'and it passes once the rename is undone');
});
