// State the three takes share (one engine process runs them in order) and the
// scripted AI's real calls into agnt and the tracker.
//
//   - The agent session: `agnt incidents watch --register` in the demo
//     project, what `agnt run` or a Claude Code mod does, and a daemon
//     connection attached to it. The demo proxy is re-created under it, so the
//     proxy, its panel messages, the share and its feedback all belong to the
//     project the sketches are built in (out/.work/project).
//   - The tunnel: a real `TUNNEL START cloudflare` (the `tunnel` tool) to the
//     dev server's port, so the share's upstream is the dev server itself.
//   - The feedback stream: STREAM-EVENTS scoped to the project, the
//     subscription agnt's channel sink makes; a share's feedback arrives on it
//     as a counts-only `feedback_arrival`.
import net from 'node:net';
import {startAgentSession} from '../../../engine/lib/agent-session.mjs';
import {PROJECT} from '../seed.mjs';

export const state = {session: null, tunnel: null, share: null, arrivals: [], stream: null};

const sock = (env) => env.AGNT_SOCKET || process.env.AGNT_SOCKET || `/tmp/devtool-mcp-${process.getuid()}/devtool-mcp.sock`;

// A daemon reply: `JSON -- <n>\n<base64>` or a plain `OK ...` line.
export function decode(reply) {
  const m = /^JSON -- \d+\n([\s\S]*)$/.exec(reply);
  if (!m) throw new Error('unexpected daemon reply: ' + reply.slice(0, 80));
  return JSON.parse(Buffer.from(m[1].trim(), 'base64').toString());
}

export async function startSession(env) {
  if (state.session) return state.session;
  state.session = await startAgentSession({sock: sock(env), demoDir: PROJECT, env});
  return state.session;
}

export const req = async (line, data) => decode(await state.session.conn.req(line, data));

// The tunnel to the dev server (not the proxy: the share serves the app's own
// page, with nothing of agnt's dev surface in it).
export async function startTunnel(env) {
  if (state.tunnel) return state.tunnel;
  const t = await req('TUNNEL START ff-dev', {provider: 'cloudflare', local_port: Number(env.UPSTREAM_PORT), url_timeout_ms: 60000});
  const url = t.public_url || t.url;
  if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(url || '')) throw new Error('TUNNEL START gave no public https URL: ' + JSON.stringify(t));
  state.tunnel = {id: 'ff-dev', url, local: Number(env.UPSTREAM_PORT)};
  return state.tunnel;
}

// Waits until the dev server answers through the tunnel (a fresh quick tunnel
// takes a while to resolve publicly).
export async function tunnelLive(url, ms = 120000) {
  const t0 = Date.now();
  for (;;) {
    try { const r = await fetch(url, {cache: 'no-store'}); if (r.ok && /Fold One/.test(await r.text())) return; } catch { /* not yet */ }
    if (Date.now() - t0 > ms) throw new Error('the tunnel never served the dev server: ' + url);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

export function watchFeedback(env) {
  if (state.stream) return;
  const frame = (line, data) => {
    const b64 = Buffer.from(JSON.stringify(data)).toString('base64');
    return `${line} -- ${b64.length}\n${b64};;\n`;
  };
  const s = net.createConnection(sock(env));
  let buf = '';
  s.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf(';;')) >= 0) {
      const f = buf.slice(0, i).trim();
      buf = buf.slice(i + 2);
      const m = /^CHUNK -- \d+\n([\s\S]*)$/.exec(f);
      if (f.startsWith('ERR')) console.log('  feedback stream:', f);
      if (!m) continue;
      const e = JSON.parse(Buffer.from(m[1].trim(), 'base64').toString());
      if (e.type === 'custom' && e.custom && e.custom.id === 'feedback_arrival') state.arrivals.push(e.custom);
    }
  });
  s.on('error', (e) => console.log('  feedback stream error:', e.message));
  s.write(frame('STREAM-EVENTS', {types: ['custom'], directory: PROJECT}));
  state.stream = s;
}

export async function waitArrival(total, ms = 15000) {
  const t0 = Date.now();
  for (;;) {
    const a = state.arrivals.find((x) => x.data && Number(x.data.total) >= total);
    if (a) return a;
    if (Date.now() - t0 > ms) throw new Error(`no feedback_arrival with total ${total} on the project's stream (got ${JSON.stringify(state.arrivals.map((x) => x.data))})`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

// The tracker's API, as a coding assistant's tracker integration calls it.
export async function tracker(env, p, body) {
  const r = await fetch(`http://127.0.0.1:${env.TRACKER_PORT}${p}`, body ? {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)} : {});
  const j = await r.json();
  if (!r.ok) throw new Error(`tracker ${p}: ${r.status} ${JSON.stringify(j)}`);
  return j;
}

export async function stopAll() {
  const s = state.session;
  if (s) {
    if (state.share) await s.conn.req('PUBLISH REVOKE', {id: state.share.id}).catch((e) => console.log('  revoke:', e.message));
    if (state.tunnel) await s.conn.req(`TUNNEL STOP ${state.tunnel.id}`).catch((e) => console.log('  tunnel stop:', e.message));
    await s.stop();
  }
  try { state.stream?.end(); } catch { /* closed */ }
  Object.assign(state, {session: null, tunnel: null, share: null, arrivals: [], stream: null});
}

// The share's walkthrough: three steps over the dev server's launch page
// (class selectors; the Shop menu opens without script, so the click step
// works on the share, where the page's own scripts never run).
export const SHARE_STEPS = [
  {id: 'shop', title: 'Compare lamps', body: 'New in the Shop menu. Open it.', target: '.mega-toggle', gesture: 'click',
    gesture_label: 'Open Shop', advance: {type: 'click-target'}},
  {id: 'compare', title: 'Compare lamps', body: 'Built from the sketch, in the menu footer.', target: '.mega-compare', advance: {type: 'auto', ms: 3800}},
  {id: 'reviews', title: 'Reviews', body: 'Above the features, where the room was made.', target: '.reviews', advance: {type: 'auto', ms: 60000}},
];
