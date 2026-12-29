const SCRIPT = {
  id: 'hold-a-seat',
  title: 'New: hold a seat',
  steps: [
    { title: 'Pick an island', body: 'Each island has its own boats.', target: '#to-holm', gesture: 'click', gesture_label: 'Click Holm', advance: { type: 'click-target' } },
    { title: 'Today’s boats', body: 'They come from the harbour, with the seats that are left.', target: '#board', advance: { type: 'wait', when: 'element-present', value: '.boat' } },
    { title: 'Full boats say so', body: 'There’s no button on the 13:15, because it has no seats.', target: '.boat .full', advance: { type: 'auto', ms: 4000 } },
    { title: 'Hold a seat', body: 'This is the new part.', target: '#hold-h1', gesture: 'click', gesture_label: 'Click to hold a seat', advance: { type: 'click-target' } },
    { title: 'Your code', body: 'Show it at the pier and you’re on.', target: '#ticket', advance: { type: 'auto', ms: 4000 } },
  ],
};
let text;

const player = (c) => {
  const w = c.shell().__devtool_walkthrough;
  if (!w) throw new Error('the page is still loading. Try again in a second.');
  return w;
};

async function run(c) {
  let script;
  try { script = JSON.parse(text.value); } catch (e) { throw new Error('the script isn’t valid JSON. ' + e.message); }
  player(c).stop();
  await c.reload();
  const r = player(c).start(script, { mode: 'auto' });
  if (r.error) throw new Error(r.error);
}

export default {
  app: 'skerry-line',
  appTitle: 'Skerry Line, an island ferry',
  docs: { href: '../features/walkthroughs', text: 'Read about walkthroughs' },
  panels: ['script', 'files'],
  views: {
    script: {
      title: 'The walkthrough',
      make(ctx) {
        text = ctx.el('textarea', { spellcheck: false, value: JSON.stringify(SCRIPT, null, 2) });
        text.setAttribute('aria-label', 'Walkthrough script');
        return ctx.el('div', { className: 'files' }, text);
      },
    },
  },
  note: 'This is agnt itself, running in this browser tab. The ferry line is made up. Publishing a walkthrough as a public page needs the installed version.',
  steps: [
    {
      title: 'Meet the new feature',
      text: ['Say your AI has just added seat booking to this ferry site. You could read its summary in the chat, or it could show you, on the page itself.'],
      enter: (c) => c.hold('app'),
      actions: [{ label: 'Show me', async run(c) { await run(c); c.next(); } }],
    },
    {
      title: 'Follow it',
      text: ['A small list of steps opens over the page. When it points at something, click that thing, and the walkthrough moves on because you really did it. Otherwise it moves by itself.'],
      enter: (c) => c.hold('app'),
      actions: [
        { label: 'Next', run: (c) => c.next() },
        { label: 'Start over', plain: true, run },
      ],
    },
    {
      title: 'Change the script',
      text: ['The whole walkthrough is on the right. Your AI writes this for you, and each step is a title, a sentence and the element to point at. Change some words, or send it to another island, then run it.'],
      enter: (c) => { c.show('script'); c.hold('side'); },
      actions: [{ label: 'Run my version', async run(c, tell) { await run(c); tell('It’s running over the ferry site.'); } }],
    },
  ],
};
