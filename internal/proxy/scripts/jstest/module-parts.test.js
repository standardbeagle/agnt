// Modules made of several files (module_parts.go, module-parts.js). A part that
// uses something the part it takes does not offer, or is not built yet, fails
// only when that line runs, so the files are checked against each other here.
// The style editor's parts have their own test: inspect-editor-parts.test.js.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SCRIPTS_DIR, loadModules, moduleOrder, partsOf } from './load-bundle.js';

const camel = (name) => name.split('/').pop().replace(/-(\w)/g, (_, c) => c.toUpperCase());
const words = (list) => list.split(',').map((w) => w.trim().replace(/^'|'$/g, '')).filter(Boolean);

const modules = moduleOrder().filter((name) => partsOf(name));

describe.each(modules)('the parts of %s', (module) => {
  // A part calls the module's own file root.
  const alias = (name) => (name === module ? 'root' : camel(name));
  const files = partsOf(module);
  const parts = files.map((file) => {
    const src = readFileSync(join(SCRIPTS_DIR, file), 'utf8');
    const head = src.match(/__devtool_part\('([\w/-]+)', \[([\s\S]*?)\], function\(([\s\S]*?)\) \{/);
    if (!head) throw new Error(`${file} defines no part`);
    const offers = src.slice(src.lastIndexOf('\n  return {')).matchAll(/^    (\w+):/gm);
    return { file, src, name: head[1], takes: words(head[2]), args: words(head[3]), offers: new Set([...offers].map((m) => m[1])) };
  });
  const byName = new Map(parts.map((p) => [p.name, p]));

  it('are named after their files, and every file is listed', () => {
    expect(parts.map((p) => `${p.name}.js`)).toEqual(files);
    const inFolder = readdirSync(join(SCRIPTS_DIR, module)).filter((f) => f.endsWith('.js')).map((f) => `${module}/${f}`);
    expect(inFolder.sort()).toEqual(files.slice(0, -1).sort());
  });

  it('call what they take by its name', () => {
    for (const p of parts) expect(p.args, p.file).toEqual(p.takes.map(alias));
  });

  it('use only what the part they take offers, and all they take', () => {
    const wrong = [];
    for (const p of parts) {
      const code = p.src.replace(/^\s*\/\/.*$/gm, '');
      for (const taken of p.takes) {
        const uses = [...code.matchAll(new RegExp(`(?<![\\w.'-])${alias(taken)}\\.(\\w+)`, 'g'))];
        if (!uses.length) wrong.push(`${p.name} takes ${taken} and does not use it`);
        for (const [, member] of uses) {
          if (!byName.get(taken)?.offers.has(member)) wrong.push(`${p.name} uses ${taken}.${member}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('module-parts.js', () => {
  let rt = null;
  afterEach(() => { if (rt) { rt.close(); rt = null; } });

  const definer = () => {
    expect(existsSync(join(SCRIPTS_DIR, 'module-parts.js'))).toBe(true);
    rt = loadModules(['module-parts']);
    return rt.window.__devtool_part;
  };

  it('lets two parts take each other, and keeps one module out of the next', () => {
    const part = definer();
    let asked;
    part('m/a', ['m/b'], (b) => ({ ask: () => b.answer() }));
    part('m/b', ['m/a'], (a) => { asked = () => a.ask(); return { answer: () => 42 }; });
    part.start();
    expect(asked()).toBe(42);

    part('n/a', ['m/a'], () => ({}));
    expect(() => part.start()).toThrow('Part n/a takes unknown part m/a');
  });

  it('builds nothing when the module is not wanted', () => {
    const part = definer();
    let built = 0;
    part('m/a', [], () => { built++; return {}; });
    part.start(() => false);
    part.start();
    expect(built).toBe(0);
  });

  it('refuses two parts of one name', () => {
    const part = definer();
    part('m/a', [], () => ({}));
    part('m/a', [], () => ({}));
    expect(() => part.start()).toThrow('Part defined twice: m/a');
  });
});
