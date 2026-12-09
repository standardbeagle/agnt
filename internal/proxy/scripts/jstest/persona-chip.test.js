import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const scriptsDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const shipped = readFileSync(join(scriptsDir, 'persona-chip.js'), 'utf8');

const STATE = {
  persona: 'standard',
  personas: [
    { name: 'standard', email: 'std@example.com', display_name: 'Standard', roles: ['user'] },
    { name: 'admin', email: 'admin@example.com', display_name: '<img src=x onerror=alert(1)>', roles: ['admin', 'user'] },
  ],
};

// shell builds a chrome-shell window with the shipped chip loaded. `state` is
// what /state answers (null = the app's own HTML, as on a proxy without
// dev-oidc); `withFrame` adds the content iframe the frame-context adapter
// hands out.
function shell({ state, withFrame = true, devOidc = state !== null }) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', url: 'http://localhost:4000/' });
  const w = dom.window;
  // The shell document sets this only when the proxy mounts an issuer.
  if (devOidc) w.__devtool_dev_oidc = true;
  let frame = null;
  if (withFrame) {
    frame = w.document.createElement('iframe');
    w.document.body.appendChild(frame);
  }
  w.__devtool_context = { contentFrame: () => frame };
  const fetched = [];
  w.fetch = (url, opts) => {
    fetched.push({ url, opts });
    const json = state !== null;
    return Promise.resolve({
      ok: json,
      headers: { get: () => (json ? 'application/json' : 'text/html') },
      json: () => Promise.resolve(state),
    });
  };
  const submitted = [];
  w.HTMLFormElement.prototype.submit = function () {
    submitted.push({
      action: this.getAttribute('action'),
      method: this.method,
      target: this.target,
      fields: Object.fromEntries(new w.FormData(this)),
    });
  };
  w.eval(shipped);
  return { w, frame, fetched, submitted };
}

async function mounted(opts) {
  const env = shell(opts);
  const chip = env.w.__devtool_personaChip.create();
  env.w.document.body.appendChild(chip);
  await chip.__devtoolRefresh();
  return { ...env, chip };
}

