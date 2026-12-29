// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js), so the default jsdom
// environment would only build a second, unused DOM per file.
// interaction.js: what is recorded for a user event, and what is not.
//
// Evaluates the shipped frames/core/utils/interaction modules and dispatches
// real DOM events at them.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules, wait } from './load-bundle.js';

const MODULES = ['frames', 'core', 'utils', 'interaction'];

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

// page loads the modules; opts.recordPasswords stands for the proxy's inline
// page config (window.__devtool_record_passwords), set before the bundle runs.
function page(html, opts = {}) {
  rt = loadModules(MODULES, {
    html: `<!doctype html><html><body>${html}</body></html>`,
    before: (win) => { if (opts.recordPasswords) win.__devtool_record_passwords = true; },
  });
  expect(rt.errors).toEqual({});
  return rt.window;
}

function keydown(win, el, init) {
  el.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
}

function lastOf(win, type) {
  const all = win.__devtool_interactions.getHistory(500).filter((i) => i.event_type === type);
  return all.at(-1);
}

describe('keystroke capture', () => {
  it('records nothing about a key typed into a password field', () => {
    const win = page('<input id="pw" type="password">');
    const pw = win.document.getElementById('pw');
    for (const ch of ['h', 'u', 'n', 't', 'e', 'r', '2']) {
      keydown(win, pw, { key: ch, code: `Key${ch.toUpperCase()}` });
    }
    // Non-printing keys and modifier combos are withheld too: in a password
    // field even the editing pattern is not ours to keep.
    keydown(win, pw, { key: 'Backspace', code: 'Backspace' });
    keydown(win, pw, { key: 'v', code: 'KeyV', ctrlKey: true });

    const keys = win.__devtool_interactions.getHistory(500).filter((i) => i.event_type === 'keydown');
    expect(keys).toHaveLength(9);
    for (const k of keys) {
      expect(k.key).toEqual({ key: '', code: '', masked: true });
      expect(k.password).toBe(true);
    }
    expect(JSON.stringify(keys)).not.toMatch(/hunter|KeyH|Backspace|KeyV/);
  });

  it('with record-passwords, treats a password field like any other editable field', () => {
    const win = page('<input id="pw" type="password">', { recordPasswords: true });
    const pw = win.document.getElementById('pw');
    keydown(win, pw, { key: 'h', code: 'KeyH' });
    expect(lastOf(win, 'keydown').key).toEqual({ key: '', code: '', masked: true });
    keydown(win, pw, { key: 'Enter', code: 'Enter' });
    expect(lastOf(win, 'keydown').key).toMatchObject({ key: 'Enter', code: 'Enter' });
    expect(lastOf(win, 'keydown').password).toBe(true);
  });

  it('masks characters typed into a text input and a textarea', () => {
    const win = page('<input id="t" type="text"><textarea id="ta"></textarea><input id="plain">');
    for (const id of ['t', 'ta', 'plain']) {
      const el = win.document.getElementById(id);
      keydown(win, el, { key: 's', code: 'KeyS' });
      expect(lastOf(win, 'keydown').key).toEqual({ key: '', code: '', masked: true });
      keydown(win, el, { key: 'S', code: 'KeyS', shiftKey: true });
      expect(lastOf(win, 'keydown').key).toEqual({ key: '', code: '', masked: true });
    }
  });

  it('masks characters typed into contenteditable, including a nested child', () => {
    const win = page('<div id="ce" contenteditable="true"><p id="inner">hello</p></div>');
    keydown(win, win.document.getElementById('ce'), { key: 'x', code: 'KeyX' });
    expect(lastOf(win, 'keydown').key.masked).toBe(true);
    keydown(win, win.document.getElementById('inner'), { key: 'y', code: 'KeyY' });
    expect(lastOf(win, 'keydown').key).toEqual({ key: '', code: '', masked: true });
  });

  it('keeps non-printing keys and modifier combos in an editable target', () => {
    const win = page('<input id="t" type="text">');
    const t = win.document.getElementById('t');

    keydown(win, t, { key: 'Enter', code: 'Enter' });
    expect(lastOf(win, 'keydown').key).toMatchObject({ key: 'Enter', code: 'Enter' });
    expect(lastOf(win, 'keydown').key.masked).toBeUndefined();

    keydown(win, t, { key: 'Escape', code: 'Escape' });
    expect(lastOf(win, 'keydown').key.key).toBe('Escape');

    keydown(win, t, { key: 's', code: 'KeyS', ctrlKey: true });
    expect(lastOf(win, 'keydown').key).toMatchObject({ key: 's', code: 'KeyS', ctrl: true });
  });

  it('records a plain-document shortcut as typed', () => {
    const win = page('<main id="app"><button id="b">Go</button></main>');
    keydown(win, win.document.body, { key: 'k', code: 'KeyK', metaKey: true });
    expect(lastOf(win, 'keydown').key).toMatchObject({ key: 'k', code: 'KeyK', meta: true });

    // An unmodified key outside any editable target is a shortcut too ("?",
    // "j"/"k" navigation) and is what a dead-shortcut diagnosis needs.
    keydown(win, win.document.getElementById('b'), { key: '?', code: 'Slash', shiftKey: true });
    expect(lastOf(win, 'keydown').key).toMatchObject({ key: '?', code: 'Slash', shift: true });
  });

  it('treats a button-type input as a non-editable target', () => {
    const win = page('<input id="c" type="checkbox">');
    keydown(win, win.document.getElementById('c'), { key: ' ', code: 'Space' });
    expect(lastOf(win, 'keydown').key).toMatchObject({ key: ' ', code: 'Space' });
  });
});

