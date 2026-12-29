import { walk } from './walk.mjs';

await walk('mocks', async ({ page, press, check, shot, app, heard }) => {
  await app().waitForSelector('[data-agnt-mock]', { timeout: 20_000 });
  await press('Fill in the test card');
  await app().click('#pay');
  await app().waitForFunction(() => /is paid/.test(document.querySelector('#said').textContent), null, { timeout: 20_000 });
  await app().waitForSelector('#list td:nth-child(3)', { timeout: 10_000 });
  check(await app().textContent('#list td:nth-child(3)') === '1', 'a payment through the stand-in packs one box');
  await shot('paid');
  await press('Next');
  await press('Open the calls');
  await page.waitForTimeout(800); // for the picture only
  await shot('calls');
  await press('Next');
  await press('Run the playbook');
  await page.waitForSelector('body[data-wrong]:not([data-wrong="0"])', { timeout: 60_000 });
  await heard(/The second delivery fulfils nothing more/);
  await app().waitForSelector('#list tr.over', { timeout: 10_000 });
  check(true, 'the playbook finds the second box, and the page shows it');
  await shot('failed');
  await page.click('.now button:text-is("Apply the fix")', { timeout: 10_000 });
  await press('Run the playbook again');
  await page.waitForSelector('body[data-wrong="0"]', { timeout: 60_000 });
  check(true, 'no check fails on the fixed server: ' + await page.textContent('.now .said'));
});
