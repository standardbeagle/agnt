page = await target()
await figma.setCurrentPageAsync(page)
const roots = page.children.filter(n => owned(n) && ['staging', 'notes'].includes(get(n, 'p')))
const collections = (await api.getLocalVariableCollectionsAsync()).filter(owned)
if (collections.length > 1 || new Set(roots.map(n => get(n, 'p'))).size !== roots.length) fail('export')
if (page.children.some(n => owned(n) && !roots.some(r => r.id === n.id)) || roots.some(n => get(n, 's:finish')))
  fail('finished export')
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
