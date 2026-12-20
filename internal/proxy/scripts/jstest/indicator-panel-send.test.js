// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js), so the default jsdom
// environment would only build a second, unused DOM per file.
// indicator.js panel send: a message the socket did not take stays put.
//
// core.send returns false while the socket is not open (reconnecting). The
// panel must then keep the text and the attachments, and the conversation
// thread must mark the message not sent — not clear everything as if it went
// out. A message that went out clears the draft and leaves the panel open so
// the reply lands in view (indicator-thread.test.js covers the thread).

import { afterEach, describe, expect, it } from 'vitest';
import { loadIndicator } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

function compose(ind, root) {
  ind.togglePanel(true);
  ind.addAttachment('element', { selector: '#x', tag: 'div', text: 'hi' });
  const textarea = root.querySelector('#__devtool-message');
  textarea.value = 'please fix the header';
  const send = [...root.querySelectorAll('button')].find((b) => b.title === 'Send message (Ctrl+Enter)');
  return { textarea, send };
}

// Each case evaluates the whole indicator bundle in jsdom (~1s alone); under
// the full parallel tier that can pass vitest's 5s default, so the ceiling is
// a generous liveness bound, not a latency budget.
describe('panel send', { timeout: 30_000 }, () => {
  it('opens a prepared request in Compose after the panel closed on Errors', async () => {
    rt = await loadIndicator();
    const { ind, root } = rt;
    ind.togglePanel(true);
    ind.switchTab('errors');
    ind.togglePanel(false);
    ind.hide();
    expect(ind.composeIfEmpty('Build this card')).toBe(true);
    expect(ind.state.container.style.display).toBe('block');
    expect(ind.state.isExpanded).toBe(true);
    expect(ind.state.activeTab).toBe('compose');
    expect(ind.state.panel.style.display).toBe('flex');
    expect(root.querySelector('#__devtool-message').value).toBe('Build this card');
  });

  it.each(['draft', 'attachment'])('leaves an existing %s alone', async (kind) => {
    rt = await loadIndicator();
    const { ind, root } = rt;
    ind.togglePanel(true);
    if (kind === 'draft') {
      const textarea = root.querySelector('#__devtool-message');
      textarea.value = 'Keep me';
      textarea.dispatchEvent(new rt.window.Event('input'));
    } else ind.addAttachment('element', { selector: '#card', tag: 'div' });
    const attachments = [...ind.state.attachments];
    ind.switchTab('errors');
    ind.togglePanel(false);
    expect(ind.composeIfEmpty('Build this card')).toBe('busy');
    expect(ind.state.isExpanded).toBe(false);
    expect(ind.state.activeTab).toBe('errors');
    ind.switchTab('compose');
    expect(root.querySelector('#__devtool-message').value).toBe(kind === 'draft' ? 'Keep me' : '');
    expect(ind.state.attachments).toEqual(attachments);
  });

  it('keeps client cancellations out of the toast while still showing upstream errors', async () => {
    rt = await loadIndicator({role:'chrome'});
    const sock = rt.sockets[0];
    sock.open();
    const diagnostic = payload => sock.onmessage({data:JSON.stringify({type:'proxy_diagnostic',payload})});
    const toast = rt.root.querySelector('#__devtool-micro-toast');
    const before = toast.textContent;
    diagnostic({event:'client_canceled',level:'info',message:'Client canceled the request'});
    expect(toast.textContent).toBe(before);
    diagnostic({event:'connection_refused',level:'error',message:'Upstream refused'});
    expect(toast.textContent).toContain('Upstream refused');
  });

  it('keeps the message, attachments and panel when the socket is not open', async () => {
    rt = await loadIndicator();
    const { ind, root } = rt;
    expect(rt.sockets[0].readyState, 'socket still CONNECTING').toBe(0);
    const { textarea, send } = compose(ind, root);
    send.click();

    expect(textarea.value).toBe('please fix the header');
    expect(ind.state.attachments).toHaveLength(1);
    expect(ind.state.isExpanded).toBe(true);
    const row = root.querySelector('.__devtool-thread-msg');
    expect(row.getAttribute('data-status')).toBe('failed');
    expect(row.textContent).toMatch(/not sent.*not connected/i);
  });

  it('clears the draft and stays open after a send the socket accepted', async () => {
    rt = await loadIndicator();
    const { ind, root } = rt;
    rt.sockets[0].open();
    const { textarea, send } = compose(ind, root);
    send.click();

    expect(rt.sockets[0].sent.filter((m) => m.type === 'panel_message')).toHaveLength(1);
    expect(textarea.value).toBe('');
    expect(ind.state.attachments).toHaveLength(0);
    expect(ind.state.isExpanded).toBe(true);
  });
});
