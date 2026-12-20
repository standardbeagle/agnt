import fs from 'node:fs'
const input = JSON.parse(fs.readFileSync(0, 'utf8'))
const state = input.state || { next: 1, nodes: {}, root: {} }
const nodes = state.nodes
const loaded = new Set()
let calls = 0,
  page
const key = f => f.family + '/' + f.style
function requireFont(font) {
  if (!loaded.has(key(font))) throw Error('unloaded ' + key(font))
}
const allowed = new Set(
  'name x y width height layoutMode layoutSizingHorizontal layoutSizingVertical layoutPositioning fills strokes clipsContent characters fontName fontSize lineHeight textAutoResize textTruncation maxLines letterSpacing textCase textDecoration textAlignHorizontal annotations opacity rotation effects visible blendMode minWidth minHeight maxWidth maxHeight strokeAlign strokeWeight dashPattern strokesIncludedInLayout gridColumnCount gridRowCount gridRowSizes gridColumnSizes gridColumnGap gridRowGap gridChildHorizontalAlign gridChildVerticalAlign gridColumnSpan gridRowSpan paddingLeft paddingRight paddingTop paddingBottom itemSpacing counterAxisSpacing counterAxisAlignItems counterAxisAlignContent primaryAxisAlignItems layoutWrap itemReverseZIndex scopes description'.split(
    ' '
  )
)
function remove(id) {
  const n = nodes[id]
  if (n.parent) nodes[n.parent].children = nodes[n.parent].children.filter(v => v !== id)
  for (const c of n.children || []) remove(c)
  for (const v of n.variableIds || []) remove(v)
  delete nodes[id]
}
function attach(parent, id) {
  const n = nodes[id]
  if (n.parent) nodes[n.parent].children = nodes[n.parent].children.filter(v => v !== id)
  n.parent = parent
  nodes[parent].children.push(id)
}
function lookup(id) {
  const n = nodes[id]
  if (!n) throw Error('unknown id ' + id)
  return new Proxy(n, {
    get(n, k) {
      switch (k) {
        case 'children':
          return n.children?.map(lookup)
        case 'parent':
          return n.parent && lookup(n.parent)
        case 'setSharedPluginData':
          return (ns, k, v) => {
            if (ns !== 'agnt' || typeof v !== 'string') throw Error('marker')
            n.data[k] = v
          }
        case 'getSharedPluginData':
          return (ns, k) => n.data[k] || ''
        case 'findAll':
          return () => n.children.flatMap(id => [lookup(id), ...(nodes[id].children ? lookup(id).findAll() : [])])
        case 'remove':
          return () => remove(id)
        case 'appendChild':
          return child => attach(id, child.id)
        case 'appendChildAt':
          return (child, row, col) => {
            if (n.layoutMode !== 'GRID' || row >= n.gridRowCount || col >= n.gridColumnCount) throw Error('grid')
            attach(id, child.id)
          }
        case 'resize':
          return (w, h) => {
            n.width = w
            n.height = h
          }
        case 'setBoundVariable':
          return (k, v) => {
            n.binding = v.id
          }
        case 'setValueForMode':
          return (mode, v) => {
            n.value = v
          }
        case 'getStyledTextSegments':
          return () => {
            const at = Array.from({ length: n.characters.length }, () => ({ ...n }))
            for (const [a, b, k, v] of n.ranges || []) for (let i = a; i < b; i++) at[i][k] = v
            const runs = at.map(({ fontName, fontSize }, start) => ({ start, fontName, fontSize }))
            const same = (a, b) => key(a.fontName) === key(b.fontName) && a.fontSize === b.fontSize
            return runs.filter((r, i) => !i || !same(r, runs[i - 1]))
          }
        case 'absoluteBoundingBox': {
          const b = input.boxes?.[n.data.p]
          return b ? { x: b.x, y: b.y, width: b.w, height: b.h } : n
        }
      }
      if (k === 'setRangeHyperlink')
        return (a, b, v) => {
          if (v.type !== 'NODE' || b > n.characters.length) throw Error('link')
          // Seen live: Figma refuses a text layer as the target.
          if (lookup(v.value).type === 'TEXT') throw Error('Invalid hyperlink target node specified')
          ;(n.links ??= []).push([a, b, lookup(v.value).name])
        }
      if (/^setRange(FontName|FontSize|Fills|LineHeight|TextCase|TextDecoration|LetterSpacing)$/.test(k))
        return (a, b, v) => {
          requireFont(n.fontName)
          if (k === 'setRangeFontName') requireFont(v)
          ;(n.ranges ??= []).push([a, b, k[8].toLowerCase() + k.slice(9), v])
        }
      return n[k]
    },
    set(n, k, v) {
      if (!allowed.has(k) && !/^stroke(Top|Left|Right|Bottom)Weight$|^(top|bottom)(Left|Right)Radius$/.test(k))
        throw Error('unknown write ' + k)
      if (n.type === 'TEXT') {
        if (k === 'fontName') requireFont(v)
        if (['characters', 'fontSize', 'lineHeight', 'textDecoration', 'textCase', 'letterSpacing'].includes(k))
          requireFont(n.fontName)
      }
      if (k.startsWith('layoutSizing')) {
        if (!n.parent || (v === 'FILL' && (!nodes[n.parent].layoutMode || nodes[n.parent].layoutMode === 'NONE')))
          throw Error('illegal FILL')
        if (v === 'HUG' && n.type !== 'TEXT' && (!n.layoutMode || !n.children.length)) throw Error('illegal HUG')
      }
      // Seen live: Figma turns a HUG track that carries a value into FIXED.
      if (/^grid(Row|Column)Sizes$/.test(k))
        v = v.map(t => (t.type === 'HUG' && 'value' in t ? { type: 'FIXED', value: t.value } : t))
      if (input.change === 'track' && k === 'gridRowSizes') v = [{ type: 'FIXED', value: 10 }]
      n[k] = v
      return true
    }
  })
}
function create(type, parent = page) {
  const id = '1:' + state.next++
  const n = (nodes[id] = { id, type, data: {}, x: 0, y: 0, width: 100, height: 100 })
  if (['PAGE', 'FRAME'].includes(type)) n.children = []
  if (type === 'COLLECTION') {
    n.variableIds = []
    n.defaultModeId = 'mode'
  }
  if (parent) attach(parent.id, id)
  return lookup(id)
}
if (!input.state) {
  page = create('PAGE')
  create('FRAME').name = 'foreign'
  create('PAGE', null)
}
page = lookup('1:1')
if (input.upload) for (const { id, sha1 } of input.upload) lookup(id).fills = [{ type: 'IMAGE', imageHash: sha1 }]
const target = Object.values(nodes).find(n =>
  input.target === 'vector-part' ? n.data.r === 'vector-part' : input.target && n.data.p === input.target
)
if (input.change === 'outside') {
  let parent = target
  while (parent.parent) parent = nodes[parent.parent]
  attach(parent.id, '1:2')
  attach('1:2', target.id)
}
if (input.change === 'unmark') delete target.data.p
if (input.change === 'delete') remove(target.id)
if (input.change === 'move') attach(Object.values(nodes).find(n => n.data.p === input.to).id, target.id)
if (input.change === 'moveLink') attach('1:3', '1:2')
if (input.change === 'deletePage') remove('1:3')
if (input.change === 'deleteFrames')
  for (const n of Object.values(nodes)) if (['notes', 'staging'].includes(n.data.p)) remove(n.id)
