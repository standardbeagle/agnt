// Runs inside use_figma. B is the transported bundle {runner, read, plans, imgs}; `step` picks the stage.
// Chunked build of the pricing card with a lost result, then the designer edits. Reads are stored as shared
// plugin data on the staging page, so that REST (plugin_data=shared) can fetch them without the AI's context.
async function e2e(figma, B, step, pageId) {
  const AF = Object.getPrototypeOf(async function () {}).constructor
  const build = await new AF('figma', B.runner + '\nreturn build')(figma)
  const read = await new AF('figma', B.read + '\nreturn read')(figma)
  const full = B.plans.page, marker = 'e2e1'
  const card = full.root.children.find(c => c.name === 'pricing')
  const used = JSON.stringify(card), need = new Set()
  const add = d => { const v = full.vars.find(x => x.declId === d); if (v && !need.has(d)) { need.add(d); if (v.aliasOf) add(v.aliasOf) } }
  full.vars.forEach(v => used.includes(JSON.stringify(v.declId)) && add(v.declId))
  const plan = { ...full, name: 'e2e card', vars: full.vars.filter(v => need.has(v.declId)) }
  const page = pageId ? await figma.getNodeByIdAsync(pageId) : figma.createPage()
  await figma.setCurrentPageAsync(page)
  const get = k => JSON.parse(page.getSharedPluginData('agnt', k) || 'null')
  const put = (k, v) => page.setSharedPluginData('agnt', k, JSON.stringify(v))
  const own = () => page.findAll(n => n.getSharedPluginData('agnt', 'x') === marker)
  const split = 3 // children of the card in the first chunk
  if (step === 'chunk1') {
    page.name = 'e2e'
    const r = await build({ ...plan, root: { ...card, children: card.children.slice(0, split) } }, { parent: page, images: B.imgs, marker })
    put('r1', r)
    return { page: page.id, n: r.count, errors: r.errors, subst: r.subst }
  }
  const r1 = get('r1'), shell = await figma.getNodeByIdAsync(r1.map[card.id])
  async function chunk2() {
    // recovery first: anything this chunk already made carries its plan id and the export marker
    const ids = new Set(); (function walk(p) { ids.add(p.id); p.children?.forEach(walk) })({ children: card.children.slice(split) })
    const there = own().filter(n => ids.has(n.getSharedPluginData('agnt', 'p')))
    if (there.length) return { recovered: true, map: Object.fromEntries(there.map(n => [n.getSharedPluginData('agnt', 'p'), n.id])), count: there.length, expected: ids.size - 1 }
    const map = {}; const errors = []
    for (const c of card.children.slice(split)) { const r = await build({ ...plan, root: c }, { parent: shell, images: B.imgs, marker, vars: r1.vars }); Object.assign(map, r.map); errors.push(...r.errors) }
    return { recovered: false, map, errors, count: Object.keys(map).length, expected: ids.size - 1 }
  }
  if (step === 'chunk2-throw') { const r = await chunk2(); throw new Error('injected after building ' + r.count + ' nodes') }
  if (step === 'chunk2-lost') { const r = await chunk2(); return { lost: 'result withheld', recovered: r.recovered } }
  if (step === 'chunk2-retry') {
    const r = await chunk2()
    put('map', { map: { ...r1.map, ...r.map }, vars: r1.vars })
    put('plan', { ...plan, root: card })
    const tags = own().map(n => n.getSharedPluginData('agnt', 'p'))
    return { recovered: r.recovered, count: r.count, expected: r.expected, errors: r.errors, total: tags.length, duplicates: tags.length - new Set(tags).size, children: shell.children.map(c => c.name) }
  }
  if (step === 'baseline') { put('base', await read(shell)); return { nodes: get('base').length, bytes: JSON.stringify(get('base')).length } }
  if (step === 'reread') { put('same', await read(shell)); return { nodes: get('same').length } }
  if (step === 'edit') {
    const m = get('map').map, node = async name => { let id; (function f(p) { if (p.name === name && !id) id = m[p.id]; p.children?.forEach(f) })(card); return figma.getNodeByIdAsync(id) }
    const plan = await node('card__plan'), actions = await node('card__actions'), price = await node('card__price')
    plan.fills = [{ type: 'SOLID', color: { r: 1, g: .9, b: .6 } }]
    actions.itemSpacing = 24
    price.name = 'Price row'
    const brand = await figma.variables.getVariableByIdAsync(r1.vars[full.vars.find(v => v.name === 'color/brand').declId])
    const col = await figma.variables.getVariableCollectionByIdAsync(brand.variableCollectionId)
    brand.setValueForMode(col.defaultModeId, { r: 0, g: .5, b: .5 })
    put('edited', await read(shell))
    return { mutatedNodeIds: [plan.id, actions.id, price.id], variable: brand.id }
  }
}
