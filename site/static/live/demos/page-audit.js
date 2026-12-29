async function audit(ctx) {
  // The page fills its banner a moment after it loads. An audit on the wrong
  // side of that scores a different page.
  for (let i = 0; i < 60 && !ctx.app().document.querySelector('#announce p'); i++) await new Promise((r) => setTimeout(r, 50));
  const r = await ctx.app().__devtool.audit.auditDesign();
  ctx.heard(JSON.stringify(r, null, 1));
  return r;
}

export default {
  app: 'lumen-studio',
  appTitle: 'Lumenfold, a desk lamp launch page',
  docs: { href: '../features/frontend-diagnostics', text: 'Read about page audits' },
  panels: ['ai', 'files'],
  note: 'This is agnt itself, running in this browser tab. Lumenfold is made up, and the scores are measured as you watch.',
  steps: [
    {
      title: 'Meet a page an AI made in a hurry',
      text: ['Lumenfold is launching a desk lamp. Its page has the purple gradients, the icon tiles and the gray text you’ve seen on a hundred other launch pages.'],
      enter: (c) => c.hold('app'),
      actions: [{ label: 'I’ve seen that page', run: (c) => c.next() }],
    },
    {
      title: 'Score the design',
      text: ['agnt’s design audit reads the page as the browser drew it: colors, contrast, type, spacing, and the habits that make a page look machine-made. Your AI runs it with one call whenever it has changed a page, and so can you.'],
      enter: (c) => c.hold('app'),
      actions: [{
        label: 'Run the design audit',
        async run(c) {
          c.show('ai');
          document.body.dataset.score = (await audit(c)).score;
          c.next();
        },
      }],
    },
    {
      title: 'Read what your AI reads',
      text: ['On the right is the whole answer: a score, then each problem and the element it’s on. That’s enough to go and fix the page, without anyone having to explain why it looks off.'],
      enter: (c) => { c.show('ai'); c.hold('side'); },
      actions: [{ label: 'Next', run: (c) => c.next() }],
    },
    {
      title: 'See what changes',
      text: ['Here’s the page after an AI worked through that list. Run the audit again and compare.'],
      enter: (c) => c.hold('app'),
      actions: [{
        label: 'Apply the edits and score it again',
        async run(c, tell) {
          await c.call('edit');
          await c.editor.load();
          await c.reload();
          const now = (await audit(c)).score;
          tell('It went from ' + document.body.dataset.score + ' to ' + now + ' out of 100.');
          document.body.dataset.after = now;
        },
      }],
    },
  ],
};