// typeInto sets a field's value and fires the input event the tracker
// debounces; the debounce is zeroed so the record lands on the next tick.
// The record is the one sent to the proxy, not the page's own copy.
async function typeInto(win, el, value) {
  win.__devtool_interactions.config.debounceInput = 0;
  el.value = value;
  el.dispatchEvent(new win.Event('input', { bubbles: true }));
  await wait(20); // past the debounce
  const [socket] = rt.sockets;
  if (socket.readyState !== 1) socket.open();
  win.__devtool_interactions.flush();
  const events = rt.sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'interactions').flatMap((m) => m.data.events);
  return events.filter((e) => e.event_type === 'input').at(-1);
}

describe('input values', () => {
  it('records the value of a non-password field', async () => {
    const win = page('<input id="q" type="text">');
    const rec = await typeInto(win, win.document.getElementById('q'), 'alice@example.test');
    expect(rec.value).toBe('alice@example.test');
    expect(rec.password).toBeUndefined();
  });

  it('withholds a password field value by default, and marks the event', async () => {
    const win = page('<input id="pw" type="password">');
    const rec = await typeInto(win, win.document.getElementById('pw'), 'hunter2');
    expect(rec.value).toBe('');
    expect(rec.password).toBe(true);
    expect(JSON.stringify(win.__devtool_interactions.getHistory(500))).not.toMatch(/hunter/);
  });

  it('records a password field value with record-passwords, still marked', async () => {
    const win = page('<input id="pw" type="password">', { recordPasswords: true });
    const rec = await typeInto(win, win.document.getElementById('pw'), 'hunter2');
    expect(rec.value).toBe('hunter2');
    expect(rec.password).toBe(true);
    // Only the proxy decides whether to keep it; the page holds no copy.
    expect(lastOf(win, 'input')).toMatchObject({ value: '', password: true });
  });

  it.each([false, true])('a password field shown as text is still one (record-passwords: %s)', async (recordPasswords) => {
    const win = page('<input id="pw" type="password">', { recordPasswords });
    const pw = win.document.getElementById('pw');
    pw.type = 'text'; // the "show password" button
    keydown(win, pw, { key: 'h', code: 'KeyH' });
    expect(lastOf(win, 'keydown')).toMatchObject({ password: true, key: { key: '', code: '', masked: true } });
    const rec = await typeInto(win, pw, 'hunter2');
    expect(rec).toMatchObject({ password: true, value: recordPasswords ? 'hunter2' : '' });
  });

  it('a password field shown as text by a page script before anything touched it', async () => {
    const win = page('<input id="pw" type="password">');
    const pw = win.document.getElementById('pw');
    pw.setAttribute('type', 'text');
    await wait();
    expect((await typeInto(win, pw, 'hunter2')).value).toBe('');
  });

  it('an input that takes the password field\'s place is known by its autocomplete', async () => {
    const win = page('<input id="pw" type="text" autocomplete="section-a current-password">');
    expect(await typeInto(win, win.document.getElementById('pw'), 'hunter2')).toMatchObject({ value: '', password: true });
  });
});

