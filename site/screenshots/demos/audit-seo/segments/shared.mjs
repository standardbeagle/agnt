import fs from 'node:fs';
import path from 'node:path';

// Real PROXY EXEC of an expression (a promise is awaited by the page).
export const execJSON = async (d, expr) => {
  const res = await d.agentExec(`Promise.resolve(${expr}).then(function(v){return JSON.stringify(v)})`);
  const body = JSON.parse(Buffer.from(res.split('\n').pop(), 'base64').toString());
  if (!body.success) throw new Error('proxy exec failed: ' + body.error);
  return typeof body.result === 'string' ? JSON.parse(body.result) : body.result;
};

// Reload the page through the proxy and wait for agnt's bundle and the app.
export const reload = async (d, ready) => {
  await d.agentExec('setTimeout(function(){location.reload()},30); "reloading"');
  await d.sleep(450);
  await d.cf().waitForFunction(() => !!(window.__devtool && window.__devtool_core && window.__devtool_core.isConnected()), undefined, {timeout: 15000});
  if (ready) await d.cf().waitForFunction(ready, undefined, {timeout: 15000});
};

// Exact edits on the working copy; old text (string or RegExp) must match once.
export const applyEdits = (dir, edits) => {
  for (const [f, from, to] of edits) {
    const p = path.join(dir, f);
    const s = fs.readFileSync(p, 'utf8');
    const n = from instanceof RegExp ? (s.match(new RegExp(from.source, 'g')) || []).length : s.split(from).length - 1;
    if (n !== 1) throw new Error(`edit ${f}: old text matched ${n} times: ${String(from).slice(0, 60)}`);
    fs.writeFileSync(p, s.replace(from, () => to));
  }
};

// agnt's Audit menu is a popover, so it draws in the browser's top layer, over
// the engine's pointer. Lift the pointer into the same layer for the click.
export const liftPointer = (d) => d.page.evaluate(() => {
  const c = document.getElementById('__agnt_stage_cursor');
  if (c.matches(':popover-open')) c.hidePopover();
  c.setAttribute('popover', 'manual');
  Object.assign(c.style, {margin: '0', border: '0', padding: '0', background: 'transparent', overflow: 'visible', right: 'auto', bottom: 'auto'});
  c.showPopover();
});
