import { openTab } from './panel.js';

export default {
  app: 'chain-and-cobble',
  uses: ['outbox'],
  appTitle: 'Chain & Cobble, a bike shop',
  docs: { href: '../features/outbox', text: 'Read about the email catcher' },
  panels: ['ai', 'files'],
  note: 'This is agnt itself, running in this browser tab. The shop is made up, and its mail goes to agnt over SMTP, so nobody gets an email.',
  steps: [
    {
      title: 'Place an order',
      text: ['Chain & Cobble emails you when you buy something. Place the order. The shop sends its mail as it always does, and agnt catches it, so Rae’s inbox stays empty.'],
      enter: (c) => c.hold('app'),
      actions: [{ label: 'I’ve placed it', run: (c) => c.next() }],
    },
    {
      title: 'Open the email',
      text: ['agnt’s panel now has an Outbox tab with the message in it. Open it and read it the way Rae would.'],
      enter: (c) => c.hold('app'),
      actions: [
        { label: 'Open the outbox', run: (c) => openTab(c, 'outbox') },
        { label: 'Next', plain: true, run: (c) => c.next() },
      ],
    },
    {
      title: 'Mark what’s wrong',
      text: ['Three things went out wrong: it greets a customer called {{first_name}}, the last line says “Totl”, and the button is pink in a cobalt blue shop.', 'Click each one in the email, write what it should be, and press Send to your AI.'],
      enter: (c) => { c.show('ai'); c.hold('app'); },
      actions: [{ label: 'I’ve sent them', run: (c) => c.next() }],
    },
    {
      title: 'Fix the template',
      text: ['On the right is what your AI gets: each spot in the email, with your words next to it. That’s enough to find the line in emails/order.html. Here’s the edit it would make.'],
      enter: (c) => { c.show('ai'); c.hold('side'); },
      actions: [
        { label: 'Apply the edit', async run(c) { await c.call('edit'); await c.editor.load(); c.next(); } },
        { label: 'Show me the template first', plain: true, run: (c) => { c.show('files'); c.editor.find('emails/order.html', '{{first_name}}'); } },
      ],
    },
    {
      title: 'Send it again and compare',
      text: ['Place the order once more. agnt sees it’s the same email from the same template, so the old message offers a Compare button that shows you both.'],
      enter: (c) => c.hold('app'),
      actions: [{
        label: 'Place the order again',
        async run(c, tell) {
          const r = await c.app().fetch('/api/orders', { method: 'POST', body: JSON.stringify({ name: 'Rae Lindqvist', email: 'rae@example.com', items: [{ name: 'Nine-speed chain', price: 24 }, { name: 'Cobbled-road tyre, 32 mm', price: 38.5 }] }) });
          if (!r.ok) throw new Error('the shop did not take the order.');
          tell('It’s in. Press Compare in the open email, or open the older one from the outbox.');
        },
      }],
    },
  ],
};