describe('fields inside a web component', () => {
  // The listener sees the component as the target; type and value are its
  // properties, as in the common component libraries.
  function component(mode, type, opts) {
    const win = page('', opts);
    win.customElements.define('x-field', class extends win.HTMLElement {
      constructor() {
        super();
        this.inner = win.document.createElement('input');
        this.attachShadow({ mode }).appendChild(this.inner);
        this.type = type;
      }
      get value() { return this.inner.value; }
    });
    const el = win.document.createElement('x-field');
    el.id = 'f';
    win.document.body.appendChild(el);
    return { win, el };
  }
  async function typeInside(win, el, value) {
    win.__devtool_interactions.config.debounceInput = 0;
    el.inner.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'h', code: 'KeyH', bubbles: true, composed: true }));
    el.inner.value = value;
    el.inner.dispatchEvent(new win.Event('input', { bubbles: true, composed: true }));
    await wait(20);
    return JSON.stringify(win.__devtool_interactions.getHistory(500));
  }

  it.each(['open', 'closed'])('withholds a password (%s root)', async (mode) => {
    const { win, el } = component(mode, 'password');
    const history = await typeInside(win, el, 'hunter2');
    expect(history).not.toMatch(/hunter|KeyH/);
    expect(lastOf(win, 'input')).toMatchObject({ value: '', password: true });
    expect(lastOf(win, 'keydown').password).toBe(true);
  });

  it('knows the inner input is a password field when the component does not say', async () => {
    const { win, el } = component('open', undefined);
    el.inner.type = 'password';
    expect(await typeInside(win, el, 'hunter2')).not.toMatch(/hunter|KeyH/);
    el.inner.type = 'text'; // shown
    expect(await typeInside(win, el, 'hunter3')).not.toMatch(/hunter|KeyH/);
  });

  it.each(['open', 'closed'])('masks characters typed into an ordinary field (%s root)', async (mode) => {
    const { win, el } = component(mode, 'text');
    expect(await typeInside(win, el, 'alice')).not.toMatch(/KeyH/);
    expect(lastOf(win, 'input').value).toBe('alice');
    expect(lastOf(win, 'input').password).toBeUndefined();
  });
});

describe('click targets', () => {
  it('records a click that lands on an SVG icon, resolved to its button', () => {
    const win = page(
      '<button id="save" aria-label="Save">' +
      '<svg id="icon" viewBox="0 0 10 10"><path id="glyph" d="M0 0h10v10z"/></svg>' +
      '</button>');
    const glyph = win.document.getElementById('glyph');
    expect(glyph instanceof win.HTMLElement).toBe(false);

    glyph.dispatchEvent(new win.MouseEvent('click', { bubbles: true, clientX: 5, clientY: 6 }));

    const click = win.__devtool_interactions.getLastClick();
    expect(click, 'a click on an SVG child must be recorded').toBeTruthy();
    expect(click.target.tag).toBe('button');
    expect(click.target.id).toBe('save');
    expect(click.target.resolved_from).toBe('path');
    expect(click.position).toMatchObject({ client_x: 5, client_y: 6 });
  });

  it('records an ordinary HTML click without a resolved_from marker', () => {
    const win = page('<button id="b">Go</button>');
    win.document.getElementById('b').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    const click = win.__devtool_interactions.getLastClick();
    expect(click.target.id).toBe('b');
    expect(click.target.resolved_from).toBeUndefined();
    expect(click.target.text).toBe('Go');
  });
});

