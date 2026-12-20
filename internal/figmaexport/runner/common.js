const get = (n, k) => n.getSharedPluginData('agnt', k)
const put = (n, k, v) => n.setSharedPluginData('agnt', k, v)
const owned = n => n && get(n, 'x') === P.x
const mark = (n, p, r, parent) => {
  put(n, 'x', P.x)
  put(n, 'i', n.id)
  put(n, 'k', P.k)
  put(n, 'p', p)
  put(n, 'r', r)
  if (parent) put(n, 'u', get(parent, 'p'))
  return n
}
const find = id => figma.getNodeByIdAsync(id)
const fail = id => {
  throw Error('Ambiguous ownership: missing, moved or duplicated ' + id + '. Nothing was changed.')
}
const api = figma.variables
const regular = { family: 'Inter', style: 'Regular' }
const bold = { family: 'Inter', style: 'Bold' }
const prefix = 'agnt.figma.result/1 ' + P.k + ' ' + h + ' '
const result = data => {
  const json = JSON.stringify(data)
  const value = prefix + sum(json) + ' ' + json
  let bytes = 0
  for (const c of value) {
    const code = c.codePointAt(0)
    bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4
  }
  if (bytes > 64000) throw Error('Figma result exceeds 64000 bytes. Select a smaller component.')
  return value
}
const marker = 'x:' + P.x
let notes, stage, page
const key = 's:' + P.k
function save(data) {
  const out = result(data)
  put(notes, key, out)
  return out
}
async function recover() {
  if (P.notes) {
    notes = await find(P.notes)
    if (!owned(notes) || get(notes, 'p') !== 'notes') fail(P.notes)
    page = notes.parent
  } else {
    const id = get(figma.root, marker)
    if (id === 'finished' || id === 'discarded') throw Error('This export has ended. Prepare a new one.')
    page = id ? await find(id) : await target()
    if (!page) throw Error('The export page was deleted. Discard this export and start again.')
    const hits = page.children.filter(n => owned(n) && get(n, 'p') === 'notes')
    if (hits.length > 1) fail('notes')
    notes = hits[0]
    if (id && !notes) fail('missing notes')
  }
  if (page.type !== 'PAGE') fail('page')
  await figma.setCurrentPageAsync(page)
  if (!notes) {
    if (page.children.some(owned)) fail('missing notes')
    return
  }
  if (page.children.filter(n => owned(n) && get(n, 'p') === 'notes').length !== 1) fail('notes')
  const saved = get(notes, key)
  let data
  if (saved) {
    if (!saved.startsWith(prefix)) fail('step checksum')
    const body = saved.slice(prefix.length)
    const json = body.slice(body.indexOf(' ') + 1)
    if (body !== sum(json) + ' ' + json) fail('saved result')
    data = JSON.parse(json)
  }
  const r = data?.resources
  const finished = data?.component
  const container = finished || P.stage || r?.staging
  if (!container) fail('staging')
  stage = await find(container)
  if (!owned(stage) || stage.parent.id !== page.id || (!finished && get(stage, 'p') !== 'staging')) fail(container)
  if (!finished && page.children.some(n => owned(n) && n.id !== stage.id && n.id !== notes.id)) fail('a copy on the page')
  const layers = new Map(),
    partial = []
  function visit(n, parent) {
    const p = get(n, 'p')
    if (p && !owned(n)) fail(p)
    if (owned(n)) {
      if (get(n, 'i') !== n.id || layers.has(p)) fail(p)
      if (!finished && parent && get(n, 'u') && get(n, 'u') !== get(parent, 'p')) fail(p)
      layers.set(p, n.id)
      if (!data && get(n, 'k') === P.k && n.id !== stage.id && n.id !== notes.id) partial.push(n)
    }
    for (const child of n.children || []) visit(child, n)
  }
  visit(stage)
  visit(notes)
  if (!data) {
    for (const [p, id] of P.all || []) if (layers.get(p) !== id) fail(p)
    for (const [p, id] of P.rows || []) if (layers.get(p) !== id) fail(p)
    for (const f of P.fragments || []) if (layers.get(f.p) !== f.parent) fail(f.p)
    for (const c of P.close || []) if (layers.get(c.id) !== c.runtime) fail(c.id)
    for (const n of partial.reverse()) {
      if (n.children?.length) fail(n.id)
      n.remove()
    }
    return
  }
  const ids = { ...data.nodes, ...data.ids }
  if (r) {
    Object.assign(ids, { notes: r.notes, status: r.statusLine, staging: r.staging, holder: r.holder }, r.images)
    if (r.collection) {
      const collection = await api.getVariableCollectionByIdAsync(r.collection)
      if (!owned(collection) || get(collection, 'i') !== collection.id) fail(r.collection)
      for (const id of Object.values(r.vars)) if (!owned(await api.getVariableByIdAsync(id))) fail(id)
    }
  }
  if (finished) Object.assign(ids, { [P.rootPlan]: finished, notes: data.notes })
  for (const row of P.rows || []) ids[row[0]] = row[1]
  for (const [p, id] of Object.entries(ids)) if (layers.get(p) !== id) fail(p)
  return result({ ...data, recovered: true })
}
const recovered = await recover()
if (recovered) return recovered
