// Draws the three chart extracts on the berth cards:
//   node app/art/make.mjs        (needs playwright; writes art/<berth>.png at 2x)
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const INK = '#16323f', LAND = '#f4e6bf', SHALLOW = '#a9d3e3', MID = '#d5eaf2', NOTE = '#a3195b';
const pontoon = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${INK}"/>`;
const mark = (x, y) => `<circle cx="${x}" cy="${y}" r="13" fill="none" stroke="${NOTE}" stroke-width="3"/><circle cx="${x}" cy="${y}" r="4" fill="${NOTE}"/>`;
const depth = (x, y, m, d) => `<text x="${x}" y="${y}">${m}<tspan dy="5" font-size="11">${d}</tspan></text>`;
const chart = (land, mid, extra, m, depths) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 390 124" width="390" height="124">
<rect width="390" height="124" fill="#fff"/><path d="${mid}" fill="${MID}"/><path d="${land.shallow}" fill="${SHALLOW}"/>
<path d="${land.shore}" fill="${LAND}" stroke="${INK}" stroke-width="2"/>${extra}
<g font-family="Barlow" font-weight="500" font-size="16" fill="${INK}">${depths.map((d) => depth(...d)).join('')}</g>${mark(...m)}</svg>`;

const charts = {
  'inner-basin-6': chart(
    {shore: 'M-5 -5H395V30L330 34L322 78L250 82L244 40L120 36L112 92L-5 100Z', shallow: 'M-5 -5H395V60L346 62L338 100L232 106L226 62L140 60L132 112L-5 122Z'},
    'M-5 -5H395V92L360 96L350 124H-5Z', [148, 172, 196].map((x) => pontoon(x, 36, 4, 34)).join('') + pontoon(120, 36, 124, 5),
    [184, 58], [[150, 98, 1, 9], [196, 100, 2, 2], [366, 84, 2, 6], [300, 116, 3, 1]]),
  'north-quay-14': chart(
    {shore: 'M-5 -5H395V26C340 34 300 22 250 30L236 30L232 40H70L64 30C40 34 20 48 -5 50Z', shallow: 'M-5 -5H395V46C340 56 300 48 244 60L60 62C38 64 18 76 -5 80Z'},
    'M-5 -5H395V74C330 88 280 84 230 92C160 102 70 96 -5 108Z', pontoon(78, 58, 150, 5) + [96, 126, 156, 186, 216].map((x) => pontoon(x, 40, 3, 20)).join(''),
    [171, 72], [[40, 94, 2, 4], [112, 90, 2, 8], [236, 82, 2, 6], [300, 110, 4, 3], [350, 72, 3, 1], [186, 116, 5, 2]]),
  'customs-steps-2': chart(
    {shore: 'M-5 -5H210L206 36L226 40L222 88L160 92L150 129H-5Z', shallow: 'M-5 -5H238L236 28L256 34L250 108L190 112L184 129H-5Z'},
    'M-5 -5H300C290 30 310 60 292 90C286 104 270 112 266 129H-5Z', pontoon(222, 40, 5, 48) + [48, 56, 64, 72].map((y) => pontoon(227, y, 7, 2)).join(''),
    [247, 62], [[262, 26, 2, 0], [270, 96, 2, 7], [330, 50, 4, 6], [352, 108, 5, 8], [300, 76, 3, 4]]),
};
const font = fs.readFileSync(path.join(here, '..', 'barlow-500.woff2')).toString('base64');
const b = await chromium.launch(), p = await b.newPage({viewport: {width: 390, height: 124}, deviceScaleFactor: 2});
for (const [id, svg] of Object.entries(charts)) {
  await p.setContent(`<style>@font-face{font-family:Barlow;font-weight:500;src:url(data:font/woff2;base64,${font})}body{margin:0}svg{display:block}</style>${svg}`);
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({path: path.join(here, `${id}.png`)});
}
await b.close();
