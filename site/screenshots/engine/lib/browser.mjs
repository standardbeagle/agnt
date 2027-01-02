// Browser segment driver: runs a demo's browser scene against the REAL agnt
// stack (upstream + daemon proxy injecting the bundle) and records it with
// Playwright. Extracts the reusable plumbing from record-live.mjs and adds a
// scripted agent: instead of a human/live agent answering SYNC_DIR markers,
// the segment script fires agent replies itself through the daemon socket
// (PROXY TOAST) — deterministic, CI-regenerable.
//
// A browser segment is an .mjs module in the demo dir exporting:
//   export default async function run(d) { ... }
// where `d` is the driver below. Marks are written to <out>.json for
// keep-range splicing at assembly.
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {toast as daemonToast, proxyStart, proxyStop, ping, reconcileProject, chaosAddRule, chaosClear, chaosEnable, exec as daemonExec,
  walkthrough as daemonWalkthrough} from './daemon.mjs';
import {startAgentSession} from './agent-session.mjs';
import {engineLaunch, raiseHint, readyWaits, waitForURL, writeJSON} from './util.mjs';
import {DEFAULT_STOP_GRACE_MS, childGroups, closeBrowser, installTeardown, launchTracked, onSignalCleanup, spawnGroup, stopTracked,
  trackNewGroups} from './procs.mjs';
import {shiftMarks, trimTakeHead} from './browser-marks.mjs';
import {buildScreencastTake, dropOtherForm, filmClock, filmTimePage, slowAnimations, slowClock, startScreencast, takeFile, writeFrameList} from './screencast.mjs';
import {snapshotPixels, diffPixels, rawPicture} from './pngpix.mjs';
import {LOOK} from './look.mjs';
import {applyZoom, quietIndicator, cameraFor, compareLayout, glidePath, installStage, installZoom, productChrome,
  rectInside, uncamera, unionRect, wipeDividerX, wipeSplitFor} from './stage.mjs';
import {SAY_BREATH_MS} from './narration.mjs';

// Generous liveness ceiling for the event-based injection settle. This is NOT a
// latency SLO — it is the "the bundle never came up at all" backstop. On an idle
// machine the gate resolves in well under this; under CPU load it waits exactly
// as long as the real signal takes, instead of the old fixed +1200ms floor.

// Injection-readiness predicates: the ACTUAL runtime signals the recorder gates
// on, replacing the old fixed 1200ms settle. Each keys on (a) the frame's
// subsystem object being mounted AND (b) the websocket transport being OPEN
// (window.__devtool_core.isConnected()). Per lessons-ssh-transport.md #2: gate
// on the transport actually being live, not on an object merely existing or a
// timer firing earlier than the connection completes.
//
// These are drift-free across the two execution contexts: Playwright serializes
// the function source into the page (where `win` is undefined, so it reads the
// in-page `window`), while the unit test passes a fake window as `win`. One
// source, verified in Node, correct in the browser.
export function chromeInjectionReady(win) {
  win = win || (typeof window !== 'undefined' ? window : null);
  return !!(win && win.__devtool && win.__devtool.indicator &&
    win.__devtool_core && typeof win.__devtool_core.isConnected === 'function' &&
    win.__devtool_core.isConnected());
}
export function contentInjectionReady(win) {
  win = win || (typeof window !== 'undefined' ? window : null);
  return !!(win && win.__devtool && win.__devtool.toast &&
    win.__devtool_core && typeof win.__devtool_core.isConnected === 'function' &&
    win.__devtool_core.isConnected());
}

// Walkthrough step/panel predicates. Same dual-context shape as the injection
// predicates above: Playwright serializes them into the chrome shell (where
// `win` is undefined, so they read the in-page `window`), the unit test passes a
// fake window. The walkthrough host lives in the chrome frame — walkthrough.js
// installs __devtool_walkthrough_host there; content frames only forward.
export function walkthroughAtStep(idx, win) {
  win = win || (typeof window !== 'undefined' ? window : null);
  const h = win && win.__devtool_walkthrough_host;
  if (!h || typeof h.status !== 'function') return false;
  const st = h.status();
  return !!st && st.running === true && st.stepIndex === idx;
}
export function walkthroughPanelVisible(win) {
  win = win || (typeof window !== 'undefined' ? window : null);
  if (!win) return false;
  const root = (typeof win.__devtoolGetMountRoot === 'function') ? win.__devtoolGetMountRoot() : win.document;
  const el = (root && typeof root.querySelector === 'function') ? root.querySelector('#__wt_panel') : null;
  return !!el && (el.textContent || '').trim() !== '';
}

// Poll interval for waits in a child frame. Playwright's default polls on
// requestAnimationFrame, and Chromium stops animation frames in a cross-origin
// frame that is off screen (a split's preloaded side app), so such a wait
// never fires. The top page is the recorded page and always renders, so it
// keeps animation-frame polling (and its marks keep their timing).
export const FRAME_POLL_MS = 100;

// waitForFunction in `frame`, polling on animation frames in the top page and
// every FRAME_POLL_MS in a child frame. An explicit `polling` wins.
export function waitInFrame(frame, fn, arg, opts = {}) {
  const top = !frame.parentFrame();
  const polling = opts.polling ?? (top ? 'raf' : FRAME_POLL_MS);
  return frame.waitForFunction(fn, arg, {...opts, polling});
}

export class BrowserDriver {
  constructor(pg, cf, mark, env, {sayDurs = {}, uiZoom = 1, quiet = false, frameName = '__devtool_content_frame', waits = readyWaits(),
    slow = 1, clock = null} = {}) {
    this.waits = waits;          // readiness waits (setup.*Ms; see READY_WAIT_DEFAULTS)
    // capture.slow: the take runs `slow` times slower than film time. The
    // page's waits are already stretched (filmTimePage), so d.sleep(ms) and
    // every choreography duration stay FILM ms; d.now() is film ms since the
    // take's t0, for a script's own elapsed-time arithmetic.
    this.slow = slow;
    this._clock = clock || filmClock(Date.now(), slow);
    this.frameName = frameName;  // the app's iframe name, or 'top' (see contentFrame)
    this.topContent = frameName === 'top';
    this.quiet = quiet;     // hide indicator noise (exec micro-toast, output preview)
    this.page = pg;
    this.cf = cf;           // () => content frame (inside the proxy chrome)
    this.mark = mark;       // (name) => timestamped mark for keep-ranges
    this.env = env;         // demo env (PROXY_URL, PROXY_ID, UPSTREAM_URL, ...)
    this.viewport = pg.viewportSize();
    this.sayDurs = sayDurs; // narration line id → spoken seconds (pre-synthesized)
    this.uiZoom = uiZoom;
    this.cam = {s: 1, tx: 0, ty: 0};
    this.pointer = {x: this.viewport.width * 0.62, y: this.viewport.height * 0.58};
    this.laneState = {w: 0, side: 'left', mode: null};   // mode: 'reflow' | 'scale' | 'cover'
  }

