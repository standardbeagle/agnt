// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
//
// The security panel's shell wiring (indicator.js). Under the always-wrap model
// the indicator runs in agnt's chrome shell and the app runs in the content
// frame, so the panel's in-page checks must be handed the CONTENT frame's
// window, never the shell's. The module-level jstests (audit-security-*.test.js)
// load each check standalone and call it directly, so they never evaluate this
// wiring: a ReferenceError in it (an undefined `w`) shipped and was first seen
// in the real-shell chromee2e. These cases load the whole bundle as the shell
// and drive the real action and the real panel API.

import { afterEach, describe, expect, it } from 'vitest';
import { loadIndicator } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

// asShell makes the loaded bundle behave as the chrome shell whose active
// content frame is a real iframe in the same document.
function asShell(win) {
  const iframe = win.document.createElement('iframe');
  win.document.body.appendChild(iframe);
  const app = iframe.contentWindow;
  app.document.body.innerHTML = '<main id="app-only">app</main>';
  const ctx = win.__devtool_context;
  ctx.isChrome = () => true;
  ctx.activeContent = () => ({ win: app, frameId: 'f1' });
  return app;
}

// captureApi spies on the panel's open() so the test can call the api object
// the indicator built for it.
function captureApi(win) {
  const P = win.__devtool_security_panel;
  const orig = P.open;
  const box = { api: null };
  P.open = (o) => { box.api = o.api; return orig(o); };
  return box;
}

describe('security panel from the chrome shell', { timeout: 30_000 }, () => {
  it('the "attack the dev API" action opens the panel without throwing', async () => {
    rt = await loadIndicator();
    const { win, internal } = rt;
    asShell(win);
    const box = captureApi(win);
    const action = internal.auditActions.find((a) => a.id === 'securityApi');
    expect(action).toBeTruthy();
    let result;
    expect(() => { result = action.fn(); }).not.toThrow();
    expect(result).toEqual({ interactive: true });
    expect(box.api && typeof box.api.runActive).toBe('function');
  });

  it('runActive hands the sink probe and the sign-in check the content frame window', async () => {
    rt = await loadIndicator();
    const { win, internal } = rt;
    const app = asShell(win);
    const box = captureApi(win);
    const seen = { probe: null, signin: null };
    win.__devtool_audit_security_active = {
      runActive: (o) => { seen.probe = o.window; return Promise.resolve({ findings: [{ check: 'dom-xss-sink', status: 'passed' }] }); },
    };
    win.__devtool_audit_security_signin.run = (o) => { seen.signin = o.location; return Promise.resolve({ check: 'signin-fail-open', status: 'not_tested' }); };

    internal.openSecurityPanel();
    const findings = await new Promise((resolve) => box.api.runActive(resolve));

    expect(seen.probe).toBe(app);
    expect(seen.probe).not.toBe(win);
    expect(seen.signin).toBe(app.location);
    expect(findings.map((f) => f.check)).toEqual(['dom-xss-sink', 'signin-fail-open']);
  });

  it('near miss: an unwrapped page (no shell) runs the checks on its own window', async () => {
    rt = await loadIndicator();
    const { win, internal } = rt;
    const box = captureApi(win);
    const seen = { probe: null };
    win.__devtool_audit_security_active = {
      runActive: (o) => { seen.probe = o.window; return Promise.resolve({ findings: [] }); },
    };
    win.__devtool_audit_security_signin.run = () => Promise.resolve(null);
    internal.openSecurityPanel();
    await new Promise((resolve) => box.api.runActive(resolve));
    expect(seen.probe).toBe(win);
  });

  // The frames that reach the socket. The panel's api.run and the in-page
  // phase's page-fault go through securityRequest, whose allow-list once
  // dropped in_page and path: the run never opened its page window, and only
  // the real-shell chromee2e saw it.
  it('the panel run sends in_page, and page-fault sends its path and methods', async () => {
    rt = await loadIndicator();
    const { win, internal, sockets } = rt;
    asShell(win);
    for (const s of sockets) s.open();
    const sent = () => sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'security_request').map((m) => m.data);
    const box = captureApi(win);
    internal.openSecurityPanel();
    box.api.run({ state_changing: false, delete: false, in_page: true }, () => {}, () => {});
    const run = sent().find((d) => d.action === 'run');
    expect(run).toMatchObject({ action: 'run', in_page: true });
    expect(run).not.toHaveProperty('allow_state_change');
    expect(run).not.toHaveProperty('allow_delete');

    internal.securityRequest('page-fault', { path: '/api/session', methods: ['GET'] }, () => {});
    expect(sent().find((d) => d.action === 'page-fault')).toMatchObject({ path: '/api/session', methods: ['GET'] });
  });

  it('near miss: params cannot override request_id or action, and false opt-ins stay off', async () => {
    rt = await loadIndicator();
    const { internal, sockets } = rt;
    for (const s of sockets) s.open();
    const id = internal.securityRequest('dry-run', { action: 'run', request_id: 'x', allow_delete: false, allow_state_change: 'yes' }, () => {});
    const d = sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'security_request').map((m) => m.data).at(-1);
    expect(d.action).toBe('dry-run');
    expect(d.request_id).toBe(id);
    expect(d).not.toHaveProperty('allow_delete');
    expect(d).not.toHaveProperty('allow_state_change');
  });
});
