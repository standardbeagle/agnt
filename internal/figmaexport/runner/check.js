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
    const runs = n.getStyledTextSegments(['fontName', 'fontSize'])
    row.push(
      sum(n.characters),
      runs.map(r => [r.start, r.fontName.family, r.fontName.style, r.fontSize])
    )
  }
  rows.push(row.concat([b.x - origin.x, b.y - origin.y, b.width, b.height]))
}
return save({ rows })