  // --- marks: sound, beats, holds -------------------------------------------
  // A sound effect at this moment of the take ('click'|'whoosh'|'chime'|'thud'|
  // 'pop'|'tick'|'scratch'), placed on the final timeline at assembly. offsetMs places
  // it later than now (e.g. when a counter lands).
  sfx(name, {offsetMs = 0} = {}) { this.mark('sfx:' + name, offsetMs); }
  // A picture beat a narration line can wait for: `"beat": "<name>"` on the
  // line makes the pacing lint flag a caption that starts before it.
  beat(name) { this.mark('beat:' + name); }
  // An intentional still: hold the take `ms` and excuse that span from the
  // dead-air lint (e.g. letting a result read).
  async hold(reason, ms) { this.mark('hold:' + reason, 0, {durMs: ms}); await this.sleep(ms); }

  // The part of the frame the app owns (viewport px), and the part of page
  // space the app's picture occupies there.
  pane() {
    const {w, side} = this.laneState;
    const {width: W, height: H} = this.viewport;
    if (!w) return {x: 0, y: 0, width: W, height: H};
    return side === 'right' ? {x: 0, y: 0, width: W - w, height: H} : {x: w, y: 0, width: W - w, height: H};
  }
  bounds() {
    const {mode} = this.laneState;
    return mode === 'reflow' || mode === 'scale' ? this.pane() : {x: 0, y: 0, ...this.viewport};
  }
  _camFor(rect, opts = {}) {
    return cameraFor(rect, this.viewport, {...opts, pane: this.pane(), bounds: this.bounds()});
  }
  async _applyCam(cam, ms, easing) {
    await this.page.evaluate(([s, tx, ty, t, e]) => window.__agntStage.camera(s, tx, ty, t, e), [cam.s, cam.tx, cam.ty, ms, easing || null]);
    this.cam = cam;
    this._camEnd = Date.now() + ms;
  }
  // A move started with {wait: false} is still running while the script goes
  // on. Measuring an element mid-move against where the camera will end gives
  // a wrong place. So a quick move is waited out, and in a slow drift (a push)
  // the element is measured against where the camera is right now.
  async _measured(target, opts) {
    const left = (this._camEnd || 0) - Date.now();
    if (left > 0 && left <= 1000) await this.page.waitForTimeout(left + 34); // and two frames
    const b = await this.box(target, opts);
    const cam = left > 1000 ? await this.page.evaluate(() => window.__agntStage.liveCam()) : this.cam;
    return {b, cam};
  }

  // --- narration ------------------------------------------------------------
  // Speak narration line `id` here: drop a `say:<id>` mark (assembly anchors the
  // voice to it) and hold the take for the line plus a breath. With
  // {wait:false} it returns the hold as a promise so the script can act while
  // the line plays: `const vo = d.say('n2', {wait:false}); ...; await vo;`.
  say(id, {wait = true, breathMs = SAY_BREATH_MS} = {}) {
    if (!(id in this.sayDurs)) throw new Error(`d.say('${id}'): no such narration line in demo.json`);
    this.mark('say:' + id);
    const hold = this.page.waitForTimeout(Math.round(this.sayDurs[id] * 1000 + breathMs));
    // A take that throws closes the page under a line still playing. That must
    // not crash the process and hide the take's own error; whoever awaits the
    // line still gets the rejection.
    hold.catch(() => {});
    return wait ? hold : Promise.resolve(hold);
  }

  // --- stage: cursor + camera ------------------------------------------------
  async stage() {
    await this.page.evaluate(installStage, {z: this.uiZoom, look: LOOK});
    if (this.frameName !== '__devtool_content_frame') await this.page.evaluate((n) => { window.__agntStage.frameName = n; }, this.frameName);
    if (this.uiZoom !== 1) await this.page.evaluate(applyZoom, this.uiZoom);
    if (this.quiet) await this.page.evaluate(quietIndicator);
  }

  // Navigate the top page and bring the stage (zoom, cursor) back up.
  async goto(url, opts = {}) {
    await this.page.goto(url, {waitUntil: 'load', timeout: this.waits.pageLoadMs, ...opts});
    await waitInFrame(this.page.mainFrame(), chromeInjectionReady, undefined, {timeout: this.waits.injectReadyMs});
    await this.stage();
  }

  // Wait for fn(arg) to hold in a frame (default: the content frame), polling
  // in a way that works in off-screen frames too (see waitInFrame). frame: a
  // Playwright Frame, 'content' or 'chrome'.
  waitFor(fn, arg, {frame = 'content', ...opts} = {}) {
    const fr = frame === 'chrome' ? this.page.mainFrame() : frame === 'content' ? this.cf() : frame;
    return waitInFrame(fr, fn, arg, opts);
  }

  // Glide the visible cursor (and the real mouse) to viewport point (x, y),
  // or to the centre of a target (anything boxOf takes): d.moveTo(locator).
  async moveTo(x, y, opts = {}) {
    if (typeof x !== 'number') {
      if (y && typeof y === 'object') opts = y;
      const b = await this.boxOf(x, opts);
      // at: where in the target to point, as fractions of its box ([.5, .5] is the
      // middle); a corner keeps the pointer off a button's label.
      const [fx, fy] = opts?.at || [0.5, 0.5];
      ({x, y} = {x: b.x + b.width * fx, y: b.y + b.height * fy});
    }
    const {ms = 650} = opts || {};
    await this.stage();
    const steps = Math.max(1, Math.round(ms / 16));
    for (const pt of glidePath(this.pointer, {x, y}, steps)) {
      await this.page.mouse.move(pt.x, pt.y);
      await this.page.evaluate(([a, b]) => window.__agntStage.move(a, b), [pt.x, pt.y]);
      await this.page.waitForTimeout(ms / steps / 2);
    }
    this.pointer = {x, y};
  }

  async hideCursor() { await this.stage(); await this.page.evaluate(() => window.__agntStage.hide()); }

