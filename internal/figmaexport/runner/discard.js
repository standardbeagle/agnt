const id = get(figma.root, marker)
if (id === 'discarded') return result({ discarded: true })
const anchor = (P.notes && (await find(P.notes))) || (P.stage && (await find(P.stage)))
if (id === 'finished') {
  if (!anchor)
    throw Error('This export is finished, but its notes frame was deleted. The component stays; delete it in Figma if you do not want it.')
  return result({ finished: true })
}
function stop(n, why) {
  const label = (n.name || get(n, 'p') || n.type) + ' (' + n.id + ')'
  throw Error(label + ' ' + why + '. Nothing was removed. Move your own work out or delete the copy, then discard again.')
}
page = anchor ? anchor.parent : id && (await find(id))
if (page) {
  if (page.type !== 'PAGE') stop(anchor, 'was moved')
  await figma.setCurrentPageAsync(page)
}
const children = page ? page.children : []
const roots = children.filter(n => owned(n) && ['staging', 'notes'].includes(get(n, 'p')))
if (roots.some(n => get(n, 's:finish'))) return result({ finished: true })
for (const n of children) if (owned(n) && !roots.includes(n)) stop(n, 'was moved')
const expected = new Map(P.all)
const seen = new Set()
function inspect(n, parent) {
  if (!owned(n)) stop(n, 'was not added by this export')
  const p = get(n, 'p')
  if (!p || get(n, 'i') !== n.id || seen.has(p) || (expected.has(p) && expected.get(p) !== n.id)) stop(n, 'is a copy')
  if (parent && get(n, 'u') && get(n, 'u') !== get(parent, 'p')) stop(n, 'was moved')
  seen.add(p)
  for (const child of n.children || []) inspect(child, n)
}
for (const n of roots) inspect(n)
// A missing layer may have been deleted or moved outside both frames.
for (const [p, layer] of expected) {
  if (seen.has(p)) continue
  const n = await find(layer)
  if (n) stop(n, 'was moved or changed')
}
const collections = (await api.getLocalVariableCollectionsAsync()).filter(owned)
if (collections.length > 1) stop(collections[1], 'is a duplicate collection')
for (const c of collections) {
  if (get(c, 'i') !== c.id || (P.collection && c.id !== P.collection)) stop(c, 'is a copy')
  for (const id of c.variableIds) if (!owned(await api.getVariableByIdAsync(id))) stop(c, 'contains another variable')
}
for (const n of roots) n.remove()
for (const c of collections) c.remove()
put(figma.root, marker, 'discarded')
return result({ discarded: true })
