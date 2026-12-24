// Snapshot pixels in Node, so before/after work on any page.
//
// d.snapshot() takes a PNG screenshot over CDP. Comparing two snapshots and
// showing one back on the page used to happen inside the page (an <img> from
// a data: URL, drawn to a canvas), which a page's Content-Security-Policy can
// forbid: agnt's own design library sends `img-src 'self'`. Here the PNG is
// decoded in Node instead; the diff never touches the page, and the picture
// can go back as raw pixels painted onto a <canvas> (putImageData is not an
// image load, so img-src does not apply).
import zlib from 'node:zlib';

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// Decode an 8-bit RGB or RGBA, non-interlaced PNG (what Chromium's
// screenshots are) to {width, height, data: RGBA Buffer}. Anything else
// throws, naming what it got: a silent wrong decode would fake a diff.
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error('decodePng: not a PNG');
  let off = 8, width = 0, height = 0, depth = 0, ctype = 0, interlace = 0;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString('latin1', off + 4, off + 8);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      depth = body[8]; ctype = body[9]; interlace = body[12];
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (depth !== 8 || (ctype !== 2 && ctype !== 6) || interlace !== 0) {
    throw new Error(`decodePng: unsupported PNG (bit depth ${depth}, colour type ${ctype}, interlace ${interlace}); want 8-bit RGB/RGBA, not interlaced`);
  }
  const bpp = ctype === 6 ? 4 : 3, stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * height) throw new Error('decodePng: truncated image data');
  const out = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride), cur = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = row[i];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      else if (ft !== 0) throw new Error(`decodePng: bad filter type ${ft} on row ${y}`);
      cur[i] = v & 255;
    }
    for (let x = 0; x < width; x++) {
      const s = x * bpp, d = (y * width + x) * 4;
      out[d] = cur[s]; out[d + 1] = cur[s + 1]; out[d + 2] = cur[s + 2]; out[d + 3] = bpp === 4 ? cur[s + 3] : 255;
    }
    [prev, cur] = [cur, prev];
  }
  return {width, height, data: out};
}

const PNG_URL = 'data:image/png;base64,';
const cache = new Map();
// A snapshot data URL → decoded pixels (the last few are kept: a take
// compares the same `before` more than once).
export function snapshotPixels(url) {
  if (typeof url !== 'string' || !url.startsWith(PNG_URL)) throw new Error('snapshotPixels: want a PNG data URL from d.snapshot()');
  let px = cache.get(url);
  if (!px) {
    px = decodePng(Buffer.from(url.slice(PNG_URL.length), 'base64'));
    cache.set(url, px);
    while (cache.size > 4) cache.delete(cache.keys().next().value);
  }
  return px;
}

// Where two snapshots differ, as the in-page version measured it: sampled
// every S viewport px, a pixel differs when |dR|+|dG|+|dB| > 60. Returns
// {fraction} of samples inside `rect` (viewport px; null = all) that differ
// and the {bbox} (viewport px) of every differing sample.
export function diffPixels(a, b, rect, w, h, S = 4) {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`diffPixels: sizes differ (${a.width}x${a.height} vs ${b.width}x${b.height})`);
  const kx = a.width / w, ky = a.height / h;
  const cw = Math.ceil(w / S), ch = Math.ceil(h / S);
  const r = rect || {x: 0, y: 0, width: w, height: h};
  let n = 0, hit = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let y = 0; y < ch; y++) {
    const py = Math.min(a.height - 1, Math.floor(y * S * ky));
    for (let x = 0; x < cw; x++) {
      const px = Math.min(a.width - 1, Math.floor(x * S * kx)), k = (py * a.width + px) * 4;
      const d = Math.abs(a.data[k] - b.data[k]) + Math.abs(a.data[k + 1] - b.data[k + 1]) + Math.abs(a.data[k + 2] - b.data[k + 2]);
      const diff = d > 60;
      if (diff) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      const vx = x * S, vy = y * S;
      if (vx >= r.x && vx < r.x + r.width && vy >= r.y && vy < r.y + r.height) { n++; if (diff) hit++; }
    }
  }
  return {fraction: n ? hit / n : 0, bbox: x1 < 0 ? null : {x: x0 * S, y: y0 * S, width: (x1 - x0 + 1) * S, height: (y1 - y0 + 1) * S}};
}

// A picture the stage can draw whatever the page's CSP: {w, h, rgba} with
// the RGBA bytes base64-encoded (the stage paints them onto a canvas).
export function rawPicture(url) {
  const px = snapshotPixels(url);
  return {w: px.width, h: px.height, rgba: px.data.toString('base64')};
}
