// @vitest-environment node
import {it, expect, vi, afterEach} from 'vitest';
import {loadIndicator} from './load-bundle.js';

const hint = {setting: 'config.annotate = true', file: 'config/development.rb'};
let rt;
afterEach(() => rt?.close());

async function boot(opts) {
  rt = await loadIndicator(opts);
  rt.sockets.forEach(s => s.open());
  rt.ind.togglePanel(true);
  const attach = () => rt.ind.addAttachment('element', {selector: '.card', tag: 'div', markup: {hint}});
  attach();
  attach();
  await Promise.resolve();
  return label => [...rt.root.querySelectorAll('button')].filter(b => b.textContent === label);
}

it('renders once above the message and copies only the setting', async () => {
  const buttons = await boot();
  const copy = buttons('Copy');
  expect(copy).toHaveLength(1);
  const row = copy[0].parentNode;
  expect(row.textContent).toContain('Map elements to templates: config.annotate = true in config/development.rb');
  expect(row.parentNode.nextElementSibling.id).toBe('__devtool-message');
  const writeText = vi.fn();
  Object.defineProperty(rt.win.navigator, 'clipboard', {value: {writeText}});
  copy[0].click();
  expect(writeText).toHaveBeenCalledWith(hint.setting);
});

it('remembers dismissal for this origin and setting in a fresh module', async () => {
  const buttons = await boot();
  buttons('Dismiss')[0].click();
  const saved = {...rt.win.localStorage};
  expect(saved['agnt:provenance-hint-dismissed:http://proxy.test:' + hint.setting]).toBe('1');
  rt.close();
  const fresh = await boot({before(win) { Object.assign(win.localStorage, saved); }});
  expect(fresh('Dismiss')).toHaveLength(0);
  expect(rt.win.__devtool_provenance.hintRow({hint: {...hint, setting: 'another'}})).toBeTruthy();
});

it('shows one message for repeated clipboard failures', async () => {
  const buttons = await boot();
  const copy = buttons('Copy')[0];
  const writeText = vi.fn().mockRejectedValue(new Error('blocked'));
  Object.defineProperty(rt.win.navigator, 'clipboard', {value: {writeText}});
  await Promise.all([copy.onclick(), copy.onclick()]);
  expect(writeText).toHaveBeenCalledTimes(2);
  expect(copy.parentNode.textContent.match(/Clipboard unavailable/g)).toHaveLength(1);
});

it('Ask AI to add it drafts without sending or clearing attachments', async () => {
  const buttons = await boot();
  const button = buttons('Ask AI to add it')[0];
  expect(button.tabIndex).toBe(0);
  button.click();
  await Promise.resolve();
  const draft = 'Please add `config.annotate = true` to `config/development.rb`. It is a development-only setting that lets agnt map page elements to templates. Change nothing else.';
  expect(rt.root.querySelector('#__devtool-message').value).toBe(draft);
  expect(rt.internal.store.message.val).toBe(draft);
  expect(rt.sockets.flatMap(s => s.sent).filter(m => m.type === 'panel_message')).toHaveLength(0);
  expect(rt.ind.state.attachments).toHaveLength(2);
});

it('includes the setting once in a manually sent message', async () => {
  await boot();
  rt.root.querySelector('.__devtool-send').click();
  const {message, attachments} = rt.sockets.flatMap(s => s.sent).find(m => m.type === 'panel_message').data.payload;
  expect(message.split(hint.setting)).toHaveLength(2);
  expect(attachments.map(a => a.data.markup.hint)).toEqual([hint, hint]);
});
