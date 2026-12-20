const component = await find(P.root),
  holder = await find(P.holder),
  line = await find(P.line)
if (
  !owned(component) ||
  !owned(holder) ||
  !owned(line) ||
  get(line, 'p') !== 'status' ||
  get(component, 'p') !== P.rootPlan ||
  get(holder, 'p') !== 'holder' ||
  line.parent.id !== notes.id ||
  stage.children.length !== 2 ||
  component.parent.id !== stage.id ||
  holder.parent.id !== stage.id
)
  fail('staging contents')
if (
  holder.children.length !== P.images.length ||
  holder.children.some(n => !owned(n) || !P.images.includes(n.id) || n.children?.length)
)
  fail('image holder')
await figma.loadFontAsync(regular)
// use_figma keeps all of a script's changes or none, so a stop below leaves the staging frame as it was.
const x = stage.x,
  y = stage.y
page.appendChild(component)
component.x = x
component.y = y
stage.remove()
notes.x = x + component.width + 80
notes.y = y
line.characters = "Complete. Built by agnt from the page's HTML and CSS."
put(figma.root, marker, 'finished')
return save({ component: component.id, notes: notes.id })