  // Where a target is on the recorded frame, in frame (viewport) px: the
  // space d.moveTo, d.drag, page.mouse and every stagecraft call use. A
  // target is a Playwright Locator (any frame), a CSS selector (content frame
  // by default; {frame:'chrome'} for the top page), or a literal
  // {x, y, width, height} (returned as is).
  //
  // Under uiZoom the top page carries CSS zoom, and Playwright reports a box
  // inside a child frame without it (a 1.5x stage: 2/3 of the true position),
  // while top-page boxes come back right. So a child-frame box is scaled by
  // uiZoom here; a probe that clicks at locator.boundingBox() itself lands in
  // the wrong place. Use d.boxOf (or d.click) instead.
  async boxOf(target, {frame = 'content'} = {}) {
    if (target && typeof target === 'object' && 'width' in target && 'x' in target) return target;
    const sel = typeof target === 'string';
    const fr = sel ? (frame === 'chrome' ? this.page.mainFrame() : this.cf()) : null;
    const loc = sel ? fr.locator(target).first() : target;
    // A page that redraws a list replaces its elements, and one replaced between
    // being found and being measured has no box: look once more.
    const b = await loc.boundingBox() || await loc.boundingBox();
    if (!b) throw new Error(`d.boxOf: ${sel ? target : 'locator'} is not visible`);
    let z = 1;
    if (this.uiZoom !== 1) {
      // Which frame the element is in: a selector knows; a Locator is asked
      // (it may come from the top page, the content frame, a side frame or a
      // frameLocator chain).
      const inTop = sel ? !fr.parentFrame() : await loc.evaluate(() => window === window.top);
      z = inTop ? 1 : this.uiZoom;
    }
    return {x: b.x * z, y: b.y * z, width: b.width * z, height: b.height * z};
  }
  // The name every stagecraft call has always used internally.
  box(target, opts) { return this.boxOf(target, opts); }

  // Make sure a target is on camera before the cursor goes to it. A content
  // target outside the app pane makes the camera pan to it (keeping the
  // current zoom) or pull back; a chrome target (agnt's own UI, outside the
  // camera) must already sit in the pane. Throws when it cannot be shown,
  // so a take never clicks something the viewer cannot see.
  async onCamera(target, opts = {}) {
    let b = await this.box(target, opts);
    const pane = this.pane();
    if (rectInside(b, pane, 2)) return b;
    if (opts.frame !== 'chrome') {
      const rect = uncamera(b, this.cam);
      const cam = this._camFor(rect, {scale: this.cam.s, pad: 40});
      await this._applyCam(cam, opts.camMs ?? 600);
      await this.sleep(opts.camMs ?? 600);
      b = await this.box(target, opts);
      if (!rectInside(b, pane, 0) && this.cam.s > 1) { await this.unfocus({ms: 600}); b = await this.box(target, opts); }
    }
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    if (cx < pane.x || cx > pane.x + pane.width || cy < pane.y || cy > pane.y + pane.height) {
      throw new Error(`d.click: ${typeof target === 'string' ? target : 'target'} is off camera ` +
        `(centre ${Math.round(cx)},${Math.round(cy)}; app pane ${JSON.stringify(pane)})`);
    }
    return b;
  }

  // Glide to a target's centre and click it, with a press ring and a click
  // sound. The target is brought on camera first (see onCamera); {follow:true}
  // pushes the camera in on it before the click and stays there.
  async click(target, opts = {}) {
    if (opts.follow) await this.focus(target, {scale: opts.scale ?? 1.5, ms: opts.camMs ?? 700, frame: opts.frame});
    const b = await this.onCamera(target, opts);
    const x = b.x + b.width / 2 + (opts.dx || 0), y = b.y + b.height / 2 + (opts.dy || 0);
    await this.moveTo(x, y, opts);
    await this.page.evaluate(() => window.__agntStage.press());
    if (opts.sfx !== false) this.sfx('click');
    await this.page.mouse.down(); await this.page.waitForTimeout(70); await this.page.mouse.up();
    await this.page.waitForTimeout(opts.after ?? 250);
  }

  // Click a field and type into it at a human, legible pace.
  async type(target, text, {delay = 38, ...opts} = {}) {
    await this.click(target, opts);
    await this.page.keyboard.type(text, {delay});
  }

  // Drag with the visible cursor along a list of viewport points; a point may
  // also be a target (its centre, through boxOf).
  async drag(points, {ms = 900, frame} = {}) {
    if (!points.length) return;
    points = await Promise.all(points.map(async (p) => {
      if (p && typeof p.x === 'number' && typeof p.y === 'number' && !('width' in p)) return p;
      const b = await this.boxOf(p, {frame});
      return {x: b.x + b.width / 2, y: b.y + b.height / 2};
    }));
    await this.moveTo(points[0].x, points[0].y, {ms: 450});
    await this.page.mouse.down();
    const per = ms / Math.max(1, points.length - 1);
    for (let i = 1; i < points.length; i++) await this.moveTo(points[i].x, points[i].y, {ms: per});
    await this.page.mouse.up();
  }

  // Push the camera in on a target (Locator / selector / rect). Scale fits the
  // target with padding unless {scale} is given; capped so text never goes
  // soft. The target is measured un-zoomed, so focus→focus pans directly.
  async focus(target, {scale, pad = 56, ms = 900, frame, wait = true} = {}) {
    await this.stage();
    const {b: raw, cam} = await this._measured(target, {frame});
    const rect = frame === 'chrome' ? raw : uncamera(raw, cam);
    await this._applyCam(this._camFor(rect, {scale, pad}), ms);
    if (wait) await this.page.waitForTimeout(ms);
  }

  // Frame several things at once — e.g. the element being edited and the
  // design panel that docked beside it — so the next interaction happens on
  // camera. targets: selectors / Locators / rects, or {target, frame}.
  // Chrome-frame targets (agnt's own UI) do not move with the camera; they
  // are checked to be inside the app pane instead.
  async frame(targets, {pad = 48, scale, ms = 900, max = 2.2, wait = true} = {}) {
    await this.stage();
    const rects = [];
    for (const t of [].concat(targets)) {
      const spec = t && typeof t === 'object' && 'target' in t ? t : {target: t};
      const {b, cam} = await this._measured(spec.target, {frame: spec.frame});
      if (spec.frame === 'chrome') {
        if (!rectInside(b, this.pane(), 0)) console.warn(`  d.frame: chrome target ${spec.target} sits outside the app pane`);
        continue;
      }
      rects.push(uncamera(b, cam));
    }
    const u = unionRect(rects);
    if (!u) return;
    await this._applyCam(this._camFor(u, {scale, pad, max}), ms);
    if (wait) await this.page.waitForTimeout(ms);
  }

  // Hook helper: start the take already moving. Sets the camera to `from`
  // (default: the whole app pane) at once, then eases in on `target` over a
  // long, gentle `ms` while the script carries on (await the returned promise
  // to wait). Use it on the first beat so no opening frame is still.
  async push(target, {from, scale, pad = 64, ms = 2600, frame, wait = false} = {}) {
    await this.stage();
    const start = from ? this._camFor(uncamera(await this.box(from, {frame}), this.cam)) : this._camFor(this.bounds(), {pad: 0, min: 1});
    await this._applyCam(start, 0);
    await this.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const rect = uncamera(await this.box(target, {frame}), this.cam);
    await this._applyCam(this._camFor(rect, {scale, pad}), ms, 'cubic-bezier(.3,0,.2,1)');
    const done = this.sleep(ms);
    return wait ? done : Promise.resolve(done);
  }

