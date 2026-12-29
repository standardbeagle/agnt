import { walk } from './walk.mjs';

// agnt draws in a shadow root of its own on the page. Some of its fields are
// kept hidden until needed, so take the one a visitor can see.
const inPanel = async (frame, selector) => (await frame.waitForFunction((s) => window.__devtoolGetMountRoot().querySelectorAll(s).values().find((n) => n.checkVisibility({ visibilityProperty: true }) && n.offsetWidth), selector, { timeout: 8000 })).asElement();

await walk('point-and-tell', async ({ page, press, check, shot, shell, app, heard }) => {
  await press('Got one');
  await press('Turn on Inspect');
  await app().waitForFunction(() => window.__devtool_style_editor?.getState().isOpen);
  // The picker lies over the page and takes the click, so aim the mouse.
  const h1 = await app().locator('h1').boundingBox();
  await page.mouse.move(h1.x + 40, h1.y + 40);
  await page.mouse.click(h1.x + 40, h1.y + 40);
  await app().waitForFunction(() => window.__devtool_style_editor.getState().hasSelection);
  const size = await inPanel(app(), '#__devtool-style-panel [data-property-row="font-size"] input');
  await size.click({ clickCount: 3 });
  await page.keyboard.type('44');
  await page.keyboard.press('Enter');
  await app().waitForFunction(() => getComputedStyle(document.querySelector('h1')).fontSize === '44px');
  check(true, 'the page shows the change');
  await shot('changed');
  await (await inPanel(app(), '#__devtool-style-attach-btn')).click();
  await (await app().waitForFunction(() => [...window.__devtoolGetMountRoot().querySelectorAll('[aria-label="Review changes"] button')].find((b) => b.textContent === 'Attach'))).asElement().click();
  await press('Next');
  await press('Open the message box');
  const box = await inPanel(shell(), '#__devtool-message');
  await box.fill('Make this headline calmer');
  check(await (await inPanel(shell(), '.__devtool-scope-path')).textContent() === '/', 'the panel names the page as a real session would');
  await shot('composed');
  await (await inPanel(shell(), '#__devtool-send, [aria-label="Send"], .__devtool-send')).click();
  await heard(/Make this headline calmer/);
  const got = await page.textContent('.feed');
  check(/font-size/.test(got) && /44px/.test(got), 'the AI gets the element and the values');
  check(!/agnt\/live/.test(got), 'and no address of the docs site');
  console.log(got);
});
