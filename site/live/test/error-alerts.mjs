import { walk } from './walk.mjs';

await walk('error-alerts', async ({ press, check, shot, app, heard }) => {
  const net = (text) => app().waitForFunction((t) => document.getElementById('cf-net')?.textContent.includes(t), text, { timeout: 20_000 });
  await net('27,532');
  await press('Found it');
  await press('Time out and reload');
  await heard(/cashflow/);
  await net('$0.00');
  check(true, 'the AI hears about the error the page showed as $0.00');
  await shot('told');
  await press('Next');
  await press('Apply the fix and fail it again');
  await net('27,532');
  check(true, 'the fixed page retries and shows the number');
});
