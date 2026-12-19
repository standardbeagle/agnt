// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { focusInspectRows, loadModules, moduleOrder, withLazyEditor } from './load-bundle.js';

const scripts = new Map();
let rt;
afterEach(() => {
  rt.window.__devtool_board.close();
  rt.close();
});

async function open() {
  rt = loadModules(withLazyEditor(moduleOrder()).filter(n =>
    /^(core|frames|ui-kit|ui-tokens|shadow-root|page-dom|utils|board|board-place|sketch|style-editor-loader|style-editor|toast)$/.test(n)), {
    scripts,
    html: '<main id="list"><p id="a">First</p><p id="b">Second</p></main>',
    before(w) {
      w.Element.prototype.getBoundingClientRect = () => new w.DOMRect(0, 0, 200, 120);
    }
  });
  const w = rt.window, se = w.__devtool_style_editor, B = w.__devtool_board;
  await focusInspectRows(w, []);
  for (const file of ['style-editor-ext-source','board-snapshot','style-editor-ext-board-inspect']) rt.runScript(file);
  const list = w.document.getElementById('list'), root = w.__devtoolGetMountRoot();
  se.open(list);
  expect(root.querySelector('[data-layers-button],[data-layout-move-grip]')).toBeNull();
  root.querySelector('#__devtool-style-redesign-btn').click();
  await vi.waitFor(() => expect(B.isOpen()).toBe(true));
  const panel = w.document.querySelector('[data-agnt-board]').shadowRoot;
  return {w, B, se, list, panel, rows: () => [...panel.querySelectorAll('[aria-label=Layers] > div')]};
}

it('selects a nested snapshot layer and keeps the live list untouched during Arrange, undo and redo', async () => {
  const {B, se, list, panel, rows} = await open();
  const original = B.current().root;
  expect(rows().map(r => r.textContent)).toEqual(['main', 'p · First', 'First', 'p · Second', 'Second']);
  rows()[1].click();
  expect(rows()[1].classList.contains('sel')).toBe(true);
  const down = [...panel.querySelectorAll('button')].find(b => b.textContent === '↓ Down');
  down.click();
  expect(rows()[3].classList.contains('sel')).toBe(true);
  expect(B.current().root.children[1]).toEqual(original.children[0]);
  B.undo();
  expect(B.current().root).toEqual(original);
  B.redo();
  expect(B.current().root.children[1]).toEqual(original.children[0]);
  expect(list.firstElementChild.id).toBe('a');
  expect(se.getChanges()).toEqual([]);
});

it('keeps layout changes on the board after the live list changes', async () => {
  const {B, list, panel, rows} = await open();
  rows()[3].click();
  const up = [...panel.querySelectorAll('button')].find(b => b.textContent === '↑ Up');
  up.click();
  list.replaceChildren('Updated');
  expect(B.current().root.children[0].children[0].text).toBe('Second');
  B.close();
  expect(list.textContent).toBe('Updated');
});
