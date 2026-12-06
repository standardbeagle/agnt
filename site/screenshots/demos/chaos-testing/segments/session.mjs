// Real agent plumbing for the incident-inbox take, off-camera:
//  - `agnt incidents watch --register` owns an agent session (the same thing a
//    Claude Code mod does) and prints every incident digest the agent is pushed;
//  - the demo proxy is re-created from a connection attached to that session,
//    so its incidents route to that session's inbox (incidents are per session);
//  - `agnt monitor` streams the proxy's live traffic;
//  - `agnt incidents read` is the CLI form of the get_incidents tool.
import net from 'node:net';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run = promisify(execFile);

const frame = (line, data) => {
  let out = line;
  if (data !== undefined) {
    const b64 = Buffer.from(JSON.stringify(data)).toString('base64');
    out += ` -- ${b64.length}\n${b64}`;
  }
  return out + ';;\n';
};

// One persistent daemon connection (a session binding lives on the connection).
export function daemonConn(sock) {
  const c = net.createConnection(sock);
  let buf = '';
  const q = [];
  c.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf(';;')) >= 0) {
      const r = buf.slice(0, i).trim();
      buf = buf.slice(i + 2);
      q.shift()?.(r);
    }
  });
  const req = (line, data) => new Promise((res, rej) => {
    q.push((r) => (r.startsWith('ERR') ? rej(new Error(`${line}: ${r}`)) : res(r)));
    c.write(frame(line, data));
  });
  return {req, end: () => c.end()};
}

// Spawn a long-lived CLI child and hand each stdout line to onLine.
export function streamLines(args, {cwd, onLine}) {
  const p = spawn('agnt', args, {cwd, stdio: ['ignore', 'pipe', 'pipe']});
  let buf = '';
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim()) onLine(line);
    }
  });
  p.stderr.on('data', (d) => console.log('  [' + args[0] + ']', d.toString().trim()));
  return p;
}

export async function incidentsRead(code) {
  const {stdout} = await run('agnt', ['incidents', 'read', '--session', code, '--json']);
  return JSON.parse(stdout);
}

export const waitFor = async (pred, ms, step = 100) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = pred();
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return pred();
};

// A whole-frame camera for shots whose subject is agnt's own UI (the incident
// card stack). The engine's camera transforms <body> (the app); agnt's chrome
// lives in a shadow root on <html>, outside it. camAll moves the app with the
// engine camera and applies the SAME viewport mapping (p' = s*p + t) to agnt's
// card stack, so the app and the real card are magnified together, as one
// camera push; nothing is redrawn or restyled. Throws if the card would leave
// the frame. Measures from the identity camera.
const STACK = '#__devtool-agentloop';
export async function camAll(d, target, {scale = 1.4, pad = 40, ms = 700, frame = 'chrome', wait = true} = {}) {
  await d.stage();
  await camReset(d, {ms: 0});
  const b = await d.box(target, {frame});
  const sb = await d.box(STACK, {frame: 'chrome'});
  const cam = d._camFor(b, {scale, pad});
  await d._applyCam(cam, ms);
  const z = d.uiZoom;
  const tx = ((cam.s - 1) * sb.x + cam.tx) / z, ty = ((cam.s - 1) * sb.y + cam.ty) / z;
  await d.page.evaluate(([sel, s, x, y, t]) => {
    const root = window.__devtoolGetMountRoot();
    const st = root.querySelector(sel);
    if (!st) return;
    st.style.transformOrigin = '0 0';
    st.style.transition = `transform ${t}ms cubic-bezier(.65,0,.35,1)`;
    st.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
  }, [STACK, cam.s, tx, ty, ms]);
  if (wait) {
    await d.sleep(ms + 40);
    const nb = await d.box(target, {frame});
    const V = d.viewport;
    if (nb.x < -2 || nb.y < -2 || nb.x + nb.width > V.width + 2 || nb.y + nb.height > V.height + 2) {
      throw new Error('camAll: the card left the frame ' + JSON.stringify(nb));
    }
  }
  return cam;
}

export async function camReset(d, {ms = 700, wait = true} = {}) {
  await d.stage();
  await d.unfocus({ms, wait: false});
  await d.page.evaluate(([sel, t]) => {
    const st = window.__devtoolGetMountRoot().querySelector(sel);
    if (!st || !st.style.transform) return;
    st.style.transition = t ? `transform ${t}ms cubic-bezier(.65,0,.35,1)` : 'none';
    st.style.transform = '';
  }, [STACK, ms]);
  if (wait && ms) await d.sleep(ms + 60);
}
