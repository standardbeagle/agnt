// Fold One lamp renderer: a small perspective projector on canvas 2D.
// The lamp is built from real 3D parts (base disc, two arm cylinders, three
// joints, a shade of revolution) posed in the x-y plane, orbited about Y and
// projected; the light is a colour-temperature cone with a pool on the desk.
// Every config change eases toward its target (finish, temperature, arm length
// and the shade profile itself morph), so the configurator feels physical.
// ?t=<seconds> freezes time for stills; prefers-reduced-motion holds one pose.
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const FROZEN = new URLSearchParams(location.search).get('t');

// Colour temperature (K) → [r,g,b], after Tanner Helland's fit.
export function kelvinRGB(k) {
  const t = k / 100;
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))));
}
const hexRGB = (h) => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const shade = (c, f) => c.map((v) => Math.max(0, Math.min(255, v * f)));
const css = (c, a = 1) => `rgba(${c.map(Math.round).join(',')},${a})`;
const lerp = (a, b, t) => a + (b - a) * t;

// Shade profiles: radius along the axis, t = 0 (joint) .. 1 (mouth).
const RINGS = 9;
const PROFILES = {
  dome: Array.from({length: RINGS}, (_, i) => { const t = i / (RINGS - 1); return 18 + 52 * Math.pow(Math.sin((t * Math.PI) / 2), 0.7); }),
  cone: Array.from({length: RINGS}, (_, i) => 14 + 50 * (i / (RINGS - 1))),
  drum: Array.from({length: RINGS}, (_, i) => (i === 0 ? 30 : 46)),
};
const SHADE_LEN = {dome: 78, cone: 96, drum: 84};
const ARM = {short: 150, long: 196};

