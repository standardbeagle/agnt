// Draws the four synthetic photos of the demo as SVG scenes and rasterises
// them with Playwright's Chromium. Run by hand when the art changes:
//   node art/make.mjs        (from a checkout with playwright installed)
// The committed .webp files are the source; upstream.mjs makes the oversized
// .png "camera originals" and the right-sized .webp from them with ffmpeg.
import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(process.env.PW_FROM || path.join(here, '..', '..', '..', '..', 'package.json'));

// One steel bike, side on: rear hub at 0,0 and front hub at 330,0.
const spokes = Array.from({length: 28}, (_, i) => { const a = i * Math.PI / 14, h = a + (i % 2 ? 1.1 : -1.1); return `M${(10 * Math.cos(h)).toFixed(1)} ${(10 * Math.sin(h)).toFixed(1)}L${(91 * Math.cos(a)).toFixed(1)} ${(91 * Math.sin(a)).toFixed(1)}`; }).join('');
const knobs = Array.from({length: 40}, (_, i) => { const a = i * Math.PI / 20; return `M${(100 * Math.cos(a)).toFixed(1)} ${(100 * Math.sin(a)).toFixed(1)}L${(111 * Math.cos(a)).toFixed(1)} ${(111 * Math.sin(a)).toFixed(1)}`; }).join('');
const BARS = {
  drop: 'M258 -166L290 -172Q328 -174 326 -142Q322 -116 294 -120',
  flat: 'M256 -168L268 -178L246 -184',
  swept: 'M258 -166Q272 -190 250 -196Q230 -200 206 -188',
};
const bike = (x, y, s, frame, light, {kind = 'drop', dark = '#1d2320', tan = '#a8672f', extra = ''} = {}) => {
  const tyre = {drop: 12, flat: 19, swept: 14}[kind];
  const tubes = 'M0 0L104 -116M0 0L138 16L96 -134M102 -118L264 -138M138 16L272 -112M260 -154L275 -106Q284 -62 330 0';
  return `<g transform="translate(${x} ${y}) scale(${s})" fill="none" stroke-linecap="round" stroke-linejoin="round">
  ${[0, 330].map((cx) => `<g transform="translate(${cx} 0)"><path d="${spokes}" stroke="#a9b0ab" stroke-width="1.3"/>${kind === 'flat' ? `<path d="${knobs}" stroke="${dark}" stroke-width="8" stroke-linecap="butt"/>` : ''}<circle r="101" stroke="${dark}" stroke-width="${tyre}"/><circle r="92" stroke="#c9cec9" stroke-width="5"/><circle r="9" fill="#c9cec9" stroke="${dark}" stroke-width="4"/></g>`).join('')}
  ${extra}<path d="M2 -9L138 -8M2 9L138 40" stroke="#4d544e" stroke-width="3.4"/>
  <path d="${tubes}" stroke="${frame}" stroke-width="13"/><path d="${tubes}" transform="translate(-1.5 -3)" stroke="${light}" stroke-width="3"/>
  <path d="M96 -134L88 -160" stroke="#c9cec9" stroke-width="7"/><path d="M50 -168Q58 -160 88 -164Q112 -166 126 -162" stroke="${tan}" stroke-width="13"/>
  <path d="M260 -154L256 -168" stroke="#c9cec9" stroke-width="8"/><path d="${BARS[kind]}" stroke="${kind === 'flat' ? dark : tan}" stroke-width="10"/>
  <circle cx="138" cy="16" r="25" stroke="#c9cec9" stroke-width="6"/><circle cx="138" cy="16" r="7" fill="${dark}"/><path d="M138 16L166 62M138 16L110 -30" stroke="#c9cec9" stroke-width="7"/><path d="M152 64L182 60M96 -30L124 -34" stroke="${dark}" stroke-width="9"/></g>`;
};
const guards = (c) => [0, 330].map((cx) => `<path d="M${cx - 112} 26A115 115 0 0 1 ${cx + 88} -74" stroke="${c}" stroke-width="7"/>`).join('');
const basket = '<path d="M284 -150H366L354 -96H296Z" fill="#c58a4a" stroke="#8a5a2a" stroke-width="5"/><path d="M288 -132H362M292 -114H358M304 -150L310 -96M325 -150V-96M346 -150L340 -96" stroke="#8a5a2a" stroke-width="3.4"/>';
const box = '<path d="M-104 -112H62M-66 -112L0 0L36 -112" stroke="#1d2320" stroke-width="7"/><path d="M-116 -204H40V-116H-116Z" fill="#c58a4a" stroke="#8a5a2a" stroke-width="5"/><path d="M-116 -175H40M-116 -145H40" stroke="#8a5a2a" stroke-width="3.4"/>';

