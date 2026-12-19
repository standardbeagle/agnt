const root = await find(P.root)
if (!owned(root)) fail(P.root)
const origin = root.absoluteBoundingBox
const rows = []
for (const [p, id] of P.rows) {
  const n = await find(id)
  if (!owned(n) || get(n, 'p') !== p) fail(id)
  const b = n.absoluteBoundingBox
  const row = [p]
  if (n.type === 'TEXT') {
    const runs = n.getStyledTextSegments([
      'fontName',
      'fontSize',
      'textCase',
      'textDecoration',
      'letterSpacing',
      'lineHeight',
      'fills'
    ])
    const first = runs[0] || n
    row.push(sum(n.characters), first.fontName.family, first.fontName.style, first.fontSize, runs.length)
  }
  rows.push(row.concat([b.x - origin.x, b.y - origin.y, b.width, b.height]))
}
return save({ rows })