export function createLamp(canvas, opts = {}) {
  const g = canvas.getContext('2d');
  const target = {finish: [43, 42, 40], metal: [58, 56, 53], kelvin: 2700, arm: ARM.short, profile: PROFILES.dome, len: SHADE_LEN.dome};
  const cur = JSON.parse(JSON.stringify(target));
  const view = {yaw: opts.yaw ?? -0.55, drag: 0, cx: opts.cx ?? 0.5, cy: opts.cy ?? 0.82, scale: opts.scale ?? 1, glow: opts.glow ?? 1};
  let raf = 0, t0 = performance.now(), last = t0;

  function set(c) {
    if (c.finish) { target.finish = hexRGB(c.finish.hex); target.metal = hexRGB(c.finish.metal); }
    if (c.kelvin) target.kelvin = c.kelvin;
    if (c.arm) target.arm = ARM[c.arm];
    if (c.shade) { target.profile = PROFILES[c.shade]; target.len = SHADE_LEN[c.shade]; }
    if (REDUCED || FROZEN) Object.assign(cur, JSON.parse(JSON.stringify(target)));
    if (REDUCED || FROZEN) draw(FROZEN ? +FROZEN : 0);
  }

  function step(dt) {
    const k = 1 - Math.pow(0.0015, dt);
    cur.finish = mix(cur.finish, target.finish, k); cur.metal = mix(cur.metal, target.metal, k);
    cur.kelvin = lerp(cur.kelvin, target.kelvin, k); cur.arm = lerp(cur.arm, target.arm, k); cur.len = lerp(cur.len, target.len, k);
    cur.profile = cur.profile.map((r, i) => lerp(r, target.profile[i], k));
  }

  function draw(time) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return;
    if (canvas.width !== Math.round(W * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);

    const S = Math.min(W, H) / 640 * view.scale;
    const breathe = REDUCED ? 0 : Math.sin(time * 0.55);
    const yaw = view.yaw + view.drag + (REDUCED ? 0 : 0.32 * Math.sin(time * 0.21));
    const pitch = 0.24;
    const D = 1400;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const ox = W * view.cx, oy = H * view.cy;
    const P = ([x, y, z]) => {
      const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
      const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
      const f = D / (D + z2);
      return [ox + x1 * f * S, oy - y2 * f * S, f, z2];
    };

    // Pose (lamp space, y up, arms in the x-y plane).
    const a1 = (-24 + 3 * breathe) * Math.PI / 180;                 // lower arm leans back
    const a2 = (64 + 5 * Math.sin(time * 0.55 + 1.1) * (REDUCED ? 0 : 1)) * Math.PI / 180;
    const a3 = (163 + 3 * breathe) * Math.PI / 180;                 // shade axis, from vertical
    const j0 = [0, 22, 0];
    const j1 = [j0[0] + Math.sin(a1) * cur.arm, j0[1] + Math.cos(a1) * cur.arm, 0];
    const j2 = [j1[0] + Math.sin(a2) * cur.arm * 0.96, j1[1] + Math.cos(a2) * cur.arm * 0.96, 0];
    const ax = [Math.sin(a3), Math.cos(a3), 0];
    const mouth = [j2[0] + ax[0] * cur.len, j2[1] + ax[1] * cur.len, 0];
    const tHit = mouth[1] / -ax[1];
    const hit = [mouth[0] + ax[0] * tHit, 0, 0];
    const light = kelvinRGB(cur.kelvin);
    const fin = cur.finish, met = cur.metal;

    // --- ambient warmth behind the lamp
    const amb = P([hit[0] * 0.6, 160, 0]);
    let gr = g.createRadialGradient(amb[0], amb[1], 0, amb[0], amb[1], 760 * S);
    gr.addColorStop(0, css(light, 0.16 * view.glow)); gr.addColorStop(1, css(light, 0));
    g.fillStyle = gr; g.fillRect(0, 0, W, H);

    // --- desk plane: a soft ellipse of light where the cone lands
    const ellipseOnDesk = (c, r) => {
      const pc = P(c), px = P([c[0] + r, 0, 0]), pz = P([c[0], 0, c[2] + r]), pz2 = P([c[0], 0, c[2] - r]), px2 = P([c[0] - r, 0, 0]);
      return {x: pc[0], y: pc[1], rx: Math.max(Math.hypot(px[0] - pc[0], px[1] - pc[1]), Math.hypot(pz[0] - pc[0], pz[1] - pc[1])), ry: Math.abs(pz[1] - pz2[1]) / 2 + Math.abs(px[1] - px2[1]) / 2 + 2};
    };
    const pool = ellipseOnDesk(hit, 230);
    g.save(); g.globalCompositeOperation = 'lighter';
    g.translate(pool.x, pool.y); g.scale(1, Math.max(0.16, pool.ry / pool.rx));
    gr = g.createRadialGradient(0, 0, 0, 0, 0, pool.rx);
    gr.addColorStop(0, css(light, 0.55 * view.glow)); gr.addColorStop(0.45, css(light, 0.2 * view.glow)); gr.addColorStop(1, css(light, 0));
    g.fillStyle = gr; g.beginPath(); g.arc(0, 0, pool.rx, 0, 7); g.fill(); g.restore();

    // --- contact shadow of the base
    const sh = ellipseOnDesk([0, 0, 0], 110);
    g.save(); g.translate(sh.x, sh.y + 4 * S); g.scale(1, Math.max(0.18, sh.ry / sh.rx));
    gr = g.createRadialGradient(0, 0, 0, 0, 0, sh.rx); gr.addColorStop(0, 'rgba(0,0,0,.55)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(0, 0, sh.rx, 0, 7); g.fill(); g.restore();

    // --- light cone (behind the shade, additive)
    const ring = (c, axis, r, n = 28) => {
      // circle of radius r around `axis` through `c`
      const up = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const u = [axis[1] * up[2] - axis[2] * up[1], axis[2] * up[0] - axis[0] * up[2], axis[0] * up[1] - axis[1] * up[0]];
      const ul = Math.hypot(...u); u[0] /= ul; u[1] /= ul; u[2] /= ul;
      const v = [axis[1] * u[2] - axis[2] * u[1], axis[2] * u[0] - axis[0] * u[2], axis[0] * u[1] - axis[1] * u[0]];
      return Array.from({length: n}, (_, i) => { const a = (i / n) * Math.PI * 2, ca = Math.cos(a) * r, sa = Math.sin(a) * r; return P([c[0] + u[0] * ca + v[0] * sa, c[1] + u[1] * ca + v[1] * sa, c[2] + u[2] * ca + v[2] * sa]); });
    };
    const hull = (pts) => {
      const p = pts.map((q) => [q[0], q[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
      const lo = [], hi = [];
      for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
      for (const q of p.slice().reverse()) { while (hi.length >= 2 && cr(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
      return lo.slice(0, -1).concat(hi.slice(0, -1));
    };
    const poly = (pts) => { g.beginPath(); pts.forEach((q, i) => (i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]))); g.closePath(); };
    const mouthR = cur.profile[RINGS - 1];
    const coneHull = hull([...ring(mouth, ax, mouthR * 0.92), ...ring(hit, [0, 1, 0], 200, 36)]);
    const pm = P(mouth), ph = P(hit);
    g.save(); g.globalCompositeOperation = 'lighter';
    gr = g.createLinearGradient(pm[0], pm[1], ph[0], ph[1]);
    gr.addColorStop(0, css(light, 0.34 * view.glow)); gr.addColorStop(0.6, css(light, 0.08 * view.glow)); gr.addColorStop(1, css(light, 0));
    g.fillStyle = gr; poly(coneHull); g.fill(); g.restore();

    // --- base disc
    const baseTop = ring([0, 18, 0], [0, 1, 0], 78, 48), baseBot = ring([0, 0, 0], [0, 1, 0], 82, 48);
    const bodyHull = hull([...baseTop, ...baseBot]);
    const bt = P([0, 18, 0]);
    gr = g.createLinearGradient(bt[0] - 90 * S, 0, bt[0] + 90 * S, 0);
    gr.addColorStop(0, css(shade(met, 0.45))); gr.addColorStop(0.42, css(shade(met, 1.25))); gr.addColorStop(1, css(shade(met, 0.35)));
    g.fillStyle = gr; poly(bodyHull); g.fill();
    gr = g.createLinearGradient(bt[0] - 80 * S, bt[1] - 20 * S, bt[0] + 80 * S, bt[1] + 20 * S);
    gr.addColorStop(0, css(shade(fin, 1.35))); gr.addColorStop(0.5, css(fin)); gr.addColorStop(1, css(shade(fin, 0.6)));
    g.fillStyle = gr; poly(baseTop); g.fill();
    g.strokeStyle = css(mix(shade(fin, 1.6), light, 0.4), 0.55); g.lineWidth = 1.2 * S; poly(baseTop); g.stroke();

    // --- arms + joints (cylinders as shaded thick strokes)
    const cylinder = (a, b, r, col) => {
      const A = P(a), B = P(b);
      const dx = B[0] - A[0], dy = B[1] - A[1], len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
      const w = r * S * (A[2] + B[2]);
      const mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2;
      const grd = g.createLinearGradient(mx - nx * w / 2, my - ny * w / 2, mx + nx * w / 2, my + ny * w / 2);
      grd.addColorStop(0, css(shade(col, 0.35))); grd.addColorStop(0.3, css(shade(col, 1.45))); grd.addColorStop(0.55, css(col)); grd.addColorStop(1, css(shade(col, 0.3)));
      g.strokeStyle = grd; g.lineWidth = w; g.lineCap = 'round';
      g.beginPath(); g.moveTo(A[0], A[1]); g.lineTo(B[0], B[1]); g.stroke();
    };
    const joint = (p, r) => {
      const q = P(p), R = r * S * q[2];
      const grd = g.createRadialGradient(q[0] - R * 0.35, q[1] - R * 0.4, R * 0.1, q[0], q[1], R);
      grd.addColorStop(0, css(mix(shade(met, 1.8), light, 0.25))); grd.addColorStop(0.5, css(met)); grd.addColorStop(1, css(shade(met, 0.35)));
      g.fillStyle = grd; g.beginPath(); g.arc(q[0], q[1], R, 0, 7); g.fill();
    };
    cylinder([0, 10, 0], j0, 9, met);
    cylinder(j0, j1, 7.5, fin); joint(j0, 13);
    cylinder(j1, j2, 6.5, fin); joint(j1, 12);

    // --- shade of revolution: hull of its rings, lit from inside at the mouth
    const rings = cur.profile.map((r, i) => {
      const t = i / (RINGS - 1);
      return ring([j2[0] + ax[0] * cur.len * t, j2[1] + ax[1] * cur.len * t, 0], ax, r, 32);
    });
    const shellHull = hull(rings.flat());
    const p2 = P(j2);
    const nx = -(pm[1] - p2[1]), ny = pm[0] - p2[0], nl = Math.hypot(nx, ny) || 1;
    const sw = mouthR * S;
    gr = g.createLinearGradient(p2[0] - nx / nl * sw, p2[1] - ny / nl * sw, p2[0] + nx / nl * sw, p2[1] + ny / nl * sw);
    gr.addColorStop(0, css(shade(fin, 0.32))); gr.addColorStop(0.32, css(shade(fin, 1.5))); gr.addColorStop(0.6, css(fin)); gr.addColorStop(1, css(shade(fin, 0.28)));
    // glow spilling from under the shade first, so the shell occludes it
    g.save(); g.globalCompositeOperation = 'lighter';
    let mg = g.createRadialGradient(pm[0], pm[1], 0, pm[0], pm[1], mouthR * 1.9 * S);
    mg.addColorStop(0, css(mix(light, [255, 255, 255], 0.5), 0.9 * view.glow)); mg.addColorStop(0.3, css(light, 0.42 * view.glow)); mg.addColorStop(1, css(light, 0));
    g.fillStyle = mg; g.beginPath(); g.arc(pm[0], pm[1], mouthR * 1.9 * S, 0, 7); g.fill();
    g.restore();
    g.fillStyle = gr; poly(shellHull); g.fill();
    // the lip nearest the camera catches the light
    const rim = rings[RINGS - 1], zc = pm[3];
    g.save(); g.globalCompositeOperation = 'lighter';
    g.strokeStyle = css(mix(light, [255, 255, 255], 0.3), 0.85 * view.glow); g.lineWidth = 2.4 * S; g.lineCap = 'round';
    g.beginPath();
    rim.forEach((q, i) => { const n = rim[(i + 1) % rim.length]; if (q[3] < zc + 2 && n[3] < zc + 2) { g.moveTo(q[0], q[1]); g.lineTo(n[0], n[1]); } });
    g.stroke(); g.restore();
    joint(j2, 10);
  }

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    step(dt); draw((now - t0) / 1000);
    raf = requestAnimationFrame(frame);
  }
  // Drag to orbit.
  if (opts.interactive) {
    let sx = null, base = 0;
    canvas.addEventListener('pointerdown', (e) => { sx = e.clientX; base = view.drag; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointermove', (e) => { if (sx !== null) { view.drag = base + (e.clientX - sx) / 160; if (REDUCED || FROZEN) draw(FROZEN ? +FROZEN : 0); } });
    canvas.addEventListener('pointerup', () => { sx = null; });
  }
  if (REDUCED || FROZEN) { Object.assign(cur, JSON.parse(JSON.stringify(target))); draw(FROZEN ? +FROZEN : 0); window.addEventListener('resize', () => draw(FROZEN ? +FROZEN : 0)); }
  else raf = requestAnimationFrame(frame);
  return {set, view, destroy: () => cancelAnimationFrame(raf)};
}
