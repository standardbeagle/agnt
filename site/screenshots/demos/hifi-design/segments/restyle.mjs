// The edit the scripted AI makes to the saved board, on the design's own data:
// brand colours as tokens, the title over the user's picture, and the
// component's look. Returns nothing; doc is changed in place.
export const NAVY = '#12324a', CORAL = '#c8401c', ROUND = '16px';

export function restyle(doc) {
  Object.assign(doc.tokens, {
    'color.primary': NAVY, 'color.text': NAVY, 'color.muted': '#4a6172',
    'color.canvas': '#e9f1f5', 'color.border': '#d3e0e8', 'radius.md': ROUND,
  });
  // The title moves onto the picture.
  const kids = doc.root.children;
  const photo = kids.find((n) => n.kind === 'image'), title = kids.find((n) => n.id === 'h');
  if (!photo || !title) throw new Error('restyle: the board needs a picture and its title');
  photo.style = {gridArea: '1 / 1', height: '236px', objectFit: 'cover', borderRadius: ROUND};
  title.style = {color: '#ffffff', fontSize: '40px', lineHeight: '1.1'};
  const hero = {id: 'hero', kind: 'frame', name: 'Hero', style: {display: 'grid'}, children: [photo, {
    id: 'herotext', kind: 'frame', name: 'Title', children: [title,
      {id: 'herosub', kind: 'text', text: 'Three crossings left. Bikes travel free.', style: {color: '#e3eef3', fontSize: '17px'}}],
    style: {gridArea: '1 / 1', display: 'flex', flexDirection: 'column', justifyContent: 'flex-start', gap: '4px', position: 'relative',
      padding: '22px 26px', borderRadius: ROUND, backgroundImage: 'linear-gradient(100deg, rgba(9,28,43,.78) 8%, rgba(9,28,43,.42) 38%, rgba(9,28,43,0) 62%)'},
  }]};
  kids.splice(kids.indexOf(photo), 1);
  kids.splice(kids.indexOf(title), 1, hero);
  const grid = kids.find((n) => n.id === 'grid');
  Object.assign(grid.style, {margin: '-58px 16px 0', position: 'relative', zIndex: '1'});
  // The component: one edit, every crossing.
  const comp = Object.values(doc.components || {})[0];
  if (!comp || comp.name !== 'Crossing') throw new Error('restyle: the board has no Crossing component');
  Object.assign(comp.root.style, {boxShadow: '0 12px 28px rgba(18,50,74,.18)', borderColor: 'transparent'});
  const btn = comp.root.children.find((c) => c.stencil === 'button');
  btn.variant = 'primary';
  Object.assign(btn.style, {backgroundColor: CORAL, borderColor: CORAL, marginTop: '6px'});
}
