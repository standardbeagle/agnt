import { agnt, openTab } from './panel.js';

const LABELS = ['Tuesday', 'Thursday', 'Saturday'];

const sketch = (c) => {
  const s = c.app().__devtool_sketch;
  if (!s) throw new Error('the page is still loading. Try again in a second.');
  return s;
};

const openSketch = (c) => {
  if (sketch(c).state.isActive) return;
  openTab(c, 'compose');
  [...c.shell().__devtoolGetMountRoot().querySelectorAll('button.__devtool-tool-btn')].find((b) => b.textContent.trim() === 'Sketch').click();
};

// draw puts three labelled boxes where the page has its to-do.
function draw(c) {
  openSketch(c);
  const s = sketch(c), r = c.app().document.querySelector('#shifts .todo, #shifts .row').getBoundingClientRect();
  const w = (r.width - 48) / 3, base = { strokeColor: s.state.strokeColor, fillColor: 'transparent', strokeWidth: 3, roughness: 1, fontSize: 24, fontFamily: s.state.fontFamily, points: [], rotation: 0, locked: false, opacity: 1 };
  const elements = LABELS.flatMap((text, i) => {
    const x = r.left + i * (w + 24);
    return [
      { ...base, id: 'box' + i, type: 'rectangle', x, y: r.top, width: w, height: r.height, text: '' },
      { ...base, id: 'name' + i, type: 'text', x: x + 20, y: r.top + 20, width: 110, height: 30, text },
    ];
  });
  s.fromJSON({ version: 1, elements });
}

export default {
  app: 'orchard-co-op',
  appTitle: 'Hollin Orchard, a picking co-op',
  docs: { href: '../api/frontend/sketch-mode', text: 'Read about sketching' },
  panels: ['ai', 'files'],
  note: 'This is agnt itself, running in this browser tab. No AI is connected here, so the finished cards were written beforehand. The comparison is measured as you watch.',
  steps: [
    {
      title: 'Find the gap',
      text: ['The orchard’s page has a dashed box where this week’s shifts should go. You could describe what you want there, or you could draw it.'],
      enter: (c) => c.hold('app'),
      actions: [{ label: 'Let’s draw it', run: (c) => { openSketch(c); c.next(); } }],
    },
    {
      title: 'Draw three boxes',
      text: ['Pick the rectangle tool and drag three boxes over the dashed one, a day in each. They snap to the page’s own edges and to each other, so it doesn’t need a steady hand.', 'When it looks right, press Attach sketch.'],
      enter: (c) => c.hold('app'),
      actions: [
        { label: 'Draw them for me', run: (c, tell) => { draw(c); tell('There. Now press Attach sketch, under the page.'); } },
        { label: 'I’ve attached it', plain: true, run: (c) => c.next() },
      ],
    },
    {
      title: 'Send it',
      text: ['The sketch is waiting in agnt’s message box. Add a few words if you like and press Send. On the right you’ll see your AI doesn’t only get a picture: it gets the boxes, their labels, and which part of the page they cover.'],
      enter: (c) => { c.show('ai'); c.hold('side'); },
      actions: [
        { label: 'Open the message box', run: (c) => openTab(c, 'compose') },
        { label: 'Next', plain: true, run: (c) => c.next() },
      ],
    },
    {
      title: 'Hold the build up to the drawing',
      text: ['Here’s the page with the shifts built. agnt lays your sketch back over it and measures how far each box is from what you drew.'],
      enter: (c) => c.hold('app'),
      actions: [{
        label: 'Build it and compare',
        async run(c, tell) {
          agnt(c).ui.togglePanel(false);
          await c.call('edit');
          await c.editor.load();
          await c.reload();
          for (let i = 0; !c.app().__devtool_sketch; i++) { if (i > 100) throw new Error('the page did not come back.'); await new Promise((r) => setTimeout(r, 50)); }
          if (!sketch(c).hasCompare()) { tell('It’s built. Attach a sketch in step 2 to compare it with the page.'); return; }
          c.app().document.querySelector('#shifts').scrollIntoView({ block: 'center' });
          sketch(c).compare(true);
          const { boxes } = sketch(c).compareInfo();
          const built = boxes.filter((b) => b.status === 'built').length;
          document.body.dataset.built = built;
          tell(built === boxes.length ? 'Every box you drew is built where you drew it.' : built + ' of ' + boxes.length + ' boxes are built where you drew them. The labels on the page say how far off each one is.');
        },
      }],
    },
  ],
};
