import { agnt } from './panel.js';

export default {
  app: 'lumen-studio',
  appTitle: 'Lumenfold, a desk lamp launch page',
  docs: { href: '../features/on-page-design', text: 'Read about designing on the page' },
  panels: ['ai', 'files'],
  note: 'This is agnt itself, running in this browser tab. No AI is connected here, so the message stops at the panel on the right.',
  steps: [
    {
      title: 'Pick something you’d change',
      text: ['Every web page has that one thing that bugs you. On this one it might be the purple headline, or the teal “Add to bag” button further down.'],
      enter: (c) => c.hold('app'),
      actions: [{ label: 'Got one', run: (c) => c.next() }],
    },
    {
      title: 'Click it and change it',
      text: ['Turn on Inspect, then click the thing. agnt opens its editor right there on the page: make it smaller, nudge the spacing, pick another color. The page changes as you go.', 'When you like it, press Attach Changes in the editor. It shows you the list first, then you press Attach.'],
      enter: (c) => c.hold('app'),
      actions: [
        { label: 'Turn on Inspect', run: (c) => agnt(c).ui.toggleInspect() },
        { label: 'Next', plain: true, run: (c) => c.next() },
      ],
    },
    {
      title: 'Send it',
      text: ['Your change is waiting in agnt’s message box. Add a few words if you want, and press Send. On the right you’ll see what your AI gets: the element, the exact values before and after, and which CSS rule to edit. It doesn’t have to guess from “make the button nicer”.'],
      enter: (c) => { c.show('ai'); c.hold('side'); },
      actions: [{ label: 'Open the message box', run: (c) => { const { ui } = agnt(c); ui.togglePanel(true); ui.switchTab('compose'); } }],
    },
  ],
};
