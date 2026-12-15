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

const bike = (x, y, s, frame, dark = '#1d2320') => `<g transform="translate(${x} ${y}) scale(${s})" fill="none" stroke-linecap="round" stroke-linejoin="round">
  ${[[0, 0], [330, 0]].map(([cx, cy]) => `<g transform="translate(${cx} ${cy})"><circle r="104" stroke="${dark}" stroke-width="15"/><circle r="92" stroke="#8b918c" stroke-width="3"/>${Array.from({length: 12}, (_, i) => `<path d="M0 0L${(92 * Math.cos(i * Math.PI / 6)).toFixed(1)} ${(92 * Math.sin(i * Math.PI / 6)).toFixed(1)}" stroke="#9aa19b" stroke-width="1.6"/>`).join('')}<circle r="11" fill="${dark}"/></g>`).join('')}
  <path d="M0 0L86 -128L262 -146L146 6Z" stroke="${frame}" stroke-width="17"/><path d="M0 0L146 6L80 -152" stroke="${frame}" stroke-width="17"/><path d="M252 -186L330 0" stroke="${frame}" stroke-width="17"/>
  <path d="M42 -158L112 -162" stroke="${dark}" stroke-width="20"/><path d="M250 -188L292 -198Q330 -196 322 -160Q316 -138 292 -144" stroke="${dark}" stroke-width="13"/>
  <circle cx="146" cy="6" r="30" stroke="${dark}" stroke-width="9"/><path d="M146 6L176 52M160 56L194 50" stroke="${dark}" stroke-width="10"/><path d="M0 -14L146 -24M0 14L146 36" stroke="#59605a" stroke-width="4"/></g>`;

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
  ${bike(620, 1236, 1.75, '#e8632c')}</svg>`;
const shot = (bg, floor, color) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2400 1500"><rect width="2400" height="1500" fill="${bg}"/><ellipse cx="1200" cy="1270" rx="980" ry="70" fill="${floor}"/>${bike(700, 1010, 2.5, color)}</svg>`;

const ART = {
  hero,
  trail: shot('#dfe5d6', '#c5cfb9', '#2f6b4f'),
  city: shot('#efe0cf', '#dcc6ad', '#c9542a'),
  cargo: shot('#d7e1e6', '#b9c8d0', '#2c5d7c'),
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
