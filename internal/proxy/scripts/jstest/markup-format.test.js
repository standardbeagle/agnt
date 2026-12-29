// @vitest-environment node
import {readFileSync} from 'node:fs';
import {it, expect, afterEach} from 'vitest';
import {loadIndicator} from './load-bundle.js';

const read = file => readFileSync(new URL('../../../../' + file, import.meta.url), 'utf8');
const schema = JSON.parse(read('internal/provenance/markup.schema.json'));

// Evaluate the small subset of JSON Schema used by markup.schema.json.
function valid(value, s = schema) {
  if (s.$ref) return valid(value, schema.$defs[s.$ref.split('/').pop()]);
  if (s.allOf && !s.allOf.every(child => valid(value, child))) return false;
  if (s.anyOf && !s.anyOf.some(child => valid(value, child))) return false;
  if (s.not && valid(value, s.not)) return false;
  if ('const' in s && value !== s.const) return false;
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' :
    Number.isInteger(value) ? 'integer' : typeof value;
  if (s.type && type !== s.type) return false;
  if (type === 'object') {
    if (s.required?.some(k => !Object.hasOwn(value, k))) return false;
    return Object.entries(value).every(([key, v]) => Object.hasOwn(s.properties || {}, key)
      ? valid(v, s.properties[key]) : s.additionalProperties !== false);
  }
  if (type === 'array') return !(value.length < s.minItems || value.length > s.maxItems)
    && (!s.items || value.every(item => valid(item, s.items)));
  if (type === 'string') return !(value.length < s.minLength);
  return !(value < s.minimum);
}

it('checks all three snapshot records and rejects misplaced notes and impossible counts', () => {
  const nodes = JSON.parse(read('internal/provenance/testdata/markup-snapshot.json'));
  expect(nodes).toHaveLength(3);
  for (const node of nodes) expect(valid(node)).toBe(true);
  nodes[2].enclosing.notes = nodes[2].notes;
  expect(valid(nodes[2])).toBe(false);
  nodes[0].line.items.push(nodes[0].line.items[0]);
  expect(valid(nodes[0])).toBe(false);
});

let rt;
afterEach(() => rt?.close());

it('matches the Go markup and token lines in element and style attachments', async () => {
  rt = await loadIndicator();
  const {ind, root, sockets} = rt;
  sockets.forEach(s => s.open());
  ind.togglePanel(true);
  let expected = '';
  for (const name of ['mapped','inferred','candidates','not-found','no-project','content','tokens',
    'partial','partial-total','partial-miss','partial-shared','theme-notes','theme-assumed','content-enclosing','tokens-variations','tokens-error','wordpress-plugin']) {
    const base = 'internal/agentmsg/testdata/style-edit/markup-' + name;
    const data = JSON.parse(read(base + '.json'));
    expect(valid(data.markup), name).toBe(true);
    const lines = read(base + '.txt');
    expected += lines;
    ind.addAttachment('element', data);
    for (const format of [ind.formatStyleEdit, ind.formatStyleRuleEdit]) {
      const block = format(data);
      expect(block.split('\n').filter(l => /^  (markup|tokens):/.test(l))).toEqual(lines ? [lines.split('\n')[0]] : []);
    }
  }
  root.querySelector('.__devtool-send').click();
  const sent = sockets.flatMap(s => s.sent).find(m => m.type === 'panel_message');
  expect(sent.data.payload.message.match(/^  (?:markup|tokens):.*\n/gm).join('')).toBe(expected);
});

it('includes markup when creating a rule', async () => {
  rt = await loadIndicator();
  const base = 'internal/agentmsg/testdata/style-edit/markup-new-rule';
  const data = JSON.parse(read(base + '.json'));
  expect(valid(data.markup)).toBe(true);
  const block = rt.ind.formatStyleNewRule(data);
  expect(block).toMatch(/^style-new-rule:/);
  expect(block.match(/^  markup:.*\n/gm)).toEqual([read(base + '.txt')]);
});
