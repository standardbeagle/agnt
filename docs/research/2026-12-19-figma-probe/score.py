"""score.py <snapshot.json> <REST nodes json> <root id>  - scores a Figma tree against the DOM it came from.
Flex/grid containers are paired with the frames that share their box (1px); elements are 'findable' when exactly one
non-text layer shares their box. Structure is compared with CSS, never with pixels."""
import json, re, sys
snap = json.load(open(sys.argv[1])); tree = json.load(open(sys.argv[2]))['nodes'][sys.argv[3]]['document']
px = lambda v: float(re.match(r'-?[\d.]+', v or '0')[0]) if re.match(r'-?[\d.]+', v or '') else 0
O = tree['absoluteBoundingBox']; layers = []
def walk(n, parent=None):
    b = n.get('absoluteBoundingBox')
    if b: layers.append((n, (b['x']-O['x'], b['y']-O['y'], b['width'], b['height']), parent))
    if n['type'] != 'FRAME' or n['name'] != 'Icon':
        for c in n.get('children', []): walk(c, n)
walk(tree)
els = []
def dom(n, parent=None):
    if 'tag' not in n: return
    els.append((n, parent)); [dom(c, n) for c in n.get('children', [])]
dom(snap['root'])
near = lambda a, b: all(abs(x-y) <= 1.5 for x, y in zip(a, b))
flex = ok = grids = gok = spans = 0; none = []; many = []; one = 0; bad = []
for n, parent in els:
    b = n['box']; box = (b['x'], b['y'], b['w'], b['h']); c = n['css']; label = '.'.join([n['tag']] + n['classes'])
    if n['tag'] in ('circle', 'path', 'strong', 'a') and parent['css']['display'] == 'block': continue
    hits = [l for l in layers if l[0]['type'] != 'TEXT' and near(l[1], box)]
    if not hits: none.append(label)
    elif len(hits) > 1: many.append(label)
    else: one += 1
    if 'flex' in c['display']:
        flex += 1; row = c['flex-direction'].startswith('row'); want = 'HORIZONTAL' if row else 'VERTICAL'
        gap = px(c['column-gap' if row else 'row-gap']); pads = [px(c['padding-'+s]) for s in ('top', 'right', 'bottom', 'left')]
        kids = [k for k in n['children'] if 'tag' in k or k.get('text', '').strip()]
        def good(h):
            return h.get('layoutMode') == want and (len(kids) < 2 or abs(h.get('itemSpacing', 0)-gap) < .5) and \
                all(abs(h.get(k, 0)-p) < .5 for k, p in zip(('paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'), pads))
        if any(good(h[0]) for h in hits): ok += 1
        else: bad.append((label, [(h[0]['name'], h[0].get('layoutMode', 'NONE'), h[0].get('itemSpacing')) for h in hits]))
    if 'grid' in c['display']:
        grids += 1; g = [h[0] for h in hits if h[0].get('layoutMode') == 'GRID']; gok += bool(g)
        print('grid', label, 'authored', n['declared']['grid-template-columns']['value'], '->', g and (g[0]['gridColumnCount'], g[0]['gridColumnsSizing'].strip(), 'spans', [(k.get('gridRowSpan'), k.get('gridColumnSpan')) for k in g[0]['children']]))
print(f'flex {ok}/{flex} = {100*ok/flex:.1f}%', 'misses', bad); print(f'grid {gok}/{grids}')
print(f'elements: {one} unique, {len(many)} ambiguous {many}, {len(none)} without a layer {none}')
names = [l[0]['name'] for l in layers if l[0]['type'] != 'TEXT']; print('names', {k: names.count(k) for k in dict.fromkeys(names)})
bound = sum(bool(l[0].get('boundVariables')) for l in layers); print('layers', len(layers), 'bound to variables', bound)
