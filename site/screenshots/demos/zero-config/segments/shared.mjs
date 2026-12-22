// Reads the stage's /state and /dev-output for both takes.
export const STAGE = 'http://127.0.0.1:18390';
export const TTY = 'http://127.0.0.1:18391/';
export const state = async () => (await fetch(`${STAGE}/state`, {cache: 'no-store'})).json();
export const devOutput = async () => (await (await fetch(`${STAGE}/dev-output`, {cache: 'no-store'})).json()).text;
export const until = async (what, pred, ms) => {
  const t0 = Date.now();
  let s;
  while (Date.now() - t0 < ms) {
    s = await state();
    const v = pred(s);
    if (v) return v === true ? s : v;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`${what}: not seen within ${ms} ms; last state ${JSON.stringify(s).slice(-1600)}`);
};
export const lineCount = (t) => t.split('\n').filter((l) => l.trim()).length;
// A line the take talks over. If the take throws meanwhile, the take's own
// error is the one reported, not this promise's.
export const sayOver = (d, id, opts = {}) => { const p = d.say(id, {wait: false, ...opts}); p.catch(() => {}); return p; };