describe('persona chip', () => {
  it('without a dev-oidc issuer never asks /__agnt/oidc/state (the app would 404 it) and stays hidden', async () => {
    const { chip, fetched } = await mounted({ state: null });
    expect(fetched).toEqual([]);
    expect(chip.style.display).toBe('none');
    expect(chip.querySelectorAll('[role=menuitemradio]')).toHaveLength(0);
  });

  it('with an issuer flagged but /state answered by the app, still asks and stays hidden (near miss)', async () => {
    const { chip, fetched } = await mounted({ state: null, devOidc: true });
    expect(fetched[0].url).toBe('/__agnt/oidc/state');
    expect(chip.style.display).toBe('none');
  });

  it('shows the current persona and lists every persona', async () => {
    const { chip } = await mounted({ state: STATE });
    const btn = chip.querySelector('.__devtool-persona-button');
    expect(chip.style.display).toBe('flex');
    expect(btn.textContent).toBe('as: Standard');
    expect(btn.title).toBe('std@example.com · user');
    const items = [...chip.querySelectorAll('[role=menuitemradio]')];
    expect(items.map((i) => i.dataset.persona)).toEqual(['standard', 'admin']);
    expect(items.map((i) => i.getAttribute('aria-checked'))).toEqual(['true', 'false']);
  });

  it('renders persona text as text, never markup', async () => {
    const { chip } = await mounted({ state: STATE });
    expect(chip.querySelector('img')).toBeNull();
    expect(chip.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('opens on click and submits the switch form into the content frame', async () => {
    const { chip, frame, submitted } = await mounted({ state: STATE });
    const btn = chip.querySelector('.__devtool-persona-button');
    const menu = chip.querySelector('[role=menu]');
    expect(menu.hidden).toBe(true);
    btn.click();
    expect(menu.hidden).toBe(false);
    expect(btn.getAttribute('aria-expanded')).toBe('true');

    chip.querySelector('[data-persona=admin]').click();
    expect(menu.hidden).toBe(true);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({ action: '/__agnt/oidc/switch', method: 'post', fields: { persona: 'admin' } });
    expect(frame.name).toBe('__agnt_content');
    expect(submitted[0].target).toBe('__agnt_content');
  });

  it('keeps an existing frame name as the form target', async () => {
    const env = shell({ state: STATE });
    env.frame.name = 'app-frame';
    const form = env.w.__devtool_personaChip.switchTo('admin');
    expect(env.frame.name).toBe('app-frame');
    expect(env.submitted[0].target).toBe('app-frame');
    expect(form.isConnected).toBe(false);
  });

  it('targets its own window outside the wrapped shell', async () => {
    const env = shell({ state: STATE, withFrame: false });
    env.w.__devtool_personaChip.switchTo('admin');
    expect(env.submitted[0].target).toBe('');
  });

  it('refreshes when the content frame finishes loading', async () => {
    const { frame, fetched } = await mounted({ state: STATE });
    const states = () => fetched.filter((f) => f.url === '/__agnt/oidc/state').length;
    const before = states();
    frame.dispatchEvent(new frame.ownerDocument.defaultView.Event('load'));
    await new Promise((r) => setTimeout(r, 0));
    expect(states()).toBe(before + 1);
  });
});

// handoffShell answers /state, /handoffs and /handoff from `routes`, and
// gives the content frame a fake window at `page`.
function handoffShell({ handoffs, run, page = '/requests/42' }) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', url: 'http://localhost:4000/' });
  const w = dom.window;
  w.__devtool_dev_oidc = true;
  const frame = w.document.createElement('iframe');
  w.document.body.appendChild(frame);
  const reloads = [];
  Object.defineProperty(frame, 'contentWindow', { value: { location: { pathname: page, reload: () => reloads.push(page) } } });
  w.__devtool_context = { contentFrame: () => frame };
  const fetched = [];
  const json = (body, status = 200) => Promise.resolve({
    ok: status === 200, status,
    headers: { get: () => 'application/json' },
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  });
  w.fetch = (url, opts) => {
    fetched.push({ url, opts });
    if (url === '/__agnt/oidc/state') return json(STATE);
    if (url.startsWith('/__agnt/oidc/handoffs?')) return json({ handoffs });
    if (url === '/__agnt/oidc/handoff') return run(opts);
    return Promise.reject(new Error('unexpected ' + url));
  };
  w.eval(shipped);
  return { w, frame, fetched, reloads };
}

async function openWithHandoffs(opts) {
  const env = handoffShell(opts);
  const chip = env.w.__devtool_personaChip.create();
  env.w.document.body.appendChild(chip);
  await chip.__devtoolRefresh();
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { ...env, chip, settle };
}

const HANDOFFS = [
  { name: 'approve', label: 'Approve #42 as Morgan', persona: 'morgan', persona_name: 'Morgan', ready: true,
    requests: ['POST /api/requests/42/approve'], page: '/requests/{id}' },
  { name: 'fulfil', label: 'Fulfil as <b>Sam</b>', persona: 'sam', persona_name: 'Sam', ready: false,
    requests: ['POST /api/x'], page: '/orders/{id}' },
  { name: 'broken', label: 'broken', error: 'broken.json: persona "root" is not declared in dev-oidc', ready: false },
];

describe('persona chip: other people (handoffs)', () => {
  it('lists the handoffs for the current page under Other people, as text', async () => {
    const { chip, fetched } = await openWithHandoffs({ handoffs: HANDOFFS, run: () => Promise.reject(new Error('no')) });
    expect(fetched.some((f) => f.url === '/__agnt/oidc/handoffs?page=%2Frequests%2F42')).toBe(true);
    expect(chip.querySelector('.__devtool-handoffs-head').textContent).toBe('Other people');
    const rows = [...chip.querySelectorAll('.__devtool-handoff')];
    expect(rows.map((r) => r.dataset.handoff)).toEqual(['approve', 'fulfil', 'broken']);
    const [approve, fulfil, broken] = rows.map((r) => r.querySelector('button'));
    expect(approve.disabled).toBe(false);
    expect(approve.textContent).toContain('▶ Approve #42 as Morgan');
    expect(approve.textContent).toContain('Morgan (test persona) · POST /api/requests/42/approve');
    expect(fulfil.disabled).toBe(true);
    expect(fulfil.textContent).toContain('on /orders/{id} only');
    expect(chip.querySelector('b')).toBeNull();
    expect(broken.disabled).toBe(true);
    expect(broken.textContent).toContain('✗ invalid: broken.json: persona "root" is not declared');
  });

  it('runs a handoff with the current page, keeps the menu open and shows the result', async () => {
    let sent = null;
    const res = { ok: true, persona: 'morgan', message: 'Morgan (test persona) did "Approve #42 as Morgan"', after: '' };
    const env = await openWithHandoffs({
      handoffs: HANDOFFS,
      run: (opts) => { sent = opts; return Promise.resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: () => Promise.resolve(res) }); },
    });
    const events = [];
    env.w.addEventListener('agnt:handoff', (e) => events.push(e.detail));
    env.chip.querySelector('.__devtool-persona-button').click();
    await env.settle();
    const row = () => env.chip.querySelector('[data-handoff=approve]');
    row().querySelector('button').click();
    expect(row().querySelector('[role=status]').textContent).toBe('Running as Morgan (test persona)…');
    await env.settle();
    await env.settle();
    expect(sent.method).toBe('POST');
    expect(sent.body).toBe('name=approve&page=%2Frequests%2F42');
    expect(row().querySelector('[role=status]').textContent).toBe('✓ Morgan (test persona) did "Approve #42 as Morgan"');
    expect(env.chip.querySelector('[role=menu]').hidden).toBe(false);
    expect(events).toEqual([res]);
    expect(env.reloads).toEqual([]); // the developer's page is left as it is
  });

  it('reloads the content frame only when the handoff asks for it', async () => {
    const res = { ok: true, message: 'done', after: 'reload' };
    const env = await openWithHandoffs({
      handoffs: HANDOFFS,
      run: () => Promise.resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: () => Promise.resolve(res) }),
    });
    env.chip.querySelector('[data-handoff=approve] button').click();
    await env.settle();
    await env.settle();
    expect(env.reloads).toEqual(['/requests/42']);
  });

  it('shows a refusal or a failed run, never a silent nothing', async () => {
    const env = await openWithHandoffs({
      handoffs: HANDOFFS,
      run: () => Promise.resolve({ ok: false, status: 403, headers: { get: () => 'text/plain' }, text: () => Promise.resolve('handoffs are only available on the local listener\n') }),
    });
    env.chip.querySelector('[data-handoff=approve] button').click();
    await env.settle();
    await env.settle();
    expect(env.chip.querySelector('[data-handoff=approve] [role=status]').textContent)
      .toBe('✗ HTTP 403: handoffs are only available on the local listener');

    const env2 = await openWithHandoffs({
      handoffs: HANDOFFS,
      run: () => Promise.resolve({ ok: true, status: 200, headers: { get: () => 'application/json' },
        json: () => Promise.resolve({ ok: false, error: 'request 1 (POST /api/requests/42/approve) answered 409' }) }),
    });
    env2.chip.querySelector('[data-handoff=approve] button').click();
    await env2.settle();
    await env2.settle();
    expect(env2.chip.querySelector('[data-handoff=approve] [role=status]').textContent)
      .toBe('✗ request 1 (POST /api/requests/42/approve) answered 409');
  });

  it('a disabled row does not run (near miss: the page does not match)', async () => {
    let runs = 0;
    const env = await openWithHandoffs({ handoffs: HANDOFFS, run: () => { runs++; return Promise.reject(new Error('x')); } });
    env.chip.querySelector('[data-handoff=fulfil] button').click();
    await env.settle();
    expect(runs).toBe(0);
  });
});
