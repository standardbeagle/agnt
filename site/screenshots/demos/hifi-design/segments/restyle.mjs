// The edit the scripted AI makes to the saved board, on the design's own data:
// brand colours as tokens, the title over the user's picture, and the
// component's look. Returns nothing; doc is changed in place.
export const NAVY = '#12324a', CORAL = '#c8401c', ROUND = '5px';
// The site's own face, from app/styles.css.
const FACE = 'Lexend, sans-serif';

export function restyle(doc) {
  Object.assign(doc.tokens, {
    'color.primary': NAVY, 'color.text': NAVY, 'color.muted': '#4a6172',
    'color.canvas': '#e9f1f5', 'color.border': '#d3e0e8', 'radius.md': ROUND,
    'font.heading': FACE, 'font.body': FACE,
  });
  // The title moves onto the picture.
  const kids = doc.root.children;
  const photo = kids.find((n) => n.kind === 'image'), title = kids.find((n) => n.id === 'h');
  if (!photo || !title) throw new Error('restyle: the board needs a picture and its title');
  photo.style = {gridArea: '1 / 1', width: '100%', height: '262px', objectFit: 'cover', borderRadius: '0'};
  title.style = {color: '#ffffff', fontSize: '34px', lineHeight: '1.05', letterSpacing: '-.045em'};
  title.at = {tablet: {fontSize: '50px'}};
  const hero = {id: 'hero', kind: 'frame', name: 'Hero', style: {display: 'grid', margin: '-14px -16px 0'}, children: [photo, {
    id: 'herotext', kind: 'frame', name: 'Title', children: [title,
      {id: 'herosub', kind: 'text', text: 'Three crossings left. Bikes travel free.', style: {color: '#e3eef3', fontSize: '15px'}, at: {tablet: {fontSize: '18px'}}}],
    style: {gridArea: '1 / 1', display: 'flex', flexDirection: 'column', justifyContent: 'flex-start', gap: '4px', position: 'relative',
      padding: '24px 30px', backgroundImage: 'linear-gradient(100deg, rgba(9,28,43,.78) 8%, rgba(9,28,43,.42) 38%, rgba(9,28,43,0) 62%)'},
  }]};
  kids.splice(kids.indexOf(photo), 1);
  kids.splice(kids.indexOf(title), 1, hero);
  const grid = kids.find((n) => n.id === 'grid');
  Object.assign(grid.style, {margin: '-72px 14px 0', position: 'relative', zIndex: '1'});
  // The component: one edit, every crossing.
  const comp = Object.values(doc.components || {})[0];
  if (!comp || comp.name !== 'Crossing') throw new Error('restyle: the board has no Crossing component');
  // A ferry ticket: notched at both sides, with a tear line above the button.
  const tear = 'calc(100% - 78px)';
  Object.assign(comp.root.style, {
    borderColor: 'transparent', padding: '14px 18px 18px', gap: '4px',
    background: `repeating-linear-gradient(90deg, #8fa9b8 0 6px, transparent 6px 12px) 0 ${tear} / 100% 2px no-repeat, #ffffff`,
    maskImage: `radial-gradient(circle 9px at 0 ${tear}, transparent 96%, #000), radial-gradient(circle 9px at 100% ${tear}, transparent 96%, #000)`,
    maskComposite: 'intersect',
  });
  comp.root.children.find((c) => c.stencil === 'heading').style = {fontSize: '46px', lineHeight: '1.1', letterSpacing: '-.05em'};
  comp.root.children.find((c) => c.stencil === 'paragraph').style = {fontSize: '15px', margin: '0'};
  const btn = comp.root.children.find((c) => c.stencil === 'button');
  btn.variant = 'primary';
  Object.assign(btn.style, {backgroundColor: CORAL, borderColor: CORAL, marginTop: '30px', fontSize: '17px'});
}