  // Outline a target with a coloured box and a tag ('bad'|'warn'|'good'|'info').
  // Pinned inside the camera, so it rides along with focus/unfocus.
  // {only:true} clears the previous labels first (one callout at a time).
  // {spot:true} dims the page around the target instead of outlining it.
  // {outline:false} shows the tag alone: a box round a button reads as a focus
  // ring, which is wrong when the film is about focus rings.
  async label(target, text, {tone = 'bad', frame, only = false, side = 'top', spot = false, outline = true} = {}) {
    await this.stage();
    const {b, cam} = await this._measured(target, {frame}), pane = this.pane();
    // Big elements may run past the pane; one narrower than half of it that is
    // cut at a side shows half a word, so the take's log says which.
    if (b.width < pane.width / 2 && (b.x < pane.x - 2 || b.x + b.width > pane.x + pane.width + 2)) {
      console.log(`  warn: "${text}" labels ${typeof target === 'string' ? target : 'a box'}, which is cut at the side of the picture`);
    }
    const r = uncamera(b, cam);
    const shown = await this.page.evaluate(([rr, t, tn, o, sd, sp, ol]) => window.__agntStage.label(rr, t, tn, o, sd, sp, ol), [r, text, tone, only, side, spot, outline]);
    // A tag cut by the frame edge means its element is out of view: the film
    // would point at something nobody can see.
    if (shown < 0.9) throw new Error(`label "${text}" on ${typeof target === 'string' ? target : 'a box'} is ${Math.round(shown * 100)}% in view: scroll or move the camera to its element first`);
  }
  async clearLabels() { await this.stage(); await this.page.evaluate(() => window.__agntStage.clearLabels()); }

  // A verdict card ('bad'|'good'|'warn'|'info'), screen-space.
  //   mode 'modal' (default): centred over a dimmed frame; holdMs sleeps then
  //     removes it.
  //   mode 'stamp': a compact card over the live, undimmed page, in the app
  //     pane at `at` ('top' | 'middle' | 'bottom'; keep it off the controls);
  //     it leaves by itself after holdMs (default 2200) while the script
  //     carries on.
  // A bad verdict thuds, a good one chimes.
  async badge(big, sub = '', {tone = 'info', holdMs, mode = 'modal', at = 'top', sfx = true} = {}) {
    await this.stage();
    const stampHold = mode === 'stamp' ? (holdMs ?? 2200) : 0;
    await this.page.evaluate(([b, s, t, m, h, a]) => window.__agntStage.badge(b, s, t, m, h, a), [big, sub, tone, mode, stampHold, at]);
    if (sfx) this.sfx(tone === 'bad' ? 'thud' : tone === 'good' ? 'chime' : 'pop');
    if (holdMs && mode !== 'stamp') { await this.sleep(holdMs); await this.unbadge(); }
  }
  async unbadge() { await this.stage(); await this.page.evaluate(() => window.__agntStage.unbadge()); await this.sleep(380); }

  // The agent's side of the story as a terminal panel: the tool calls it makes
  // and what comes back. lines: [{t:'call'|'out'|'ok'|'err'|'warn'|'note', s}].
  async hud(lines, opts = {}) {
    await this.stage();
    this._hudOpts = {...(this._hudOpts || {}), ...opts};
    const {title = 'Claude · via agnt', pos = 'bottom-left', maxLines = 5, dim = true, size = 1} = this._hudOpts;
    if (/\bagents?\b/i.test(title) && !this._titleWarned) {
      this._titleWarned = true;
      console.warn(`  hud title "${title}": the AI is "your coding assistant" / "AI assistant", not "agent" (the voice says agnt as "agent")`);
    }
    this._hud = lines;
    // The lane folds earlier steps itself, so it needs their calls: only the
    // newest step is held to maxLines, and it keeps its call.
    let shown = lines.slice(-maxLines);
    if (pos === 'lane' && dim) {
      const at = Math.max(0, lines.findLastIndex((l) => l.t === 'call' || l.t === 'user'));
      const step = lines.slice(at);
      shown = [...lines.slice(0, at), ...(step.length > maxLines ? [step[0], ...step.slice(1 - maxLines)] : step)];
    }
    await this.page.evaluate(([tt, l, p, dm, sz]) => window.__agntStage.hud(tt, l, p, dm, sz), [title, shown, pos, dim, size]);
  }
  // A terminal docked at the foot of the lane, in the lane's type scale: real
  // process output (e.g. `agnt monitor`) shown line by line. height is
  // viewport px. termLine keeps the first (prompt) line plus the newest ones.
  async term(title, {height = 330} = {}) {
    await this.stage();
    await this.page.evaluate(([t, h]) => window.__agntStage.term(t, h), [title, height]);
  }
  termLine(text, {tone, id, keep = 4} = {}) {
    return this.page.evaluate(([t, tn, i, k]) => window.__agntStage.termLine(t, tn, i, k), [text, tone || null, id || null, keep]);
  }
  termMark(id, text, {tone = 'bad'} = {}) {
    return this.page.evaluate(([i, t, tn]) => window.__agntStage.termMark(i, t, tn), [id, text, tone]);
  }
  async unterm() { await this.page.evaluate(() => window.__agntStage.unterm()); }
  async hudAppend(line) { await this.hud([...(this._hud || []), line]); }
  async unhud() { await this.stage(); this._hud = []; await this.page.evaluate(() => window.__agntStage.unhud()); }

  // A persistent status pill, top-left (e.g. a live score).
  async pill(text, {tone = 'info'} = {}) {
    await this.stage();
    await this.page.evaluate(([t, tn]) => window.__agntStage.pill(t, tn), [text, tone]);
  }

  // A live metric in the pill that counts up/down to `value` from the last one.
  // `text` carries a {n} placeholder, e.g. 'Design score  {n}/100'.
  // The colour changes only when the count lands; a good landing chimes.
  async score(text, value, {tone = 'info', ms = 600, sfx = true} = {}) {
    await this.stage();
    const from = this._score;
    this._score = value;
    await this.page.evaluate(([t, tn, num]) => window.__agntStage.pill(t, tn, num), [text, tone, {from, to: value, ms}]);
    if (sfx && tone === 'good' && from !== value) this.sfx('chime', {offsetMs: typeof from === 'number' ? ms : 0});
  }
  async unpill() { await this.stage(); await this.page.evaluate(() => window.__agntStage.unpill()); }

