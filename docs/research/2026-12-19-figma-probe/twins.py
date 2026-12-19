"""twins.py <snapshot dir> <REST nodes json>... -- <page>=<node id>...  - are a twin pair's trees distinct, and does each
match its own markup? Signature = type, layout mode, gap, image fill, bound fields and position, without names or sizes."""
import json, sys
i = sys.argv.index('--'); docs = {}
for f in sys.argv[2:i]: docs.update({k: v['document'] for k, v in json.load(open(f))['nodes'].items()})
ids = dict(a.split('=') for a in sys.argv[i+1:])
def body(n): return n if n['name'].lower() == 'body' else next(filter(None, map(body, n.get('children', []))), None)
def sig(n):
    s = n['type'][:5] + ('' if n['type'] == 'TEXT' else ':' + n.get('layoutMode', 'NONE')[:4])
    if n.get('itemSpacing'): s += f" gap{n['itemSpacing']:g}"
    if any(p['type'] == 'IMAGE' for p in n.get('fills', [])): s += ' IMG'
    if n.get('boundVariables'): s += ' var'
    if n.get('layoutPositioning') == 'ABSOLUTE': s += ' abs'
    if n.get('sharedPluginData', {}).get('agnt', {}).get('r') == 'generated': s += ' generated'
    k = [sig(c) for c in n.get('children', [])]
    return s + (' [' + ', '.join(k) + ']' if k else '')
def names(n): return [n['name']] * (n['type'] != 'TEXT') + [x for c in n.get('children', []) for x in names(c)]
def facts(page):
    s = json.load(open(f'{sys.argv[1]}/{page}.json'))['root']; f = dict(elements=0, pseudo=0, grid=0, flex=0, vars=0)
    def w(n):
        if 'tag' not in n: return
        f['elements'] += 1; f['pseudo'] += bool(n.get('before')) + bool(n.get('after')); d = n['css']['display']
        f['grid'] += 'grid' in d; f['flex'] += 'flex' in d; f['vars'] += sum('varDecl' in v and 'inheritedFrom' not in v for v in n['declared'].values())
        [w(c) for c in n.get('children', [])]
    w(s); return f
pages = list(ids)
for a, b in zip(pages[::2], pages[1::2]):
    A, B = body(docs[ids[a]]), body(docs[ids[b]])
    print(f'{a} / {b}: structure', 'SAME' if sig(A) == sig(B) else 'distinct', '| names', 'same' if names(A) == names(B) else 'differ')
    for p, n in ((a, A), (b, B)):
        wrap = sum(x == 'margin' or x.endswith(':margin') for x in names(n))
        print('   ', p, facts(p), f'-> element layers {len(names(n)) - wrap}, wrappers {wrap}:', sig(n), names(n))
