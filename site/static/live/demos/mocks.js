import { agnt, openTab } from './panel.js';

const PLAYBOOK = 'webhook-duplicate';

async function run(c, tell) {
  tell('Buying a bread box, then sending every webhook twice…');
  const text = await c.call('playbook', PLAYBOOK);
  c.heard(text);
  const { checks } = JSON.parse(text);
  const wrong = checks.filter((k) => k.result === 'failed').length, skipped = checks.filter((k) => k.result === 'not_checked');
  document.body.dataset.wrong = wrong;
  tell(wrong ? wrong + ' of ' + checks.length + ' checks failed.' : ['Nothing failed. One payment packs one box, however often Stripe says so.', ...(skipped.length ? ['Not checked:', ...skipped.map((k) => k.why)] : [])].join(' '));
  return wrong;
}

export default {
  app: 'quince-street',
  uses: ['mocks'],
  appTitle: 'Quince Street, a bakery’s shop',
  docs: { href: '../features/mocks', text: 'Read about mock services' },
  panels: ['ai', 'files'],
  note: 'This is agnt itself, running in this browser tab. The shop is made up and Stripe is agnt’s stand-in, so no money moves. On your own project the Stripe stand-in is free, and playbooks are part of agnt Pro.',
  steps: [
    {
      title: 'Buy a bread box',
      text: ['Quince Street takes cards through Stripe. There’s no Stripe account here, though: agnt answers in its place, card form and all. Fill in the test card and press Pay, and the kitchen’s list gets an order.'],
      enter: (c) => c.hold('app'),
      actions: [
        {
          label: 'Fill in the test card',
          run(c, tell) {
            const form = c.app().document.querySelector('[data-agnt-mock]')?.shadowRoot;
            if (!form) throw new Error('the card form is still loading. Try again in a second.');
            for (const [name, value] of [['number', '4242 4242 4242 4242'], ['exp', '12 / 34'], ['cvc', '123']]) {
              const f = form.querySelector('[name=' + name + ']');
              f.value = value;
              f.dispatchEvent(new Event('input', { bubbles: true }));
            }
            tell('Now press Pay $24 in the shop.');
          },
        },
        { label: 'Next', plain: true, run: (c) => c.next() },
      ],
    },
    {
      title: 'See what the shop said to Stripe',
      text: ['agnt kept every call and every webhook. Open one to read the request and the answer, just as you would in Stripe’s own dashboard.'],
      enter: (c) => c.hold('app'),
      actions: [
        { label: 'Open the calls', run: (c) => openTab(c, 'mocks') },
        { label: 'Next', plain: true, run: (c) => c.next() },
      ],
    },
    {
      title: 'Deliver a webhook twice',
      text: ['Stripe promises to deliver each webhook at least once, so sooner or later one arrives twice. That’s hard to arrange with the real thing. A playbook does it on purpose: it buys a box, repeats the webhooks, and checks what the shop did.'],
      enter: (c) => { c.show('ai'); c.hold('side'); },
      actions: [{ label: 'Run the playbook', async run(c, tell) { if (await run(c, tell)) setTimeout(c.next, 2500); } }],
    },
    {
      title: 'Find the extra bread',
      text: ['The customer paid once and the kitchen packed more than one box. You can see it on the packing list. On the right is what your AI reads: which check failed and what it saw.', 'The mistake is in server.js. It packs a box every time Stripe says “paid”.'],
      enter: (c) => { agnt(c).ui.togglePanel(false); c.hold('side'); },
      actions: [
        { label: 'Apply the fix', async run(c) { await c.call('edit'); await c.editor.load(); await c.reload(); c.next(); } },
        { label: 'Show me the code first', plain: true, run: (c) => { c.show('files'); c.editor.find('server.js', 'order.boxes_sent += 1;'); } },
      ],
    },
    {
      title: 'Run it again',
      text: ['Now the server checks whether the order is already paid before it packs anything.'],
      enter: (c) => { c.show('ai'); c.hold('side'); },
      actions: [{ label: 'Run the playbook again', run: (c, tell) => run(c, tell) }],
    },
  ],
};