  // Grab the current viewport as a PNG data URL (a CDP screenshot) with the
  // stage overlays and transient product chrome (toasts, the exec
  // micro-toast) hidden — for a before/after later in the take.
  // {indicator:true} hides agnt's indicator too. Diffs are computed in Node
  // (lib/pngpix.mjs), so they work under any page CSP.
  async snapshot({indicator = false} = {}) {
    await this.stage();
    const ids = ['__agnt_stage_cursor', '__agnt_stage_lane', '__agnt_stage_hud', '__agnt_stage_term', '__agnt_stage_pill', '__agnt_stage_labels', '__agnt_stage_badge'];
    const frames = [this.page.mainFrame()];
    try { const c = this.cf(); if (c !== frames[0]) frames.push(c); } catch { /* raw page */ }
    await this.page.evaluate((xs) => xs.forEach((id) => { const e = document.getElementById(id); if (e) e.style.visibility = 'hidden'; }), ids);
    for (const f of frames) await f.evaluate(productChrome, [true, indicator]).catch(() => {});
    const buf = await this.page.screenshot({type: 'png'});
    for (const f of frames) await f.evaluate(productChrome, [false, indicator]).catch(() => {});
    await this.page.evaluate((xs) => xs.forEach((id) => { const e = document.getElementById(id); if (e) e.style.visibility = ''; }), ids);
    return 'data:image/png;base64,' + buf.toString('base64');
  }

  // Where two snapshots differ: {fraction} inside `rect` (viewport px) and
  // the {bbox} of every changed pixel. Computed in Node from the PNGs, never
  // in the page (a page CSP such as img-src 'self' cannot break it).
  async diff(a, b, rect = null) {
    return diffPixels(snapshotPixels(a), snapshotPixels(b), rect, this.viewport.width, this.viewport.height);
  }

  // A snapshot as the stage should draw it: the data URL when this page may
  // load data: images, else raw pixels the stage paints onto a canvas (a
  // page CSP like the design library's img-src 'self' blocks the URL).
  async _picture(url) {
    if (!url) return url;
    const ok = await this.page.evaluate(() => new Promise((res) => {
      const i = new Image();
      i.onload = () => res(true); i.onerror = () => res(false);
      i.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    }));
    return ok ? url : rawPicture(url);
  }

  // Resolve a wipe/compare subject: a target (selector / Locator / rect) →
  // its viewport box; 'auto' or nothing → the box of what changed.
  async _subject(subject, before, after, opts = {}) {
    if (subject && subject !== 'auto') {
      const rect = await this.box(subject, opts);
      const {fraction} = await this.diff(before, after, rect);
      return {rect, fraction};
    }
    const {bbox} = await this.diff(before, after, null);
    return {rect: bbox, fraction: bbox ? 1 : 0};
  }

  // Full-frame two-up before/after: two tiles filling the frame, each showing
  // the subject as large as it fits (default: the region that changed, with
  // room around it). `after` defaults to a fresh snapshot.
  async compare(before, after, {labels = ['BEFORE', 'AFTER'], subject = 'auto', pad = 80, frame, crop = false, columns = []} = {}) {
    const a = after || await this.snapshot();
    const {rect} = await this._subject(subject, before, a, {frame});
    const r = rect ? {x: rect.x - pad, y: rect.y - pad, width: rect.width + 2 * pad, height: rect.height + 2 * pad} : null;
    const L = compareLayout(this.viewport, r, {crop: crop && !!r});
    const [pb, pa] = [await this._picture(before), await this._picture(a)];
    await this.page.evaluate(([b, aa, lb, la, LL, cs]) => window.__agntStage.compare(b, aa, lb, la, LL, cs), [pb, pa, labels[0], labels[1], L, columns]);
    this.sfx('whoosh');
  }
  // Light one of compare's `columns` in both tiles; null lights them all.
  async compareLight(n) { await this.page.evaluate((i) => window.__agntStage.compareLight(i), n); }

  // Full-frame before/after wipe in reading order: BEFORE (the snapshot) left
  // of the divider, AFTER (the live page) right of it. The divider travels
  // from the right edge (all BEFORE) to the left (all AFTER).
  //   wipe(before, {to: .5})   reveal up to a split and hold there
  //   wipe(null, {})           finish from wherever the last wipe stopped
  // The hold point is placed on what changed: on `subject` when given (a
  // selector / Locator / rect), otherwise on the bounding box of the pixels
  // that differ, and the take throws if the divider would not cross it or if
  // nothing changed at all. Labels clear as the wipe completes.
  async wipe(before, {labels = ['BEFORE', 'AFTER'], labelsAt = 'bottom', ms = 1800, hold = 0, from, to = 1, subject, frame, assert = true} = {}) {
    await this.stage();
    // Divider geometry is relative to the app pane (the wipe leaves a lane live).
    const pn = await this.pane();
    const W = pn.width;
    const rel = (r) => r && {...r, x: r.x - pn.x};
    if (before) {
      if (assert) {
        const after = await this.snapshot();
        const sub = await this._subject(subject, before, after, {frame});
        const fraction = sub.fraction, rect = rel(sub.rect);
        if (!rect || fraction < 0.002) {
          throw new Error(`d.wipe: before and after are identical${subject && subject !== 'auto' ? ' inside ' + subject : ''} — nothing for the wipe to show`);
        }
        if (to < 1) {
          const x = wipeDividerX(to, W);
          if (subject || x < rect.x || x > rect.x + rect.width) {
            const p = wipeSplitFor(rect, W);
            if (Math.abs(p - to) > 0.01) console.log(`  wipe: hold moved ${to.toFixed(2)} → ${p.toFixed(2)} so the divider crosses the change`);
            to = p;
          }
          const x2 = wipeDividerX(to, W);
          if (x2 < rect.x - 1 || x2 > rect.x + rect.width + 1) throw new Error(`d.wipe: divider x=${Math.round(x2)} misses the change ${JSON.stringify(rect)}`);
        }
      }
      from = from ?? 0;
    } else {
      from = from ?? this._wipeP ?? 0;
      if (this._wipeP !== undefined) from = this._wipeP;
    }
    this._wipeP = to < 1 ? to : undefined;
    this.sfx('whoosh');
    const pic = await this._picture(before);
    // A fresh wipe holds on Before long enough to be read as the start.
    const lead = before && from === 0 ? 300 : 0;
    await this.page.evaluate(([b, l1, l2, t, f, tt, at, ld]) => window.__agntStage.wipe(b, l1, l2, t, f, tt, at, ld),
      [pic, labels[0], labels[1], ms, from, to, labelsAt, lead]);
    await this.sleep(lead + ms + hold + (to >= 1 ? 280 : 0));
    // On a busy machine the page's last frames come later than that.
    if (to >= 1) await this.page.locator('#__agnt_stage_compare').waitFor({state: 'detached'});
  }

