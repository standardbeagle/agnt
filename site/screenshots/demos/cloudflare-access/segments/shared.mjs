// Shared by both segments of the cloudflare-access demo. Everything here reads
// the real world: the tunnel id and hostname come from the demo's .agnt.kdl,
// the ingress port from the cloudflared process agnt started, and the allowed
// caller's credential from the runner's private headers file. The credential
// is only ever put on requests; it is never logged, rendered or returned.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const KDL_PATH = path.join(here, '..', '.agnt.kdl');
const kdl = fs.readFileSync(KDL_PATH, 'utf8');
const pick = (re, what) => {
  const m = kdl.match(re);
  if (!m) throw new Error(`.agnt.kdl: no ${what}`);
  return m[1];
};
export const TUNNEL_ID = pick(/^\s*id\s+"([0-9a-f-]{36})"/m, 'tunnel id');
export const HOSTNAME = pick(/^\s*hostname\s+"([^"]+)"/m, 'hostname');
export const TEAM = pick(/^\s*team-domain\s+"([^"]+)"/m, 'team-domain');
export const PUBLIC = `https://${HOSTNAME}/`;

// Who the Access application lets in, as fetched from Cloudflare before the
// recording (access-policy.json: rule kinds, how many emails, service token
// names; never an address). Rendered as lane rows.
const POLICY = JSON.parse(fs.readFileSync(path.join(here, '..', 'access-policy.json'), 'utf8'));
export const STAND_IN = 'agnt-demo-video';
export const policyLines = () => {
  const rows = [];
  for (const p of POLICY.policies) {
    for (const r of p.include) {
      if (r.kind === 'email') rows.push({t: 'out', s: `${r.count} email address${r.count === 1 ? '' : 'es'} · sign in with a code Cloudflare emails them (not shown)`});
      else if (r.kind === 'service token') rows.push({t: r.name === STAND_IN ? 'call' : 'out', s: `service token "${r.name}"${r.name === STAND_IN ? ' · stands in for Dana in this recording' : ''}`});
      else rows.push({t: 'out', s: r.kind});
    }
  }
  rows.sort((a, b) => (/email/.test(b.s) ? 1 : 0) - (/email/.test(a.s) ? 1 : 0));
  if (!rows.some((r) => r.s.includes(STAND_IN))) throw new Error(`access-policy.json: ${STAND_IN} is not on the allow list`);
  return [{t: 'note', s: `${POLICY.app} · ${POLICY.domain}`}, ...rows, {t: 'note', s: 'Everyone else: stopped at the sign-in.'}];
};

// The config block as the viewer should read it: no comments, no blank lines.
// Indentation is halved to fit the lane, and long quoted values (the tunnel
// UUID, the Access AUD, the credential path) keep their head and tail around
// an ellipsis; every other character is the file's own.
export const kdlLines = () => kdl.split('\n')
  .filter((l) => l.trim() && !l.trim().startsWith('//'))
  .map((l) => {
    const indent = l.match(/^\s*/)[0].length;
    const body = l.trim().replace(/"([^"]{30,})"/g, (_, v) => `"${v.slice(0, 13)}…${v.slice(-10)}"`);
    return ' '.repeat(Math.floor(indent / 4) * 2) + body;
  });

// The demo's Access service token, as request headers. Never printed.
const HEADERS_FILE = path.join(os.homedir(), '.config', 'cloudflared', 'agnt-demo-access.headers');
export const accessHeaders = () => {
  const st = fs.statSync(HEADERS_FILE);
  if (st.mode & 0o077) throw new Error(`${HEADERS_FILE} must be private to its owner (chmod 600)`);
  const h = {};
  for (const line of fs.readFileSync(HEADERS_FILE, 'utf8').split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) h[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  if (!h['CF-Access-Client-Id'] || !h['CF-Access-Client-Secret']) throw new Error(`${HEADERS_FILE}: missing the service token headers`);
  return h;
};

// agnt's tunnel ingress: the loopback port agnt pointed cloudflared at, found
// on the cloudflared command line that names THIS tunnel (the runner may run
// other tunnels).
export const ingressPort = () => {
  const lines = [];
  for (const pid of fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
    let argv;
    try { argv = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'); } catch { continue; }
    if (!argv.some((a) => /cloudflared$/.test(a))) continue;
    lines.push(argv.join(' '));
    if (!argv.includes(TUNNEL_ID)) continue;
    const i = argv.indexOf('--url');
    const m = i >= 0 && (argv[i + 1] || '').match(/^http:\/\/127\.0\.0\.1:(\d+)$/);
    if (m) return Number(m[1]);
  }
  throw new Error(`no cloudflared running tunnel ${TUNNEL_ID} with a loopback --url (${lines.length} cloudflared processes seen)`);
};

// Wait until the tunnel serves the app to the allowed caller (cloudflared
// takes a few seconds to register with Cloudflare's edge).
export const waitTunnelUp = async (timeoutMs = 90000) => {
  const t0 = Date.now();
  let last = '';
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(PUBLIC, {headers: accessHeaders(), redirect: 'manual', signal: AbortSignal.timeout(8000)});
      const body = await r.text();
      if (r.status === 200 && body.includes('Mudlark')) return;
      last = `HTTP ${r.status}`;
    } catch (e) { last = e.message; }
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error(`tunnel never served the app through ${PUBLIC} (${last})`);
};
