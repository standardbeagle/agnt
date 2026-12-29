import { walk } from './walk.mjs';

await walk('chaos-testing', async ({ press, check, shot, app, heard }) => {
  const pill = (text) => app().waitForFunction((t) => document.getElementById('live')?.textContent.includes(t), text, { timeout: 20_000 });
  await press('Looks fine to me');
  await press('Fail the telemetry');
  await heard(/telemetry/);
  await pill('LIVE');
  check(true, 'the AI hears about the failure the page hid');
  await shot('swallowed');
  await press('Next');
  await press('Apply the fix');
  await pill('RECONNECTING');
  await shot('reconnecting');
  await press('Stop the failures');
  await pill('RECOVERED');
  check(true, 'the fixed page says so, then recovers');
});