  async uncompare() { await this.stage(); await this.page.evaluate(() => window.__agntStage.uncompare()); }

  // Split screen: give the agent lane `w` viewport px (0 closes it). Use with
  // d.hud(lines, {pos:'lane'}).
  //   side   'left' (default) | 'right'
  //   fit    'reflow' — the app narrows into the remaining width; when the app
  //          then overflows sideways (it would be clipped) the lane switches
  //          to 'scale' on its own: the app keeps its full layout, scaled to
  //          fit the pane. Pass fit to force one.
  //   reflow:false — for modes that own the iframe (responsive mode): the
  //          lane covers its side of the frame without touching the app.
  // agnt's indicator moves clear of a left lane instead of hiding, so its
  // receipts stay visible. Opening and closing whooshes.
  // Closing the lane (w = 0) also takes down what is drawn in it: a lane log
  // (d.hud with pos:'lane') and the lane terminal (d.term). A HUD at another
  // position stays.
  // With "contentFrame": "top" there is no iframe to narrow, so the lane
  // covers its side (as reflow:false does) and the camera frames the rest.
  async lane(w, {ms = 700, reflow = true, side = 'left', fit} = {}) {
    await this.stage();
    if (w) this.sfx('whoosh');
    if (!w) await this._closeLaneLog();
    if (reflow && this.topContent) {
      if (w && fit && !this._topLaneWarned) {
        this._topLaneWarned = true;
        console.warn(`  d.lane: fit '${fit}' needs an app iframe; with contentFrame "top" the lane covers its side`);
      }
      reflow = false;
    }
    if (!reflow) {
      await this.page.evaluate(([ww, sd, t]) => { const s = window.__agntStage; s.laneW = ww; s.laneSide = sd; s.clearButton(ww, sd, t); }, [w, side, ms]);
      this.laneState = {w, side, mode: w ? 'cover' : null};
      return;
    }
    await this.page.evaluate(([ww, t, sd, ft]) => window.__agntStage.lane(ww, t, sd, ft), [w, ms, side, fit || 'reflow']);
    this.laneState = {w, side, mode: w ? (fit || 'reflow') : null};
    // Closing restores the iframe's own style after the transition; give the
    // reflowed app a moment to repaint before anything snapshots it.
    await this.sleep(ms + (w ? 60 : 450));
    if (w && !fit) {
      let over = 0;
      try { over = await this.cf().evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); } catch { /* raw page */ }
      if (over > 2) {
        console.log(`  lane: the app overflows ${over}px at the narrowed width; scaling it to fit instead`);
        await this.page.evaluate(([ww, t, sd]) => window.__agntStage.lane(ww, t, sd, 'scale'), [w, 350, side]);
        this.laneState.mode = 'scale';
        await this.sleep(400);
      }
    }
  }

  async _closeLaneLog() {
    if (this._hudOpts?.pos === 'lane' && this._hud?.length) await this.unhud();
    await this.page.evaluate(() => window.__agntStage.unterm());
  }

  // Pull the camera back to the full page.
  async unfocus({ms = 800, wait = true} = {}) {
    await this.stage();
    await this._applyCam({s: 1, tx: 0, ty: 0}, ms);
    if (wait) await this.page.waitForTimeout(ms);
  }

  // Toast rendered by the page's own injected bundle (narration-style beats).
  toast(message, type = 'info', duration = 4200) {
    return this.page.evaluate((t) => window.__devtool.toast.show(t), {message, type, duration});
  }

  // The scripted agent speaks: a real PROXY TOAST over the daemon socket,
  // indistinguishable on screen from a live agent's reply.
  agentToast(message, type = 'info', duration = 4200, title = 'agent') {
    return daemonToast(this.env.PROXY_ID, {message, type, title, duration}, this.env.AGNT_SOCKET);
  }

  // Chaos engineering on this demo's proxy (real CHAOS daemon commands).
  chaosAddRule(rule) { return chaosAddRule(this.env.PROXY_ID, rule, this.env.AGNT_SOCKET); }
  chaosClear() { return chaosClear(this.env.PROXY_ID, this.env.AGNT_SOCKET); }
  chaosEnable() { return chaosEnable(this.env.PROXY_ID, this.env.AGNT_SOCKET); }

  // The scripted agent acts: real PROXY EXEC in the content frame — the same
  // path MCP proxy exec/navigate take.
  agentExec(code) { return daemonExec(this.env.PROXY_ID, code, this.env.AGNT_SOCKET); }

  // Drive the walkthrough overlay from inside a recorded segment — the same
  // scripted tour a coding agent runs through the `walkthrough` MCP tool, over
  // the same PROXY EXEC wire path (see daemon.mjs walkthrough()). A `step:<n>`
  // mark lands at every real step transition, so keep-ranges and narration
  // anchors reference tour steps instead of hand-timed offsets.
  //
  //   await d.walkthrough(steps)                  // inline steps array
  //   await d.walkthrough({id, title, steps})     // full script object
  //   await d.walkthrough('already-loaded-id')    // previously loaded script
  //
  // opts: {id, title, mode: 'auto'|'manual', timeout}
  async walkthrough(stepsOrRef, opts = {}) {
    let script;
    let scriptId;
    if (Array.isArray(stepsOrRef)) {
      script = {id: opts.id || 'demo-tour', title: opts.title || '', steps: stepsOrRef};
    } else if (typeof stepsOrRef === 'string') {
      scriptId = stepsOrRef;
    } else if (stepsOrRef && Array.isArray(stepsOrRef.steps)) {
      script = stepsOrRef;
    } else {
      throw new Error('d.walkthrough: expected a steps array, a {id,title,steps} script, or a loaded script id');
    }
    await daemonWalkthrough(this.env.PROXY_ID, 'start',
      {script, scriptId, mode: opts.mode || 'auto'}, this.env.AGNT_SOCKET);
    await this.walkthroughStep(1, opts);
    return this;
  }

  // Wait for the overlay to actually be on step n (1-based) and mark it. The
  // wait is on the real in-page state, never a sleep, so the mark carries the
  // transition's true time.
  async walkthroughStep(n, {timeout = 30000} = {}) {
    await waitInFrame(this.page.mainFrame(), walkthroughAtStep, n - 1, {timeout});
    await waitInFrame(this.page.mainFrame(), walkthroughPanelVisible, undefined, {timeout});
    this.mark('step:' + n);
    return this;
  }

  // Manual advance (same verb path). Pass the expected step number to wait for
  // the transition and mark it.
  async walkthroughNext(n, opts) {
    await daemonWalkthrough(this.env.PROXY_ID, 'next', {}, this.env.AGNT_SOCKET);
    if (n) await this.walkthroughStep(n, opts);
    return this;
  }

  walkthroughStatus() { return daemonWalkthrough(this.env.PROXY_ID, 'status', {}, this.env.AGNT_SOCKET); }
  walkthroughStop() { return daemonWalkthrough(this.env.PROXY_ID, 'stop', {}, this.env.AGNT_SOCKET); }

  sleep(ms) { return this.page.waitForTimeout(ms); }
  // Film ms since the take started (use instead of Date.now() arithmetic,
  // which runs on the wall clock and so `slow` times fast in a slowed take).
  now() { return this._clock(); }
}

