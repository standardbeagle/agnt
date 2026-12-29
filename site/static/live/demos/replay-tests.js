import { replayURL } from '../engine.js';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let rec, node;

const words = (s) => s.kind === 'navigate' ? 'Open ' + s.selector : (s.kind === 'click' ? 'Click ' : s.kind + ' ') + s.selector;

function list(ctx) {
  const lines = rec.steps.map((s) => ctx.el('li', { textContent: words(s) }));
  node.querySelector('ol').replaceChildren(...lines);
  return lines;
}

// Each step is tried until it holds or three seconds have gone, as the
// installed driver does.
async function until(test) {
  for (let left = 60, said; ; left--) {
    said = await test();
    if (!said || !left) return said;
    await pause(50);
  }
}

// play drives the recorded steps in a frame whose requests the recording answers.
async function play(ctx) {
  ctx.show('replay');
  const lines = list(ctx);
  const f = ctx.el('iframe', { title: 'The app, replayed from the recording' });
  node.querySelector('.stage').replaceChildren(f);
  for (const [i, s] of rec.steps.entries()) {
    lines[i].className = 'now';
    let said = '';
    if (s.kind === 'navigate') {
      const loaded = new Promise((r) => f.addEventListener('load', r, { once: true }));
      f.src = replayURL(s.selector);
      await loaded;
    } else {
      const find = () => f.contentDocument.querySelector(s.selector);
      said = await until(() => find() ? '' : 'nothing on the page matches ' + s.selector);
      if (!said) find().click();
    }
    said ||= await until(async () => {
      const gone = (s.assertions || []).find((a) => a.type === 'present' && !f.contentDocument.querySelector(a.selector));
      return gone ? gone.selector + ' should be on the page now, and it isn’t' : ctx.call('recCheck', i, f.contentDocument.body.outerHTML, false);
    });
    if (!said) { await pause(500); said = await ctx.call('recCheck', i, f.contentDocument.body.outerHTML, true); }
    lines[i].className = said ? 'bad' : 'ok';
    if (said) {
      lines[i].append(ctx.el('span', { textContent: said }));
      document.body.dataset.replay = 'failed';
      return 'Step ' + (i + 1) + ' failed: ' + said + '.';
    }
  }
  document.body.dataset.replay = 'passed';
  return '';
}

// The steps can be opened in any order.
const recorded = () => { if (!rec) throw new Error('record a booking first, in steps 1 and 2.'); };

export default {
  app: 'skerry-line',
  uses: ['replay'],
  appTitle: 'Skerry Line, an island ferry',
  docs: { href: '../features/replay-testing', text: 'Read about replay tests' },
  panels: ['replay', 'files'],
  views: {
    replay: {
      title: 'The test',
      make: (ctx) => (node = ctx.el('div', { className: 'replay' }, ctx.el('ol', {}), ctx.el('div', { className: 'stage' }, ctx.el('div', { className: 'empty' }, ctx.el('p', { textContent: 'Nothing recorded yet. Your clicks turn into the steps of a test here.' }))))),
    },
  },
  note: 'agnt’s own recorder and comparison, running in this browser tab. Here the page is replayed in a frame and its requests are answered inside the page. The installed version drives a separate Chrome instead, and serves the pages from the recording too. Replay tests are part of agnt Pro.',
  steps: [
    {
      title: 'Start recording',
      text: ['Skerry Line sells seats on small ferries. You’re about to book one, and agnt will turn what you do into a test.'],
      enter: (c) => c.hold('app'),
      actions: [{ label: 'Record', async run(c) { await c.call('recStart'); await c.reload(); c.next(); } }],
    },
    {
      title: 'Book a seat',
      text: ['Pick an island, then hold a seat on one of its boats. When you have your code, stop the recording.'],
      enter: (c) => c.hold('app'),
      actions: [{
        label: 'Stop recording',
        async run(c) {
          await pause(1200); // the page sends its clicks once a second
          rec = JSON.parse(await c.call('recStop'));
          c.show('replay');
          list(c);
          document.body.dataset.steps = rec.steps.length;
          c.next();
        },
      }],
    },
    {
      title: 'Replay it with the server off',
      text: ['Your clicks are the steps on the right, and the server’s answers were saved with them. So switch the server off and play it back. The page can’t tell the difference.'],
      enter: (c) => c.hold('side'),
      actions: [
        { label: 'Switch the server off and replay', async run(c, tell) { recorded(); await c.call('server', false); const bad = await play(c); if (bad) tell(bad, true); else c.next(); } },
      ],
    },
    {
      title: 'Let an AI tidy the code',
      text: ['It passed, and nobody wrote a test. Now say you ask your AI to clean up app.js, and while it’s there it renames seats_left to seatsLeft. It reads nicely. Play the test again.'],
      enter: (c) => c.hold('side'),
      actions: [
        { label: 'Tidy the code and replay', async run(c) { recorded(); await c.call('edit'); await c.editor.load(); const bad = await play(c); if (!bad) throw new Error('the replay should have caught that.'); c.next(); } },
        { label: 'Show me app.js', plain: true, run: (c) => { c.show('files'); c.editor.find('app.js', 'seats_left'); } },
      ],
    },
    {
      title: 'Put it back',
      text: ['The server still says seats_left, so every boat now looks full and there’s no button to hold a seat. The replay stopped at exactly that point. Undo the rename and it passes again.'],
      enter: (c) => c.hold('side'),
      actions: [{
        label: 'Undo it and replay',
        async run(c, tell) {
          recorded();
          await c.call('edit', false);
          await c.editor.load();
          const bad = await play(c);
          if (!bad) await c.call('server', true);
          tell(bad || 'All ' + rec.steps.length + ' steps pass. The server is back on, too.', !!bad);
        },
      }],
    },
  ],
};