const ridge = (base, amp, seed, fill) => {
  let d = `M0 1500L0 ${base}`;
  for (let i = 0; i <= 48; i++) {
    const t = i / 48;
    const y = base - amp * (0.5 * Math.sin(t * 7 + seed) + 0.3 * Math.sin(t * 17 + seed * 2.3) + 0.2 * Math.sin(t * 41 + seed * 5));
    d += `L${(t * 2400).toFixed(0)} ${y.toFixed(0)}`;
  }
  return `<path d="${d}L2400 1500Z" fill="${fill}"/>`;
};
const pines = (y0, n, seed, fill, h) => Array.from({length: n}, (_, i) => {
  const r = Math.abs(Math.sin((i + 1) * 12.9898 + seed) * 43758.5453) % 1;
  const x = (i + r * 0.7) * (2400 / n); const hh = h * (0.6 + r * 0.7); const y = y0 + r * 40;
  return `<path d="M${x} ${y - hh}L${x + hh * 0.2} ${y}L${x - hh * 0.2} ${y}Z" fill="${fill}"/>`;
}).join('');

const hero = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2400 1500"><defs>
  <linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f5d73"/><stop offset=".42" stop-color="#e59a63"/><stop offset=".62" stop-color="#ffd9a0"/></linearGradient>
  <radialGradient id="sun"><stop offset="0" stop-color="#fff6dd"/><stop offset=".35" stop-color="#ffe3a8" stop-opacity=".8"/><stop offset="1" stop-color="#ffd08a" stop-opacity="0"/></radialGradient>
  <linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b4a35"/><stop offset="1" stop-color="#1c261d"/></linearGradient></defs>
  <rect width="2400" height="1500" fill="url(#s)"/><circle cx="1640" cy="620" r="420" fill="url(#sun)"/><circle cx="1640" cy="620" r="86" fill="#fff3d2"/>
  ${ridge(760, 190, 1.2, '#c08a6f')}${ridge(850, 170, 3.1, '#8d6d66')}${ridge(950, 130, 5.4, '#55594f')}${pines(1080, 70, 2, '#37463a', 150)}${ridge(1080, 60, 2.2, '#37463a')}
  ${pines(1230, 34, 7, '#26332a', 250)}<path d="M0 1240Q700 1150 1300 1230T2400 1190V1500H0Z" fill="url(#g)"/>
  <path d="M900 1500Q1180 1330 1500 1280T2400 1225L2400 1262Q1800 1300 1560 1360T1300 1500Z" fill="#b98a5c"/>
  <ellipse cx="990" cy="1424" rx="560" ry="24" fill="#10170f" opacity=".55"/>${bike(700, 1232, 1.8, '#e8632c', '#ffb07c')}</svg>`;
const shot = (bg, floor, ...b) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2400 1500"><rect width="2400" height="1500" fill="${bg}"/><ellipse cx="1200" cy="1330" rx="1010" ry="52" fill="${floor}"/>${bike(700, 1010, 3, ...b)}</svg>`;

const ART = {
  hero,
  trail: shot('#b9d8ae', '#93b987', '#1f6b45', '#6fb389', {kind: 'flat'}),
  city: shot('#f8c6a4', '#dd9f77', '#c8321f', '#f58a6c', {kind: 'swept', extra: guards('#c8321f') + basket}),
  cargo: shot('#aed0e6', '#85adc7', '#1c5489', '#77abd6', {kind: 'swept', extra: guards('#1c5489') + box}),
};
const {chromium} = require('playwright-core');
const b = await chromium.launch(process.env.CHROME ? {executablePath: process.env.CHROME, args: ['--no-sandbox']} : {});
for (const [name, svg] of Object.entries(ART)) {
  const p = await b.newPage({viewport: {width: 2400, height: 1500}});
  await p.setContent(`<style>body{margin:0}svg{display:block;width:2400px}</style>${svg}`);
  const uri = await p.screenshot({type: 'png'});
  const out = await p.evaluate(async (b64) => {
    const i = new Image(); i.src = 'data:image/png;base64,' + b64; await i.decode();
    const c = Object.assign(document.createElement('canvas'), {width: 2400, height: 1500}); c.getContext('2d').drawImage(i, 0, 0);
    return c.toDataURL('image/webp', 0.86).split(',')[1];
  }, uri.toString('base64'));
  fs.writeFileSync(path.join(here, name + '.webp'), Buffer.from(out, 'base64'));
  await p.close();
}
await b.close();
