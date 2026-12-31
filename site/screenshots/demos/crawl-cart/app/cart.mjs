// What the buttons in the cart do. Prices are in cents.
export const TEA = {name: 'Breakfast tea, 250 g', price: 2400};
const CODES = {TEA5: 500};

export const emptyCart = () => ({items: [], codes: [], removed: null, ordered: false});

export const total = (cart) => cart.items.length
  ? cart.items.reduce((sum, i) => sum + i.price, 0) - cart.codes.reduce((sum, c) => sum + CODES[c], 0)
  : 0;

export function add(cart) {
  cart.items.push(TEA);
  cart.removed = null;
}

export function useCode(cart, code) {
  if (!CODES[code]) throw new Error('We do not know that code.');
  cart.codes.push(code);
}

export function remove(cart) {
  cart.removed = {items: cart.items, codes: [...cart.codes]};
  cart.items = [];
}

export function undo(cart) {
  cart.items = cart.removed.items;
  for (const code of cart.removed.codes) useCode(cart, code);
  cart.removed = null;
}

export function checkOut(cart) {
  cart.ordered = true;
}

// What the page draws.
export const view = (cart) => ({
  items: cart.items, removed: !!cart.removed, ordered: cart.ordered, total: total(cart),
  codes: cart.codes.map((name) => ({name, off: CODES[name]})),
});
