import { walk } from './walk.mjs';

await walk('sketch', async ({ page, press, check, shot, shell, app, heard }) => {
  const own = (frame, s) => frame.waitForFunction((q) => window.__devtoolGetMountRoot().querySelector(q) || document.querySelector(q), s, { timeout: 10_000 }).then((h) => h.asElement());
  await press('Let’s draw it');
  await app().waitForFunction(() => window.__devtool_sketch.state.isActive, null, { timeout: 10_000 });
  await press('Draw them for me');
  await shot('drawn');
  await (await own(app(), '#__devtool-sketch-done')).click();
  await press('I’ve attached it');
  await press('Open the message box');
  await (await own(shell(), '#__devtool-message')).fill('Build this');
  await shot('attached');
  await (await own(shell(), '#__devtool-send, [aria-label="Send"], .__devtool-send')).click();
  await heard(/Build this/);
  const got = await page.textContent('.feed');
  check(/Tuesday/.test(got) && /Saturday/.test(got), 'the AI gets the boxes by name');
  console.log(got);
  await press('Next');
  await press('Build it and compare');
  await page.waitForSelector('body[data-built]', { timeout: 20_000 });
  check(await page.getAttribute('body', 'data-built') === '3', 'all three boxes are built where they were drawn, got ' + await page.textContent('.now .said'));
});
