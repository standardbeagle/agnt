// Opens a live demo in a real Chromium. Shared by the per-demo tests.
import { chromium } from 'playwright';
import fs from 'node:fs';
import { serve } from './serve.mjs';

export async function walk(demo, steps) {
  const out = process.env.OUT || 'out';
  fs.mkdirSync(out, { recursive: true });
  const server = await serve();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1680, height: 980 } });
  const t0 = Date.now();
  const log = (s) => console.log(((Date.now() - t0) / 1000).toFixed(1) + 's ' + s);
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) log('[' + m.type() + '] ' + m.text().slice(0, 300)); });
  page.on('pageerror', (e) => log('[pageerror] ' + e.message));
  page.on('requestfailed', (r) => log('[failed] ' + r.url().slice(0, 160) + ' ' + r.failure()?.errorText));
  let n = 0;
  const t = {
    page, log,
    shot: (name) => page.screenshot({ path: `${out}/${++n}-${name}.png` }),
    check(ok, what) { log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) process.exitCode = 1; },
    press: (label) => page.click(`.now button:text-is("${label}")`),
    // agnt's outer page shows the inner page's address, so the two are told
    // apart by where they sit, not by URL.
    shell: () => page.mainFrame().childFrames()[0],
    app: () => page.mainFrame().childFrames()[0].childFrames()[0],
    // heard waits until the "What your AI gets" panel holds the pattern.
    heard: (re) => page.waitForFunction((s) => new RegExp(s).test(document.querySelector('.feed')?.textContent || ''), re.source, { timeout: 20_000 }),
  };
  try {
    // BASE=https://dev.standardbeagle.com walks the published site instead.
    await page.goto(`${process.env.BASE || 'http://127.0.0.1:' + server.address().port}/agnt/live/${demo}`);
    await page.waitForSelector('body[data-state]', { timeout: 60_000 });
    t.check(await page.getAttribute('body', 'data-state') === 'ready', 'the demo starts');
    await t.app().waitForFunction(() => window.__devtool_core?.isConnected(), null, { timeout: 15_000 });
    await t.shot('start');
    await steps(t);
  } catch (e) {
    log('FAIL ' + e.message.slice(0, 1500));
    for (const f of page.frames()) log('  frame ' + f.url() + ' | ' + await f.evaluate(() => document.title + ' | ' + document.body?.innerText.slice(0, 80)).catch((x) => x.message.slice(0, 80)));
    process.exitCode = 1;
  } finally {
    await t.shot('end').catch(() => {});
    await browser.close();
    server.close();
  }
}
