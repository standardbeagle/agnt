export default {
  app: 'tidepool-finance',
  appTitle: 'Tidepool, a personal finance app',
  docs: { href: '../features/frontend-diagnostics', text: 'Read about error alerts' },
  panels: ['ai', 'files'],
  note: 'This is agnt itself, running in this browser tab. Tidepool and its customer are made up.',
  steps: [
    {
      title: 'Look at the numbers',
      text: ['This is Maren’s dashboard. Find “Net cash flow”: Maren has put away $27,532 over the year, and the bars show how each month went.'],
      enter: (c) => c.hold('app'),
      actions: [{ label: 'Found it', run: (c) => c.next() }],
    },
    {
      title: 'Give the server a bad moment',
      text: ['Databases time out now and then. We’ll have Tidepool’s server fail the next cash flow request with a real 500 error, then reload the page.'],
      enter: (c) => c.hold('app'),
      actions: [{ label: 'Time out and reload', async run(c) { c.show('ai'); await c.fail(1); c.reload(); c.next(); } }],
    },
    {
      title: 'See what your AI hears',
      text: [
        'Maren’s year of savings now reads $0.00. There’s no error on the page, so nobody would know to report it.',
        'agnt saw the request fail as it went past, and typed the details straight into your AI’s session. You didn’t have to open dev tools or copy anything.',
      ],
      enter: (c) => { c.show('ai'); c.hold('side'); },
      actions: [{ label: 'Next', run: (c) => c.next() }],
    },
    {
      title: 'Fix it, then fail it again',
      text: ['The fix checks the response, retries a couple of times, and says so if it still can’t get through. We’ll apply it and have the server fail once more to see if it holds up.'],
      enter: (c) => c.hold('app'),
      actions: [
        { label: 'Apply the fix and fail it again', async run(c, tell) { await c.call('edit'); await c.editor.load(); await c.fail(1); c.reload(); tell('The first request failed, the retry got through, and the $27,532 is back.'); } },
        { label: 'Show me the code first', plain: true, run: (c) => { c.show('files'); c.editor.find('app.js', '// TODO: handle this properly'); } },
      ],
    },
  ],
};
