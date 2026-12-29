import { walk } from './walk.mjs';

await walk('email-catcher', async ({ page, press, check, shot, shell, app, heard }) => {
  const panel = (selector, n = 0) => shell().waitForFunction(([s, i]) => window.__devtoolGetMountRoot().querySelectorAll(s)[i], [selector, n], { timeout: 10_000 }).then((h) => h.asElement());
  await app().click('#place');
  await app().waitForFunction(() => /Order 2041 placed/.test(document.querySelector('#done').textContent), null, { timeout: 10_000 });
  await press('I’ve placed it');
  await press('Open the outbox');
  await (await panel('.agnt-outbox-row')).click();
  await press('Next');
  const mail = await (await panel('.agnt-outbox-frame')).contentFrame();
  await mail.waitForFunction(() => document.querySelector('meta[name="agnt-outbox"]') && document.body.innerText.includes('Totl'), null, { timeout: 10_000 });
  check(new URL(mail.url()).pathname.includes('/in/'), 'the message opens as a page of the demo');
  await shot('email');
  const layer = await panel('.agnt-outbox-layer');
  for (const [i, [text, say]] of [['{{first_name}}', 'Greet them by their name'], ['Totl', 'Total'], ['Track', 'Use the shop’s blue']].entries()) {
    const spot = await mail.evaluate((t) => {
      const r = [...document.querySelectorAll('body *')].filter((n) => n.textContent.includes(t)).pop().getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, text);
    await layer.click({ position: spot });
    await (await panel('.agnt-outbox-field', i)).fill(say);
  }
  await shot('marked');
  await (await panel('.agnt-outbox-send')).click();
  await heard(/Use the shop’s blue/);
  check(/first_name/.test(await page.textContent('.feed')), 'the AI gets the spots and the words');
  await press('I’ve sent them');
  await press('Apply the edit');
  await press('Place the order again');
  await shell().waitForFunction(() => { const b = window.__devtoolGetMountRoot().querySelector('.agnt-outbox-banner'); return b && !b.hidden; }, null, { timeout: 10_000 });
  await (await shell().waitForFunction(() => [...window.__devtoolGetMountRoot().querySelectorAll('.agnt-outbox-banner button')].find((b) => b.textContent === 'Compare'))).asElement().click();
  const second = await (await panel('.agnt-outbox-frame', 1)).contentFrame();
  await second.waitForFunction(() => /Total/.test(document.body.innerText) && /Rae/.test(document.body.innerText) && !/first_name/.test(document.body.innerText), null, { timeout: 10_000 });
  check(/Order 2042/.test(await second.evaluate(() => document.body.innerText)), 'the shop kept running through the edit');
  check(true, 'the corrected email sits beside the first');
});
