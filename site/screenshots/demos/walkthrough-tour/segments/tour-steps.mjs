// The walkthrough scripts both acts use, and the share hand-off between them.
// Selectors are classes only, so the same targets resolve on the live page and
// on the published snapshot (a board share carries no ids).

// The live tour: one step per advance type the walkthrough tool has.
export const STEPS_LIVE = [
  {title: 'The menu', body: 'Four drinks, each one tap to add.', target: '.menu', advance: {type: 'auto', ms: 5200}},
  {title: 'Add a drink', body: 'Add puts it in your cart.', target: '.add-flat', gesture: 'click',
    gesture_label: 'Click Add on a flat white', advance: {type: 'click-target'}},
  {title: 'Open your cart', body: 'Checkout opens with your order.', target: '.cart', gesture: 'click',
    gesture_label: 'Open your cart', advance: {type: 'wait', when: 'url-contains', value: '/checkout'}},
  {title: 'Your order', body: 'Each drink, and the total.', target: '.summary', advance: {type: 'auto', ms: 2200}},
  {title: 'Pickup time', body: 'Ready in 10, 20 or 30 minutes.', target: '.when', advance: {type: 'auto', ms: 2200}},
];

// The shared tour runs over a static snapshot of the menu (no checkout view,
// no app script), so it keeps the steps that page can show.
export const STEPS_SHARED = [
  {id: 'menu', title: 'The menu', body: 'Four drinks, each one tap to add.', target: '.menu', advance: {type: 'auto', ms: 3500}},
  {id: 'add', title: 'Add a drink', body: 'Add puts it in your cart.', target: '.add-flat', gesture: 'click',
    gesture_label: 'Click Add on a flat white', advance: {type: 'click-target'}},
  {id: 'pickup', title: 'Pick it up', body: 'Ready at Pier 4 in about ten minutes.', target: '.pickup', advance: {type: 'auto', ms: 4500}},
];

// Relative to segments/: the share id and link, for act 2 only (gitignored).
export const SHARE_FILE = '../out/.work/share.json';

// A daemon reply: `JSON -- <n>\n<base64>` or a plain `OK ...` line.
export function decode(reply) {
  const m = /^JSON -- \d+\n([\s\S]*)$/.exec(reply);
  if (!m) throw new Error('unexpected daemon reply: ' + reply.slice(0, 80));
  return JSON.parse(Buffer.from(m[1].trim(), 'base64').toString());
}
