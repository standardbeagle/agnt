// The worker counts open orders on a timer.
const every = Number(process.argv[process.argv.indexOf('--every') + 1]) * 1000;
const tick = async () => {
  const list = await (await fetch('http://localhost:18462/orders')).json();
  console.log(`worker: ${list.length} orders to pack (every ${every / 1000}s)`);
};
await tick();
setInterval(() => tick().catch((e) => console.error('worker:', e.message)), every);