describe('text capture', () => {
  it('never reads innerText', () => {
    const win = page('<div id="d">hello <b>world</b></div>');
    let reads = 0;
    Object.defineProperty(win.HTMLElement.prototype, 'innerText', {
      configurable: true,
      get() { reads++; return 'from innerText'; },
    });
    win.document.getElementById('d').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    win.document.dispatchEvent(new win.Event('scroll'));
    win.document.body.dispatchEvent(new win.MouseEvent('mousemove', { bubbles: true, clientX: 1, clientY: 1 }));

    expect(reads).toBe(0);
    expect(win.__devtool_interactions.getLastClick().target.text).toBe('hello world');
  });

  it('bounds the captured text and skips script/style bodies', () => {
    const long = 'x'.repeat(5000);
    const win = page(`<div id="d"><script>var secret = 1;</script><style>.a{}</style><p>${long}</p></div>`);
    win.document.getElementById('d').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    const text = win.__devtool_interactions.getLastClick().target.text;
    expect(text).toHaveLength(100);
    expect(text).not.toContain('secret');
  });

  it('records no text for scroll events', () => {
    const win = page('<p>some page text</p>');
    win.document.dispatchEvent(new win.Event('scroll'));
    const scroll = lastOf(win, 'scroll');
    expect(scroll).toBeTruthy();
    expect(scroll.target.text).toBeUndefined();
  });
});

describe('pending send queue', () => {
  it('is capped, dropping the oldest events', () => {
    const win = page('<button id="b">Go</button>');
    const b = win.document.getElementById('b');
    for (let i = 0; i < 450; i++) {
      b.dispatchEvent(new win.MouseEvent('click', { bubbles: true, clientX: i }));
    }
    const stats = win.__devtool_interactions.getQueueStats();
    expect(stats.max).toBe(300);
    expect(stats.pending).toBe(300);
    expect(stats.dropped).toBe(150);
  });
});

