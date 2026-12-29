// @vitest-environment node
// The style editor's parts meet only through what each returns
// (style-editor/parts.js). A name that is missing there is undefined until
// somebody uses that control, so check the names here.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCRIPTS_DIR, styleEditorParts } from './load-bundle.js';

const camel = (name) => name.replace(/-(\w)/g, (_, c) => c.toUpperCase());

const parts = styleEditorParts().filter((file) => file !== 'style-editor/parts.js').map((file) => {
  const src = readFileSync(join(SCRIPTS_DIR, file), 'utf8');
  const head = src.match(/__devtool_style_editor_part\('([\w-]+)', \[([\s\S]*?)\], function\(([\s\S]*?)\) \{/);
  if (!head) throw new Error(`${file} defines no part`);
  const names = (list) => list.split(',').map((s) => s.trim().replace(/'/g, '')).filter(Boolean);
  // The interface is the last return of the part, one "name: value" a line.
  const offers = src.slice(src.lastIndexOf('\n  return {')).match(/^    (\w+):/gm) || [];
  return { file, src, name: head[1], takes: names(head[2]), args: names(head[3]), offers: new Set(offers.map((o) => o.trim().slice(0, -1))) };
});
const byName = new Map(parts.map((p) => [p.name, p]));

describe('style editor parts', () => {
  it('stand in the file of their name and call what they take by its name', () => {
    for (const p of parts) {
      expect(p.file).toBe(p.name === 'editor' ? 'style-editor.js' : `style-editor/${p.name}.js`);
      expect(p.args).toEqual(p.takes.map(camel));
    }
  });

  it('use only what the part they take offers', () => {
    const missing = [];
    let uses = 0;
    for (const p of parts) {
      for (const taken of p.takes) {
        for (const [, member] of p.src.matchAll(new RegExp(`(?<![\\w.'-])${camel(taken)}\\.(\\w+)`, 'g'))) {
          uses++;
          if (!byName.get(taken)?.offers.has(member)) missing.push(`${p.name} uses ${taken}.${member}`);
        }
      }
    }
    expect(uses).toBeGreaterThan(100);
    expect(missing).toEqual([]);
  });

  it('read a value while being built only from a part built before', () => {
    const early = [];
    parts.forEach((p, i) => {
      for (const [, arg] of p.src.matchAll(/^  var \w+ = (\w+)\.\w+;$/gm)) {
        const at = parts.findIndex((q) => camel(q.name) === arg);
        if (at >= i) early.push(`${p.name} reads ${arg}`);
      }
    });
    expect(early).toEqual([]);
  });
});
