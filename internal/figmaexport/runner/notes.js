await figma.loadFontAsync(regular)
await figma.loadFontAsync(bold)
if (P.first) {
  if (notes.children.length !== 1 || !owned(notes.children[0]) || get(notes.children[0], 'p') !== 'status')
    fail('notes contents')
}
for (const [id, label] of P.annotate) {
  const node = await find(id)
  if (!owned(node)) fail(id)
  node.annotations = [{ label }]
}
const ids = {}
for (const [p, chars, size, strong, links] of P.blocks) {
  const t = mark(figma.createText(), p, 'notes', notes)
  ids[p] = t.id
  notes.appendChild(t)
  t.fontName = regular
  t.fontSize = size
  t.characters = chars
  if (strong) t.setRangeFontName(0, strong, bold)
  for (const [start, end, layer] of links) {
    t.setRangeHyperlink(start, end, { type: 'NODE', value: layer })
    t.setRangeTextDecoration(start, end, 'UNDERLINE')
  }
  t.lineHeight = { unit: 'PERCENT', value: 145 }
  t.textAutoResize = 'HEIGHT'
  t.layoutSizingHorizontal = 'FILL'
}
return save({ ids })
