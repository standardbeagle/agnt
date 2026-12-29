import { walk } from './walk.mjs';

await walk('walkthroughs', async ({ page, press, check, shot, shell, app }) => {
  const at = (i) => shell().waitForFunction((n) => window.__devtool_walkthrough.status().stepIndex === n, i, { timeout: 15_000 });
  await press('Show me');
  await at(0);
  await app().click('#to-holm');
  await at(2);
  await shot('pointing');
  await at(3);
  await app().click('#hold-h1');
  await at(4);
  await app().waitForFunction(() => /Your code is/.test(document.querySelector('#ticket').textContent), null, { timeout: 5000 });
  check(true, 'the walkthrough moves on when the visitor does the thing');
  await press('Next');
  await page.fill('[aria-label="Walkthrough script"]', JSON.stringify({ id: 'mine', title: 'Mine', steps: [{ title: 'Go far', body: 'One boat a day.', target: '#to-far-skerry', gesture: 'click', gesture_label: 'Click Far Skerry', advance: { type: 'click-target' } }] }));
  await press('Run my version');
  await shell().waitForFunction(() => window.__devtool_walkthrough.status().title === 'Mine', null, { timeout: 15_000 });
  check(true, 'an edited script runs');
});