// Bring up the live stack per demo setup config. Returns {stop()}.
// The upstream runs in its own process group; stop() (and a signal, and a
// dead engine: see lib/procs.mjs) stops the whole group leader-first, so the
// upstream's own children (hosts, dev servers) never outlive the render.
// `setup.stopGraceMs` (default 10000) is how long the upstream gets to exit
// on SIGTERM before what is left of its group is killed.
export const setupLiveStack = async (demoDir, setup, env) => {
  installTeardown();
  const waits = readyWaits(setup);
  const children = [];
  const configProxies = [];
  const stopProxies = async () => {
    for (const id of configProxies) {
      try { await proxyStop(id, env.AGNT_SOCKET); } catch { /* already gone */ }
    }
    if (setup.proxy && setup.proxy.stop !== false && env.PROXY_ID) {
      try { await proxyStop(env.PROXY_ID, env.AGNT_SOCKET); } catch { /* already gone */ }
    }
  };
  // On a signal the proxies stop before the engine exits (the groups are
  // stopped by the signal handler itself).
  const unregister = onSignalCleanup(stopProxies);
  const stop = async () => {
    unregister();
    await stopProxies();
    await Promise.all(children.map((c) => c.stop()));
  };

  try {
    return await bringUp();
  } catch (e) {
    await stop();
    throw e;
  }

  async function bringUp() {
  if (setup.upstream) {
    // The upstream listens where waitFor points (PORT), so demos sharing one
    // upstream script can record side by side on distinct ports.
    const port = setup.waitFor ? new URL(setup.waitFor).port : '';
    children.push(spawnGroup('node', [path.resolve(demoDir, setup.upstream)], {
      tag: 'upstream', env: port ? {PORT: port} : undefined, graceMs: setup.stopGraceMs ?? DEFAULT_STOP_GRACE_MS,
    }));
    await waitForURL(setup.waitFor, waits.upstreamReadyMs, 'upstreamReadyMs');
  }

  if (setup.agntConfig) {
    // The demo dir's own .agnt.kdl, so the recording exercises config-only
    // proxy blocks (named tunnels, tailnet binds). Stopped on teardown so a
    // public tunnel never outlives the recording.
    await ping(env.AGNT_SOCKET).catch(() => {
      throw new Error('agnt daemon socket not reachable — start the daemon first (agnt daemon start)');
    });
    const plan = await reconcileProject(demoDir, env.AGNT_SOCKET, waits.reconcileMs).catch((e) => {
      throw new Error(`${e.message} (gave up ${raiseHint('reconcileMs', waits.reconcileMs)})`);
    });
    configProxies.push(...(plan.start_proxies || []), ...(plan.restart_proxies || []));
    console.log('  .agnt.kdl proxies:', configProxies.join(', ') || '(none started)');
  }

  if (setup.proxy) {
    await ping(env.AGNT_SOCKET).catch(() => {
      throw new Error('agnt daemon socket not reachable — start the daemon first (agnt daemon start)');
    });
    const res = await proxyStart({id: setup.proxy.id, target: setup.proxy.target, port: setup.proxy.port,
      path: setup.proxy.path && path.resolve(demoDir, setup.proxy.path)}, env.AGNT_SOCKET);
    console.log('  proxy:', res);
  }
  return {stop};
  }
};

// The frame a segment's app lives in. Default: the iframe named
// __devtool_content_frame (agnt's proxy chrome, or a raw page that names its
// app iframe so). A raw segment may name another iframe, or "top" for a page
// that is not in an iframe at all.
export const CONTENT_FRAME = '__devtool_content_frame';
export const contentFrameFinder = (pg, name = CONTENT_FRAME) => {
  if (name === 'top') return () => pg.mainFrame();
  return () => {
    const f = pg.frames().find((fr) => fr.name() === name);
    if (!f) throw new Error(`content frame not found (no iframe named "${name}"` +
      (name === CONTENT_FRAME ? '; a raw page that is not in an iframe needs "contentFrame": "top" on its segment)' : ')'));
    return f;
  };
};

// The first page load, bounded by setup.pageLoadMs (an upstream that renders
// its first page slowly, behind a cold cache, needs more than Playwright's 30 s).
export const gotoReady = (pg, url, waits) => pg.goto(url, {waitUntil: 'load', timeout: waits.pageLoadMs})
  .catch((e) => { throw new Error(`page load ${url} failed ${raiseHint('pageLoadMs', waits.pageLoadMs)}: ${e.message}`); });