if (input.change === 'foreign') attach(target.id, '1:2')
if (['duplicate', 'replace'].includes(input.change)) {
  const copy = create(target.type, target.parent ? lookup(target.parent) : null)
  nodes[copy.id].data = { ...target.data }
  copy.name = 'Designer copy'
  // Before the original: a search that keeps the last match would miss it.
  if (target.parent) {
    const order = nodes[target.parent].children
    order.unshift(order.pop())
  }
  if (input.change === 'replace') remove(target.id)
}
if (input.change === 'partial' || input.partial) {
  const anchor = Object.values(nodes).find(n => n.data.p === 'notes')
  delete anchor.data['s:' + target.data.k]
}
const before = structuredClone(state)
const figma = {
  root: {
    getSharedPluginData(ns, k) {
      return state.root[ns + '/' + k] || ''
    },
    setSharedPluginData(ns, k, v) {
      if (v === '') delete state.root[ns + '/' + k]
      else state.root[ns + '/' + k] = v
    },
    children: Object.values(nodes)
      .filter(n => n.type === 'PAGE')
      .map(n => lookup(n.id))
  },
  get currentPage() {
    return page
  },
  set currentPage(v) {
    throw Error('currentPage setter')
  },
  async setCurrentPageAsync(p) {
    if (++calls > 1) throw Error('page twice')
    page = p
  },
  async getNodeByIdAsync(id) {
    return nodes[id] ? lookup(id) : null
  },
  createFrame: () => create('FRAME'),
  createRectangle: () => create('RECTANGLE'),
  createNodeFromSvg: () => {
    const svg = create('FRAME')
    create('VECTOR', svg)
    return svg
  },
  createText: () => create('TEXT'),
  async listAvailableFontsAsync() {
    return ['Regular', 'Bold', 'Semi Bold', 'Italic'].map(style => ({ fontName: { family: 'Inter', style } }))
  },
  async loadFontAsync(f) {
    if (f.family !== 'Inter') throw Error('unavailable')
    loaded.add(key(f))
  },
  variables: {
    createVariableCollection(name) {
      const c = create('COLLECTION', null)
      c.name = name
      return c
    },
    createVariable(name, c) {
      const v = create('VARIABLE', null)
      v.name = name
      c.variableIds.push(v.id)
      return v
    },
    createVariableAlias: v => ({ type: 'VARIABLE_ALIAS', id: v.id }),
    async getVariableByIdAsync(id) {
      return lookup(id)
    },
    async getVariableCollectionByIdAsync(id) {
      return lookup(id)
    },
    async getLocalVariableCollectionsAsync() {
      return Object.values(nodes)
        .filter(n => n.type === 'COLLECTION')
        .map(n => lookup(n.id))
    },
    setBoundVariableForPaint: (paint, k, v) => ({ ...paint, binding: v.id })
  }
}
if (input.change === 'reorder') figma.root.children.reverse()
const AsyncFunction = (async () => {}).constructor
try {
  const result = await new AsyncFunction('figma', input.code)(figma)
  console.log(JSON.stringify({ state, result, calls }))
} catch (e) {
  console.log(JSON.stringify({ state: before, changed: JSON.stringify(before) !== JSON.stringify(state), error: String(e.stack), calls }))
}
