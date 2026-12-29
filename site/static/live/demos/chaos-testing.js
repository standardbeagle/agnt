import { openTab } from './panel.js';

const RULE = JSON.stringify({ id: 'fail-telemetry', name: 'Telemetry fails', type: 'http_error', enabled: true, url_pattern: '/api/telemetry', error_codes: [500], error_message: 'chaos: injected failure', probability: 1 });

export default {
  app: 'pulse-ops',
  uses: ['chaos'],
  appTitle: 'Kestrel Grid, a control room',
  docs: { href: '../features/chaos-engineering', text: 'Read about chaos testing' },
  panels: ['ai', 'files'],
  note: 'This is agnt itself, running in this browser tab. Kestrel Grid is made up, and the failures only reach this page.',
  steps: [
    {
      title: 'Watch the control room run',
      text: ['Kestrel Grid runs a power network, and this is the screen its operators stare at. The charts move every second, and the green “LIVE” at the top right says they can trust what they see.'],
      enter: (c) => c.hold('app'),
      actions: [{ label: 'Looks fine to me', run: (c) => c.next() }],
    },
    {
      title: 'Break the telemetry feed',
      text: ['agnt sits between your browser and your app, so it can make any request fail without touching the server. Let’s have every telemetry request come back as a 500 error.'],
      enter: (c) => c.hold('app'),
      actions: [
        { label: 'Fail the telemetry', async run(c) { c.show('ai'); await c.call('chaos', RULE); c.next(); } },
        { label: 'Show me agnt’s own controls', plain: true, run: (c) => openTab(c, 'chaos') },
      ],
    },
    {
      title: 'Spot the lie',
      text: [
        'The charts have frozen, but the page still says LIVE and the “updated” time keeps ticking. An operator would be making decisions on old numbers.',
        'agnt noticed. It knows it broke the request, and it saw the page say nothing about it, so a couple of seconds later it told your AI. That’s the message on the right.',
      ],
      enter: (c) => { c.show('ai'); c.hold('side'); },
      actions: [{ label: 'Next', run: (c) => c.next() }],
    },
    {
      title: 'Fix how the page fails',
      text: ['Your AI would find the empty catch block that swallowed the error in app.js, then check the status, retry more and more slowly, and say so on screen. Here’s that edit.'],
      enter: (c) => c.hold('app'),
      actions: [
        { label: 'Apply the fix', async run(c) { await c.call('edit'); await c.editor.load(); c.reload(); c.next(); } },
        { label: 'Show me the code first', plain: true, run: (c) => { c.show('files'); c.editor.find('app.js', '// transient — the next poll will catch up'); } },
      ],
    },
    {
      title: 'Let the network recover',
      text: ['The feed is still broken, but now the page tells the truth: it says RECONNECTING, and every chart says its telemetry is interrupted instead of showing old numbers. Turn the failures off and watch it pick itself back up.'],
      enter: (c) => c.hold('app'),
      actions: [{ label: 'Stop the failures', async run(c, tell) { await c.call('chaos', null); tell('The page’s next retry gets through, and it goes back to LIVE by itself.'); } }],
    },
  ],
};
