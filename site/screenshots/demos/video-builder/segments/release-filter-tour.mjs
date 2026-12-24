// The inner demo's one browser take: the team filter on Harbor's release
// notes, driven through its own agnt proxy (demo-vb-inner). Copied next to the
// inner demo.json as tour.mjs when the video-builder take writes the spec.
// Off camera: the list is on the page before the take starts, so it opens
// on motion (the strict lint fails a still cold open).
export async function setup(d) {
  await d.cf().waitForSelector('#list li', {timeout: 15000});
  return {};
}

export default async function run(d) {
  const cf = d.cf();
  const moving = d.push('main', {scale: 1.03, ms: 2600});
  const v0 = d.say('r0', {wait: false});
  await moving;
  await v0;
  await d.click('[data-team="design"]');
  const shown = await cf.evaluate(() => [...document.querySelectorAll('#list li')].filter((li) => !li.hidden).length);
  if (!shown) throw new Error('the Design filter left nothing on the page');
  d.beat('filtered');
  const v1 = d.say('r1', {wait: false});
  await d.label('#count', `${shown} design changes`, {tone: 'good', side: 'right'});
  await d.push('main', {scale: 1.05, ms: 2400});
  await v1;
}
