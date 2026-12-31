// The shop's whole database: one cart in a file. `node data.mjs empty` wipes it.
import fs from 'node:fs';
import {emptyCart} from './cart.mjs';

const FILE = new URL('./data/cart.json', import.meta.url);

export const load = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
export function save(cart) {
  fs.mkdirSync(new URL('./data/', import.meta.url), {recursive: true});
  fs.writeFileSync(FILE, JSON.stringify(cart));
}

if (process.argv[2] === 'empty') save(emptyCart());
