const anchor = (P.notes && (await find(P.notes))) || (P.stage && (await find(P.stage)))
// Without an id, the first step's frames can be on any page.
for (const candidate of anchor ? [anchor.parent] : figma.root.children) {
  if (candidate.type !== 'PAGE') fail('page')
  page = candidate
  await figma.setCurrentPageAsync(page)
  if (page.children.some(owned)) break
}
const roots = page.children.filter(n => owned(n) && ['staging', 'notes'].includes(get(n, 'p')))
const collections = (await api.getLocalVariableCollectionsAsync()).filter(owned)
if (collections.length > 1 || new Set(roots.map(n => get(n, 'p'))).size !== roots.length) fail('export')
// The last step ran but its result was lost. Nothing is removed, and that step can now report it.
if (roots.some(n => get(n, 's:finish'))) return result({ finished: true })
if (page.children.some(n => owned(n) && !roots.some(r => r.id === n.id))) fail('moved layers')
if (roots.length === 1 || (!roots.length && collections.length)) fail('missing staging or notes')
function inspect(n) {
  if (!owned(n)) fail('foreign content ' + n.id)
  for (const child of n.children || []) inspect(child)
}
for (const n of roots) {
  const expected = get(n, 'p') === 'notes' ? P.notes : P.stage
  if (expected && n.id !== expected) fail(n.id)
  inspect(n)
}
for (const c of collections) {
  if (P.collection && c.id !== P.collection) fail(c.id)
  for (const id of c.variableIds) if (!owned(await api.getVariableByIdAsync(id))) fail(id)
}
for (const n of roots) n.remove()
for (const c of collections) c.remove()
return result({ discarded: true })
