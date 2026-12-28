import { buildLibrary } from '../engine.js';

const say = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const LIB = '/__agnt/design-library/';

async function build(ctx, tell) {
  ctx.show('library');
  const got = await buildLibrary((s) => tell(s.copying ? 'Copying the elements that are spaced differently…' : 'Read ' + s.reading + ' (' + s.read + ' of ' + s.found + ' pages found so far)'));
  return got;
}

const loaded = (frame) => new Promise((r) => frame.addEventListener('load', r, { once: true }));

export default {
  app: 'larkfield',
  uses: ['library'],
  appTitle: 'Larkfield, the sample site',
  docs: { href: '../features/design-library', text: 'Read about the design library' },
  panels: ['library', 'files'],
  note: 'This is agnt itself, running in this browser tab. Nothing you do here leaves the tab, and reloading puts the site back. On your own project the library is part of agnt Pro.',
  steps: [
    {
      title: 'Have a look around the site',
      text: [
        'Larkfield is a small music school with seven pages. Click through a few of them. It looks tidy, and you probably won’t spot anything wrong.',
        'There are 14 small spacing slips in there, though: a card with 23 pixels of padding where the others have 24, a grid with a slightly wider gap, that kind of thing.',
      ],
      enter: (c) => c.hold('app'),
      actions: [{ label: 'I’ve had a look', run: (c) => c.next() }],
    },
    {
      title: 'Build the library',
      text: ['agnt opens every page it can find, reads the colors, type, spacing and components the browser actually drew, and puts them together in one place.'],
      enter: (c) => { c.hold('side'); c.show('library'); },
      actions: [{
        label: 'Build it',
        async run(c, tell) {
          const got = await build(c, tell);
          tell('');
          await loaded(c.frame('library', LIB));
          document.body.dataset.differences = got.differences;
          c.next();
        },
      }],
    },
    {
      title: 'See every slip side by side',
      text: ['Scroll the library to see the whole site’s colors, text styles and components. Then jump to the spacing differences: each one sits next to what the rest of the site does, with the values marked.'],
      enter: (c) => c.hold('side'),
      actions: [
        { label: 'Show the differences', run: (c) => { c.show('library'); const w = c.views.library.node.firstChild.contentWindow; w.location.hash = 'differences'; } },
        { label: 'Next', plain: true, run: (c) => c.next() },
      ],
    },
    {
      title: 'Fix one and watch it line up',
      text: ['The featured lesson card has 23 pixels of padding. Its neighbours have 24. Your AI would make this edit from the library’s advice; here you can do it yourself.'],
      enter: (c) => { c.hold('side'); c.goto('/lessons'); },
      actions: [
        {
          label: 'Make the fix',
          async run(c, tell) {
            c.show('files');
            const done = await c.editor.replace('drift.css', '.lesson-card-feature{padding:23px}', '.lesson-card-feature{padding:24px}');
            c.app().document.querySelector('.lesson-card-feature')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
            tell(done ? 'Done. That card now matches the others on the lessons page.' : 'That one is already fixed.');
          },
        },
        { label: 'Let me edit it', plain: true, run: (c, tell) => { c.show('files'); if (!c.editor.find('drift.css', '.lesson-card-feature{padding:23px}')) tell('That one is already fixed. Pick any other line.'); } },
        { label: 'Next', plain: true, run: (c) => c.next() },
      ],
    },
    {
      title: 'Read the site again',
      text: ['Build the library once more and the slips you fixed are gone from the list. Change something else first if you like, and see whether agnt catches it.'],
      enter: (c) => c.hold('side'),
      actions: [{
        label: 'Build it again',
        async run(c, tell) {
          const before = +document.body.dataset.differences, got = await build(c, tell);
          await loaded(c.frame('library', LIB + '#differences'));
          document.body.dataset.differences = got.differences;
          tell(got.differences === before ? 'Still ' + say(got.differences, 'difference', 'differences') + '.' : 'It was ' + before + '. Now it’s ' + got.differences + '.');
        },
      }],
    },
  ],
};