describe('event order and submits', () => {
  function input(win, el, value) {
    el.value = value;
    el.dispatchEvent(new win.Event('input', { bubbles: true }));
  }

  it('stamps each event when it happens, so a debounced input sorts before the click that followed it', () => {
    const win = page('<form id="f"><input id="title"><button id="go" type="submit">Go</button></form>');
    win.document.getElementById('f').addEventListener('submit', (e) => e.preventDefault());
    input(win, win.document.getElementById('title'), 'RT world');
    // Clicked before the 300ms input debounce fired.
    win.document.getElementById('go').click();

    const hist = win.__devtool_interactions.getHistory(500);
    const typed = hist.find((i) => i.event_type === 'input');
    const click = hist.find((i) => i.event_type === 'click');
    const submit = hist.find((i) => i.event_type === 'submit');
    expect(typed, 'a pending input is flushed by the click, not lost to a navigation').toBeDefined();
    expect(typed.value).toBe('RT world');
    for (const ev of [typed, click, submit]) {
      expect(ev.page_time).toBeGreaterThan(0);
      expect(ev.seq).toBeGreaterThan(0);
    }
    const order = (a, b) => (a.page_time - b.page_time) || (a.seq - b.seq);
    expect(order(typed, click)).toBeLessThan(0);
    expect(order(click, submit)).toBeLessThan(0);
  });

  it('stamps each event with its document and the path it happened on', () => {
    const win = page('<button id="a">A</button><button id="b">B</button>');
    win.document.getElementById('a').click();
    win.history.pushState({}, '', '/next?tab=2');
    win.document.getElementById('b').click();
    const clicks = win.__devtool_interactions.getHistory(500).filter((i) => i.event_type === 'click');
    expect(clicks).toHaveLength(2);
    expect(clicks[0].doc).toMatch(/^\d+-[a-z0-9]+$/);
    expect(clicks[1].doc, 'one id per document: a route change keeps it').toBe(clicks[0].doc);
    expect(clicks[1].href).toBe('/next?tab=2');
    expect(clicks[0].href).not.toBe('/next?tab=2');

    // Another page load is another document.
    const first = clicks[0].doc;
    rt.close();
    const win2 = page('<button id="c">C</button>');
    win2.document.getElementById('c').click();
    expect(lastOf(win2, 'click').doc).not.toBe(first);
  });

  it('records the submitter of a submit', () => {
    const win = page('<form id="f"><input id="q"><button id="go" type="submit">Go</button></form>');
    win.document.getElementById('f').addEventListener('submit', (e) => e.preventDefault());
    win.document.getElementById('go').click();
    expect(lastOf(win, 'submit').submitter).toBe('#go');
  });

  it('records a nav button and a link label by role and name for replay', () => {
    const win = page('<header><nav><ul><li><button>Play</button></li><li><button>Build</button></li></ul>' +
      '<div><a href="/worlds/new"><p>World builder</p><p>Create and edit the worlds your stories happen in</p></a></div></nav></header>' +
      '<main><div><div><span>x</span></div></div></main>');
    const build = win.document.querySelectorAll('button')[1];
    build.click();
    const click = lastOf(win, 'click');
    expect(click.target.selector).toMatch(/nth-of-type/);
    expect(click.target.replay_selector).toBe('nav >> role=button[name="Build"]');

    win.document.querySelector('a p').click();
    expect(lastOf(win, 'click').target.replay_selector).toBe('nav >> text="World builder"');

    // A short text with no role is named by that text.
    win.document.querySelector('span').click();
    expect(lastOf(win, 'click').target.replay_selector).toBe('main >> text="x"');
  });

  it('names the submitter for replay, and nothing else on a submit', () => {
    const win = page('<main><form id="f"><input name="q"><button type="submit">Create world</button></form></main>');
    win.document.getElementById('f').addEventListener('submit', (e) => e.preventDefault());
    win.document.querySelector('button').click();
    const submit = lastOf(win, 'submit');
    expect(submit.submitter).toBe('main >> role=button[name="Create world"]');
    expect(submit.target.replay_selector).toBeUndefined();
    expect(lastOf(win, 'click').target.replay_selector).toBe(submit.submitter);
  });
  it('records a typed field with a generated id by its label for replay', () => {
    const win = page('<main><form id="f"><div><div><label for=":r5:">Widget name</label><span><input id=":r5:"></span></div></div>' +
      '<button id="go" type="submit">Save</button></form></main>');
    win.document.getElementById('f').addEventListener('submit', (e) => e.preventDefault());
    input(win, win.document.querySelector('input'), 'Gear');
    win.document.getElementById('go').click();
    const typed = lastOf(win, 'input');
    expect(typed.value).toBe('Gear');
    expect(typed.target.selector).toMatch(/nth-of-type|> input/);
    expect(typed.target.replay_selector).toBe('main >> role=textbox[name="Widget name"]');
  });
});

