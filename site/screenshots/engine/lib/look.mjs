// The look of everything a film adds around the app: cards, labels, stamps,
// the lane, the wipe, the caption band. One device runs through all of it, the
// selection frame: four corners that close on the thing agnt is looking at.
// stage.mjs is serialized into the page and cannot import, so installLook()
// hands it these values as an argument.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const LOOK = Object.freeze({
  mint: '#d8f3e3',      // card ground, text on pine
  pine: '#0b3b2e',      // text on mint, plates
  deep: '#06251c',      // caption band, lane
  lit: '#155744',       // the lane's current step
  slate: '#3a444b',     // Before: neither good nor bad yet
  moss: '#8db8a4',      // quiet text on pine
  fern: '#3d6b59',      // quiet text on mint
  mark: '#ff5c1a',      // agnt's own corners: the frame, the cursor, the prompt
  display: "'Bricolage Grotesque','Noto Sans','Segoe UI',sans-serif",
  ui: "'Instrument Sans','Noto Sans','Segoe UI',sans-serif",
  mono: "'JetBrains Mono','DejaVu Sans Mono',monospace",
  // Each tone: `fill`/`ink` for a solid tag, `lit` for text on pine.
  tones: {
    bad: {fill: '#cf2a10', ink: '#ffffff', lit: '#ffb4a3'},
    warn: {fill: '#ffc42e', ink: '#241a00', lit: '#ffcf5c'},
    good: {fill: '#0a7a4a', ink: '#ffffff', lit: '#74e6a6'},
    info: {fill: '#0b3b2e', ink: '#d8f3e3', lit: '#d8f3e3'},
  },
});

// The mark: a selection frame with an eye in it. `size` in px.
export const markSVG = (size, color) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" stroke="${color}" stroke-width="4.4" stroke-linecap="square" aria-hidden="true">` +
  '<path d="M3 10V3h7M22 3h7v7M29 22v7h-7M10 29H3v-7"/>' +
  `<circle cx="16" cy="16" r="5.2" fill="${color}" stroke="none"/></svg>`;

// Render machines carry only a few system fonts, so the engine brings its own
// (engine/fonts, all under the SIL Open Font License) and points fontconfig at
// them. Chromium and ffmpeg's caption renderer both read it, and no page's
// content policy can refuse a system font. A FONTCONFIG_FILE already set wins.
export const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fonts');
export const fontsConf = (dir = FONT_DIR, cache = path.join(os.tmpdir(), 'agnt-demo-fontcache')) => `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
  <dir>${dir}</dir>
  <cachedir>${cache}</cachedir>
</fontconfig>
`;
export const useEngineFonts = (env = process.env) => {
  if (env.FONTCONFIG_FILE || process.platform !== 'linux') return env.FONTCONFIG_FILE || null;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agnt-demo-fonts-')), 'fonts.conf');
  fs.writeFileSync(file, fontsConf());
  env.FONTCONFIG_FILE = file;
  process.on('exit', () => { try { fs.rmSync(path.dirname(file), {recursive: true, force: true}); } catch { /* temp dir already gone */ } });
  return file;
};
