// Staging app for the cloudflare-access demo. It renders what the request
// told it about how it arrived — scheme and host from the proxy's forwarded
// headers, and whether Cloudflare Access vouched for the caller — so the
// camera can show that a tunnelled request reaches the app as https at the
// public hostname. It never echoes the Access token itself.
// Loopback only, fixed port so the .agnt.kdl proxy target is stable.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const PORT = 8031;
const fontDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fonts');
const FONTS = new Set(['/fonts/dela-gothic-one.woff2', '/fonts/outfit.woff2']);

const page = (req) => {
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const who = req.headers['cf-access-authenticated-user-email'];
  const viaAccess = !!req.headers['cf-access-jwt-assertion'];
  const row = (k, v, ok) => `<tr><th>${k}</th><td class="${ok ? 'ok' : ''}">${v}</td></tr>`;
  const reeds = [14, 38, 66, 96, 890, 934, 962, 1010, 1046, 1098, 1130, 1178, 1204, 1246].map((x, i) => {
    const h = 96 + ((i * 53) % 84), lean = ((i * 37) % 26) - 13;
    return `<path d="M${x} 330q${lean / 3} ${-h / 2} ${lean} ${-h}" stroke="#00302f" stroke-width="4" fill="none"/><path d="M${x + lean} ${330 - h}l${lean / 4} -34" stroke="#00302f" stroke-width="13" stroke-linecap="round"/>`;
  }).join('');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Mudlark Weekender, staging build</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  @font-face { font-family:'Dela Gothic One'; src:url('/fonts/dela-gothic-one.woff2') format('woff2'); font-display:block; }
  @font-face { font-family:'Outfit'; src:url('/fonts/outfit.woff2') format('woff2'); font-weight:100 900; font-display:block; }
  :root { --coral:#ff7a5c; --sun:#ffd84a; --bog:#00302f; --teal:#007a72; --foam:#eafff4; --ok:#006b3c; }
  * { margin:0; box-sizing:border-box; }
  body { position:relative; min-height:100vh; overflow-x:hidden; font:500 17px/1.35 'Outfit',sans-serif; background:var(--coral); color:var(--bog); }
  .marsh { position:absolute; z-index:-1; inset:0; width:100%; height:100%; }
  main { max-width:1040px; min-height:100vh; margin:0 auto; padding:0 24px; display:grid; grid-template-columns:minmax(0,1fr) 432px; gap:36px; align-items:start; }
  .poster { padding-top:40px; }
  .staging { display:inline-block; background:var(--bog); color:var(--sun); font-weight:600; font-size:17px; padding:5px 12px 6px; }
  h1 { font:400 116px/.86 'Dela Gothic One',sans-serif; letter-spacing:-.045em; margin:16px 0 0 -7px; }
  .when { font-size:23px; font-weight:600; margin:18px 0 18px; }
  .acts { list-style:none; padding:0; }
  .acts b { display:block; font:400 34px/1.12 'Dela Gothic One',sans-serif; letter-spacing:-.025em; }
  .acts li { margin-bottom:12px; font-size:18px; font-weight:600; }

  /* The laminate: what the gate knows about whoever is looking at this page. */
  .pass { position:relative; margin-top:78px; }
  .pass::before { content:''; position:absolute; left:50%; bottom:calc(100% - 26px); width:34px; height:110px; margin-left:-17px; background:repeating-linear-gradient(var(--teal) 0 26px, var(--sun) 26px 34px); }
  .pass::after { content:''; position:absolute; left:50%; top:16px; width:70px; height:14px; margin-left:-35px; border-radius:7px; background:var(--bog); }
  .panel { background:var(--foam); border-radius:20px; padding:42px 24px 4px; }
  .gate { font:400 38px/1 'Dela Gothic One',sans-serif; letter-spacing:-.03em; margin:0 -24px 6px; padding:14px 24px 17px; background:${viaAccess ? 'var(--teal)' : 'var(--sun)'}; color:${viaAccess ? '#fff' : 'var(--bog)'}; }
  table { width:100%; border-collapse:collapse; font-size:17px; }
  th, td { text-align:left; vertical-align:top; padding:11px 0; border-bottom:2px solid rgba(0,48,47,.16); }
  tr:last-child th, tr:last-child td { border-bottom:0; }
  th { font-weight:500; width:42%; padding-right:10px; white-space:nowrap; }
  td { font-weight:700; }
  td.ok { color:var(--ok); }
  tr:first-child th, tr:first-child td { padding:15px 0 16px; line-height:1.25; }
  tr:first-child td { font-size:21px; }
  @media (max-width: 860px) {
    main { grid-template-columns:minmax(0,1fr) 368px; gap:20px; }
    h1 { font-size:82px; } .when { font-size:19px; } .acts b { font-size:25px; } .acts li { font-size:16px; }
    .gate { font-size:33px; } table { font-size:16px; } tr:first-child td { font-size:18px; }
  }
  @media (max-width: 660px) { main { grid-template-columns:1fr; gap:0; padding-bottom:40px; } .pass { margin-top:60px; } }
</style></head><body>
<svg class="marsh" viewBox="0 0 1280 653" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
  <circle cx="880" cy="470" r="345" fill="#ffd84a"/>
  <path d="M0 536c150-34 260 14 420 0s250-40 430-12 280 26 430-6v135H0Z" fill="#33b3a0"/>
  <path d="M0 590c190-30 330 22 520 4s330-30 760 2v57H0Z" fill="#007a72"/>
  <path d="M300 566h170M640 556h230M520 622h260M130 632h150M930 610h170" stroke="#eafff4" stroke-width="5" stroke-linecap="round"/>
  <g transform="translate(0 323)">${reeds}</g>
</svg>
<main>
  <section class="poster">
    <p class="staging">Mudlark staging build</p>
    <h1>Mud<br>lark</h1>
    <p class="when">Weekender, 2 to 4 July, Saltfleet Marsh</p>
    <ul class="acts">
      <li><b>Paper Admirals</b>Friday, with Ines Okoro and Slow Lorry</li>
      <li><b>Velvet Ferry</b>Saturday, with Tall Pauline and Night Bakery</li>
    </ul>
  </section>
  <section class="pass"><div class="panel">
    <p class="gate">${viaAccess ? 'On the list' : 'Crew only'}</p>
    <table>
    ${row('Cloudflare Access', viaAccess ? 'verified at the edge and the origin' : 'not present (local)', viaAccess)}
    ${row('Access identity', who || (viaAccess ? 'service token' : 'none'), viaAccess)}
    ${row('Reached at', `${proto}://${host}`, proto === 'https')}
    ${row('X-Forwarded-Proto', proto, proto === 'https')}
  </table></div></section>
</main></body></html>`;
};

http.createServer((req, res) => {
  const {pathname} = new URL(req.url, 'http://x');
  if (FONTS.has(pathname)) { res.writeHead(200, {'Content-Type': 'font/woff2'}); res.end(fs.readFileSync(path.join(fontDir, path.basename(pathname)))); return; }
  if (pathname !== '/') { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
  res.end(page(req));
}).listen(PORT, '127.0.0.1', () => console.log(`access upstream on http://127.0.0.1:${PORT}/`));
