async function target() {
  let n = P.page && (await find(P.page))
  while (n && n.type !== 'PAGE') n = n.parent
  if (!n && P.page)
    throw Error('The page or layer in the Figma link no longer exists. Discard this export, copy the link again and send again.')
  return n || figma.root.children[0]
}
await figma.loadFontAsync(regular)
const available = await figma.listAvailableFontsAsync()
function resolve(spec) {
  const norm = s => s.toLowerCase().replace(/[\s-]/g, '')
  const weights = {
    thin: 100,
    extralight: 200,
    ultralight: 200,
    light: 300,
    regular: 400,
    normal: 400,
    book: 400,
    '': 400,
    medium: 500,
    semibold: 600,
    demibold: 600,
    bold: 700,
    extrabold: 800,
    ultrabold: 800,
    black: 900,
    heavy: 900
  }
  for (const family of [...spec.families, 'Inter']) {
    let best,
      distance = Infinity
    for (const { fontName: f } of available) {
      if (norm(f.family) !== norm(family)) continue
      const style = norm(f.style)
      const italic = /italic|oblique/.test(style)
      const weight = weights[style.replace(/italic|oblique/g, '')]
      const d = (italic === spec.italic ? 0 : 2000) + (weight ? Math.abs(weight - spec.weight) : 1000)
      if (d < distance) {
        best = f
        distance = d
      }
    }
    if (best)
      return {
        family: best.family,
        style: best.style,
        why: norm(family) !== norm(spec.families[0]) ? 'family' : distance ? 'weight' : 'exact'
      }
  }
  throw Error('No available font for ' + spec.families.join(', '))
}
const fonts = P.fonts.map(resolve)
const x = page.children.reduce((m, n) => Math.max(m, n.x + n.width), 0) + 200
notes = mark(figma.createFrame(), 'notes', 'notes')
notes.name = 'agnt: what did not map'
notes.x = x + P.width + 80
notes.y = 0
notes.resize(480, 120)
notes.clipsContent = false
const line = mark(figma.createText(), 'status', 'notes', notes)
line.fontName = regular
line.characters = 'Incomplete: agnt is still building ' + P.name + '. Do not edit yet.'
notes.appendChild(line)
notes.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }]
notes.layoutMode = 'VERTICAL'
notes.resize(480, 120)
notes.layoutSizingVertical = 'HUG'
notes.paddingTop = notes.paddingBottom = notes.paddingLeft = notes.paddingRight = 24
notes.itemSpacing = 16
line.textAutoResize = 'HEIGHT'
line.layoutSizingHorizontal = 'FILL'
stage = mark(figma.createFrame(), 'staging', 'staging')
stage.name = 'agnt export ' + P.suffix + ' - building, do not edit'
stage.resize(Math.max(0.01, P.width), Math.max(0.01, P.height))
stage.clipsContent = false
stage.fills = []
stage.x = x
stage.y = 0
const holder = mark(figma.createFrame(), 'holder', 'holder', stage)
stage.appendChild(holder)
holder.fills = []
holder.x = -150
const resources = {
  notes: notes.id,
  statusLine: line.id,
  staging: stage.id,
  holder: holder.id,
  images: {},
  collection: '',
  vars: {}
}
for (const id of P.images) {
  const rect = mark(figma.createRectangle(), id, 'image', holder)
  rect.name = id
  rect.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }]
  holder.appendChild(rect)
  resources.images[id] = rect.id
}
if (P.vars.length) {
  const c = mark(api.createVariableCollection('agnt / ' + P.name + ' \u00b7 ' + P.suffix), 'collection', 'collection')
  resources.collection = c.id
  const vars = new Map()
  for (const v of P.vars) {
    const variable = mark(api.createVariable(v.name, c, v.type), v.declId, 'variable')
    variable.scopes = v.type === 'COLOR' ? ['ALL_FILLS', 'STROKE_COLOR'] : ['GAP', 'WIDTH_HEIGHT']
    variable.description = v.description
    vars.set(v.declId, variable)
    resources.vars[v.declId] = variable.id
  }
  for (const alias of [false, true])
    for (const v of P.vars)
      if (!!v.aliasOf === alias) {
        vars
          .get(v.declId)
          .setValueForMode(c.defaultModeId, alias ? api.createVariableAlias(vars.get(v.aliasOf)) : v.value)
      }
}
put(figma.root, marker, page.id)
return save({ resources, fonts })