// Navigation: what is queued must leave before the document does.
describe('flush before the page goes away', () => {
  function boot(html, opts = {}) {
    const beacons = [];
    rt = loadModules(MODULES, {
      html: `<!doctype html><html><body>${html}</body></html>`,
      before: (win) => {
        for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
        if (!opts.noBeacon) {
          win.navigator.sendBeacon = (url, body) => { beacons.push({ url, msg: JSON.parse(body) }); return true; };
        }
      },
    });
    expect(rt.errors).toEqual({});
    return { win: rt.window, beacons, sockets: rt.sockets };
  }
  const beaconEvents = (beacons) => beacons.flatMap((b) => b.msg.data.events);

  it('beacons a submit, and the typed value before it, at once', () => {
    const { win, beacons } = boot('<form id="f" action="/login" method="post" onsubmit="return false"><input name="log" id="u"><button id="go">Log In</button></form>');
    const u = win.document.getElementById('u');
    u.value = 'admin';
    u.dispatchEvent(new win.Event('input', { bubbles: true }));
    win.document.getElementById('go').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    // No timer has run: the debounce and the 1s batch are both pending.
    const evs = beaconEvents(beacons);
    expect(beacons[0].url).toBe('/__devtool_beacon');
    expect(beacons[0].msg.type).toBe('interactions');
    // The button's click submits the form (its activation behaviour).
    expect(evs.map((e) => e.event_type)).toEqual(['input', 'click', 'submit']);
    expect(evs[0].value).toBe('admin');
    // The stamps order the typing before the click, the click before the submit.
    expect(evs[0].page_time <= evs[1].page_time && evs[1].page_time <= evs[2].page_time).toBe(true);
    expect(evs[2].submitter).toBeTruthy();
    expect(win.__devtool_interactions.getQueueStats().pending).toBe(0);
  });

  it('beacons a click on a link, not on a fragment link or a plain button', () => {
    const { win, beacons } = boot('<a id="out" href="/next">Next</a><a id="frag" href="#x">x</a><button id="b" type="button">b</button>');
    win.document.getElementById('frag').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    win.document.getElementById('b').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    expect(beacons).toHaveLength(0);
    win.document.getElementById('out').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    expect(beaconEvents(beacons).map((e) => e.target.id)).toEqual(['frag', 'b', 'out']);
  });

  it('beacons what is queued on pagehide', () => {
    const { win, beacons } = boot('<button id="b" type="button">b</button>');
    win.document.getElementById('b').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    expect(beacons).toHaveLength(0);
    win.dispatchEvent(new win.Event('pagehide'));
    expect(beaconEvents(beacons).map((e) => e.event_type)).toEqual(['click']);
  });

  it('falls back to the socket without a beacon, and keeps what neither takes', () => {
    const { win, sockets } = boot('<a id="out" href="/next">Next</a>', { noBeacon: true });
    win.fetch = undefined;
    win.document.getElementById('out').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    expect(win.__devtool_interactions.getQueueStats().pending).toBe(1);
    sockets[0].open();
    win.__devtool_interactions.flush();
    const sent = sockets[0].sent.filter((m) => m.type === 'interactions');
    expect(sent.flatMap((m) => m.data.events).map((e) => e.target.id)).toEqual(['out']);
    expect(win.__devtool_interactions.getQueueStats().pending).toBe(0);
  });
});

describe('checkbox and label clicks', () => {
  it('records a checkbox tick as one click, with no input after it', async () => {
    const win = page('<input type="checkbox" id="cb" name="enabled" value="1">');
    const cb = win.document.getElementById('cb');
    cb.click(); // jsdom fires click, then input and change
    await wait(400); // past the input debounce
    const evs = win.__devtool_interactions.getHistory(50).filter((i) => i.event_type === 'click' || i.event_type === 'input');
    expect(evs.map((e) => e.event_type)).toEqual(['click']);
  });

  it('records a click on a checkbox label once, as the checkbox', () => {
    const win = page('<label id="lab"><input type="checkbox" id="cb"> Enable</label><label for="t" id="tl">Title</label><input id="t">');
    win.document.getElementById('lab').click();
    const clicks = win.__devtool_interactions.getHistory(50).filter((i) => i.event_type === 'click');
    expect(clicks.map((c) => c.target.id)).toEqual(['cb']);
    expect(win.document.getElementById('cb').checked).toBe(true);
    // A label for a text field is not a toggle: its click is kept.
    win.document.getElementById('tl').click();
    const after = win.__devtool_interactions.getHistory(50).filter((i) => i.event_type === 'click');
    expect(after.map((c) => c.target.id).slice(0, 2)).toEqual(['cb', 'tl']);
  });
});

