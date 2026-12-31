// The AI's side of the film, through the real `agnt mcp` server: open each
// page in the proxied browser, take agnt's screenshot of it, and hand the
// files to the `snapshot` tool as a baseline or a comparison. The server gets
// a HOME of its own, so the baseline never lands among the user's.
import fs from 'node:fs';
import path from 'node:path';
import {startMCP} from '../../nothing-happened/segments/mcp.mjs';
import {LIVE} from '../upstream.mjs';

export const PAGES = [['/', 'Tonight'], ['/ticket', 'Your ticket'], ['/visit', 'Getting here'], ['/join', 'Join']];
export const must = (ok, what, got) => { if (!ok) throw new Error(`${what}: ${JSON.stringify(got)?.slice(0, 900)}`); };
export const dataURL = (file) => 'data:image/png;base64,' + fs.readFileSync(file).toString('base64');

const shown = (p) => location.pathname === p && document.body?.dataset.ready === '1'
  && !!(window.__devtool && window.__devtool_core?.isConnected());

export async function connect(d) {
  const home = path.join(LIVE, 'home');
  fs.rmSync(home, {recursive: true, force: true});
  fs.mkdirSync(home, {recursive: true});
  const sock = d.env.AGNT_SOCKET || process.env.AGNT_SOCKET;
  const mcp = startMCP({cwd: LIVE, env: {HOME: home, ...(sock ? {AGNT_SOCKET: sock} : {})}});
  await mcp.init();
  const id = d.env.PROXY_ID;
  const tool = async (name, args) => {
    const r = await mcp.call(name, args);
    if (r.isError) throw new Error(`${name} ${JSON.stringify(args).slice(0, 200)}: ${r.text.slice(0, 500)}`);
    return r;
  };

  const open = async (p) => {
    // Leave the old document behind first: `goto` answers before the page changes.
    await d.cf().evaluate(() => { document.body.dataset.ready = '0'; });
    await tool('proxy', {action: 'navigate', id, direction: 'goto', target_url: new URL(p, d.env.PROXY_URL).href});
    await d.waitFor(shown, p, {timeout: 20000});
  };

  // One page's screenshot, as the path agnt logged for it.
  const shoot = async (name) => {
    await tool('snapshot', {action: 'screenshot', proxy_id: id, name});
    for (let i = 0; i < 100; i++) {
      const r = await tool('proxylog', {proxy_id: id, types: ['screenshot'], raw: true, limit: 50});
      const all = ((r.structured || JSON.parse(r.text)).entries || []).map((e) => JSON.parse(e.data));
      const mine = all.filter((e) => e.name === name);
      if (mine.length) {
        must(mine.length === 1 && mine[0].file_path && !mine[0].error, `one saved screenshot named ${name}`, mine);
        return mine[0].file_path;
      }
      await new Promise((ok) => setTimeout(ok, 50));
    }
    throw new Error(`no screenshot named ${name} in proxylog`);
  };

  // Every page once. onPage(title) runs as each one is on screen.
  const pictures = async (round, onPage = async () => {}) => {
    const pages = [];
    for (const [url, title] of PAGES) {
      await open(url);
      await onPage(title);
      pages.push({url, screenshot_path: await shoot(`${round}-${title.toLowerCase().replaceAll(' ', '-')}`)});
    }
    return pages;
  };

  const baseline = async (name, pages) => {
    const r = await tool('snapshot', {action: 'baseline', name, pages});
    const b = JSON.parse(r.structured.data);
    must(b.pages.length === PAGES.length, 'the baseline holds every page', b);
    return b;
  };
  const compare = async (name, pages) => {
    const r = await tool('snapshot', {action: 'compare', baseline: name, pages});
    const c = JSON.parse(r.structured.data);
    const by = Object.fromEntries(c.pages.map((p) => [p.url, p]));
    console.log('  compare:', c.pages.map((p) => `${p.url} ${p.diff_percentage.toFixed(3)}% ${p.description}`).join(' | '));
    return {...c, by};
  };
  return {open, pictures, baseline, compare, close: () => mcp.close()};
}
