import fs from 'node:fs';
fs.mkdirSync('data', {recursive: true});
fs.writeFileSync('data/orders.json', JSON.stringify([{item: 'Tea tin'}, {item: 'Oak tray'}, {item: 'Linen towel'}]));
console.log('seed: 3 sample orders');
