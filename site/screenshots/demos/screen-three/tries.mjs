// The six frames of the by-hand part: the bug as reported, three plausible
// fixes (each edit really applied to what that frame is served, none of them
// touches the cause), and the same bug with other answers on the way.
// PATH is the walk to screen 3: [action, selector, text].
export const PATH = [
  ['click', '#day-fri'], ['click', '#sail-night'], ['click', '#next'],
  ['click', '#adults-plus'], ['click', '#kids-plus'], ['click', '#by-car'],
  ['type', '#plate', 'KT 4071'], ['click', '#next'],
];
const swap = (from, ...to) => PATH.flatMap((s) => (s[1] === from ? to : [s]));

export const TRIES = [
  {name: 'As reported', edits: []},
  {name: 'Fix 1: listen on the button', edits: [['app.js', `$('#promo-form').addEventListener('submit', (e) => { e.preventDefault(); applyPromo(); });`,
    `$('#apply').addEventListener('click', (e) => { e.preventDefault(); applyPromo(); });`]]},
  {name: 'Fix 2: focus it on click', edits: [['index.html', '<input id="promo"', '<input id="promo" onclick="this.focus()"']]},
  {name: 'Fix 3: type="button"', edits: [['index.html', '<button id="apply" type="submit">', '<button id="apply" type="button" onclick="applyPromo()">']]},
  {name: 'On foot, no car', edits: [], path: swap('#by-car', ['click', '#by-foot']).filter((s) => s[0] !== 'type')},
  {name: 'The day boat', edits: [], path: swap('#sail-night', ['click', '#sail-day'])},
].map((t) => ({path: PATH, ...t}));