// Record one browser segment; returns {video, marks}.
// capture ({scale, slow}, from demo.json): record through the CDP screencast at
// `scale` device px per CSS px instead of Playwright's recordVideo, performing
// the take `slow` times slower than film time (see lib/screencast.mjs).
// keepFrames: leave such a take as its captured frames, for filmcut.
export const recordBrowser = async (seg, {demoDir, workDir, viewport, env, sayDurs = {}, uiZoom = 1, quiet = false, waits = readyWaits(), capture = null, keepFrames = false}) => {
  const scriptPath = path.resolve(demoDir, seg.script);
  const mod = await import(scriptPath);
  if (typeof mod.default !== 'function') throw new Error(`${seg.script}: must export default async function`);
  if (seg.contentFrame && !seg.raw) throw new Error(`segment ${seg.id}: contentFrame needs "raw": true (agnt's proxy chrome fixes the content frame)`);
  const frameName = seg.contentFrame || CONTENT_FRAME;
  const scale = capture?.scale ?? 1, slow = capture?.slow ?? 1;

  const browser = await launchTracked(() => chromium.launch(engineLaunch(scale, waits.browserLaunchMs)))
    .catch((e) => { throw new Error(`browser launch failed ${raiseHint('browserLaunchMs', waits.browserLaunchMs)}: ${e.message}`); });
  const t0 = Date.now();
  const clock = filmClock(t0, slow);
  const events = [];
  // mark(name, offsetMs, extra): offsetMs dates the mark later than now (a
  // sound that lands when an animation ends); extra fields ride along (a
  // hold's durMs). Times are film ms (wall ms / slow).
  const mark = (name, offsetMs = 0, extra = {}) => {
    const tMs = (slow === 1 ? Date.now() - t0 : Math.round(clock())) + offsetMs;
    events.push({name, tMs, ...extra});
    if (!name.startsWith('sfx:')) console.log('  mark', name, tMs);
  };
  const framesDir = path.join(workDir, seg.id + '-frames');
  const shot = {width: Math.round(viewport.width * scale), height: Math.round(viewport.height * scale)};
  let ctx = null, pg = null, session = null, started = false, ran = false, encoders = null, rec = null;
  try {
  ctx = await browser.newContext(capture ? {viewport, deviceScaleFactor: scale} : {viewport, recordVideo: {dir: workDir, size: viewport}});

  if (slow !== 1) await ctx.addInitScript(slowClock, slow);
  if (uiZoom !== 1) await ctx.addInitScript(installZoom, uiZoom);
  const groupsBefore = childGroups();
  pg = await ctx.newPage();
  if (capture) {
    fs.rmSync(framesDir, {recursive: true, force: true});
    const cdp = await ctx.newCDPSession(pg);
    await slowAnimations(ctx, pg, cdp, slow);
    rec = await startScreencast(cdp, {dir: framesDir, maxWidth: shot.width, maxHeight: shot.height});
  } else {
    // Playwright's video encoder (ffmpeg) runs as a group of its own.
    encoders = trackNewGroups(groupsBefore, 'video encoder');
  }
  pg.on('pageerror', (e) => console.log('  pageerror:', e.message));
  const cf = contentFrameFinder(pg, frameName);
  const waitForFrame = async (timeoutMs = waits.frameReadyMs) => {
    const start = Date.now();
    for (;;) {
      try { return cf(); } catch {
        if (Date.now() - start > timeoutMs) throw new Error(`content frame never attached ${raiseHint('frameReadyMs', timeoutMs)}`);
        await pg.waitForTimeout(200);
      }
    }
  };
  // Real agent session (off-camera): the proxy is re-created under it before
  // the page loads, so panel sends and incidents reach a session.
  session = seg.agentSession
    ? await startAgentSession({sock: env.AGNT_SOCKET || process.env.AGNT_SOCKET, demoDir, env})
    : null;
  if (seg.raw) {
    // Raw page (no proxy chrome / injected bundle) — for plain-page beats.
    await gotoReady(pg, seg.url || env.UPSTREAM_URL || env.PROXY_URL, waits);
  } else {
    await gotoReady(pg, seg.url || env.PROXY_URL, waits);
    // Event-based injection settle: wait for the injected bundle to be actually
    // live in each frame — chrome indicator mounted + ws OPEN, then content
    // toast subsystem live + ws OPEN — instead of a fixed +1200ms floor.
    const settleStart = Date.now();
    const injectHint = (e) => { throw new Error(`agnt's injected bundle not live ${raiseHint('injectReadyMs', waits.injectReadyMs)}: ${e.message}`); };
    await waitInFrame(pg.mainFrame(), chromeInjectionReady, undefined, {timeout: waits.injectReadyMs}).catch(injectHint);
    await waitInFrame(await waitForFrame(), contentInjectionReady, undefined, {timeout: waits.injectReadyMs}).catch(injectHint);
    console.log('  injection settle', (Date.now() - settleStart) + 'ms',
      '(event-based, ws-connected gate; ceiling ' + waits.injectReadyMs + 'ms)');
  }

  // The proxy chrome rewrites <html>'s style while it boots, which drops the
  // init-script zoom — so apply it again now the page has settled.
  if (uiZoom !== 1) {
    await pg.evaluate(applyZoom, uiZoom);
    await pg.waitForTimeout(300);
  }
  // From here on the page's waits and key spacing are film ms (capture.slow).
  filmTimePage(pg, slow);
  const d = new BrowserDriver(pg, cf, mark, env, {sayDurs, uiZoom, quiet, frameName, waits, slow, clock});
  d.session = session;
  if (quiet || frameName !== CONTENT_FRAME) await d.stage();
  // Optional off-camera prep (warm a lazy-loaded detector, take a "before"
  // snapshot): runs before the ready mark, so it is cut from the take.
  if (typeof mod.setup === 'function') d.prep = await mod.setup(d, seg.args || {});
  // Everything before this point is a blank page loading — the white flash the
  // old takes opened with. The take is cut to start here (see trimTakeHead).
  mark('ready');
  started = true;
  await mod.default(d, seg.args || {});
  ran = true;
  } finally {
    if (started) mark('end');
    try {
    // The session owns the proxy: ending it cuts the app off, which must not
    // reach the take's tail (a card closes on its last frame).
    if (session && started && !capture) await pg.waitForTimeout(600).catch(() => {});
    let frames = null, recErr = null;
    if (rec) frames = await rec.stop().catch((e) => { recErr = e; return null; });
    const video = started && !capture ? pg.video() : null;
    // The context and the browser close even when the other fails, so a
    // thrown take never leaves Chromium running.
    await closeBrowser(browser, ctx);
    for (const p of encoders || []) await stopTracked(p);
    const out = path.join(workDir, seg.id + '.webm');
    if (started && capture && frames) {
      // One encode: frames from `ready` (or the take's start with keepHead)
      // to `end`, the last frame held to the end mark.
      const at = (n) => events.findLast((e) => e.name === n).tMs;
      const window = {frames, dir: framesDir, t0, slow, startMs: seg.keepHead ? 0 : at('ready'), endMs: at('end')};
      if (keepFrames) dropOtherForm(workDir, seg.id, writeFrameList(window).list);
      else await buildScreencastTake({...window, out, width: shot.width, height: shot.height});
      writeJSON(path.join(workDir, seg.id + '.json'), {events: seg.keepHead ? events : shiftMarks(events, 'ready').events});
      console.log('  recorded', seg.id + (keepFrames ? '-frames' : '.webm'), `(screencast ${shot.width}x${shot.height}${slow !== 1 ? `, slow ${slow}` : ''})`);
    } else if (started && !capture) {
      if (video) fs.renameSync(await video.path(), out);
      const kept = seg.keepHead ? events : await trimTakeHead(out, events, 'ready');
      dropOtherForm(workDir, seg.id, out);
      writeJSON(path.join(workDir, seg.id + '.json'), {events: kept});
      console.log('  recorded', seg.id + '.webm');
    }
    if (capture && !(keepFrames && started && frames)) fs.rmSync(framesDir, {recursive: true, force: true});
    if (recErr && ran) throw recErr;
    } finally { await session?.stop(); }
  }
  return {video: takeFile(workDir, seg.id), marks: events};
};