// A page can start requests when an interaction begins, before the event a
// step is made from: replaytest credits them to that step by start_time.
describe('interaction start stamps', () => {
  const ev = (win, el, type, Ctor = 'MouseEvent') => el.dispatchEvent(new win[Ctor](type, { bubbles: true, cancelable: true }));
  const before = (a, b) => (a.page_time - b.page_time || a.seq - b.seq) < 0;
  const startOf = (i) => ({ page_time: i.start_time, seq: i.start_seq });

  it('stamps a click with the pointerdown that began it', () => {
    const win = page('<button id="b"><span id="in">Open</span></button>');
    const b = win.document.getElementById('b');
    ev(win, win.document.getElementById('in'), 'pointerdown', 'Event');
    ev(win, win.document.getElementById('in'), 'mousedown');
    ev(win, b, 'click');
    const click = lastOf(win, 'click');
    expect(click.start_time).toBeGreaterThan(0);
    expect(click.start_seq).toBeGreaterThan(0);
    expect(before(startOf(click), click)).toBe(true);
    // A click with no press of its own (keyboard, script) has no start.
    b.click();
    expect(lastOf(win, 'click').start_time).toBeUndefined();
  });

  it('stamps a click with a mousedown when there was no pointerdown', () => {
    const win = page('<button id="b">Go</button>');
    const b = win.document.getElementById('b');
    ev(win, b, 'mousedown');
    ev(win, b, 'click');
    expect(lastOf(win, 'click').start_time).toBeGreaterThan(0);
  });

  it('does not take a press on another element as the start of a click', () => {
    const win = page('<button id="a">A</button><button id="b">B</button>');
    ev(win, win.document.getElementById('a'), 'mousedown');
    ev(win, win.document.getElementById('b'), 'click');
    expect(lastOf(win, 'click').start_time).toBeUndefined();
  });

  it('stamps a typed value with its first keystroke, not its last', () => {
    const win = page('<input id="q">');
    const q = win.document.getElementById('q');
    keydown(win, q, { key: 'a', code: 'KeyA' });
    q.value = 'a'; ev(win, q, 'input', 'Event');
    const firstKeySeq = win.__devtool_interactions.getHistory(50).filter((i) => i.event_type === 'keydown').at(-1).seq;
    keydown(win, q, { key: 'b', code: 'KeyB' });
    q.value = 'ab'; ev(win, q, 'input', 'Event');
    win.__devtool_interactions.flush();
    const typed = lastOf(win, 'input');
    expect(typed.value).toBe('ab');
    expect(before(startOf(typed), typed)).toBe(true);
    // The start is stamped as the first keydown is handled, just before it.
    expect(typed.start_seq, 'the first keystroke began the typing').toBe(firstKeySeq - 1);
    // The next typing in the field starts afresh.
    keydown(win, q, { key: 'c', code: 'KeyC' });
    const third = win.__devtool_interactions.getHistory(50).filter((i) => i.event_type === 'keydown').at(-1).seq;
    q.value = 'abc'; ev(win, q, 'input', 'Event');
    win.__devtool_interactions.flush();
    expect(lastOf(win, 'input').start_seq).toBe(third - 1);
  });

  it('stamps a value set without keystrokes with the field focus before it', () => {
    const win = page('<input id="name">');
    const f = win.document.getElementById('name');
    f.focus(); // a script's fill: focus, then one input event
    f.value = 'x'; ev(win, f, 'input', 'Event');
    win.__devtool_interactions.flush();
    const typed = lastOf(win, 'input');
    const focus = lastOf(win, 'focus');
    expect(typed.start_time).toBeGreaterThan(0);
    expect(typed.start_seq, 'the focus began it').toBe(focus.seq - 1);
    expect(before(startOf(typed), typed)).toBe(true);
  });

  it('stamps typing after a click into the field with its first keystroke, not the click\'s focus', () => {
    const win = page('<input id="name">');
    const f = win.document.getElementById('name');
    ev(win, f, 'pointerdown', 'Event');
    f.focus(); // the press focuses the field
    ev(win, f, 'click');
    const click = lastOf(win, 'click');
    keydown(win, f, { key: 'x', code: 'KeyX' });
    const key = lastOf(win, 'keydown');
    f.value = 'x'; ev(win, f, 'input', 'Event');
    win.__devtool_interactions.flush();
    const typed = lastOf(win, 'input');
    expect(before(click, startOf(typed)), 'the typing began after the click').toBe(true);
    expect(typed.start_seq).toBe(key.seq - 1);
  });
});
