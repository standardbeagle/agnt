const buy = document.getElementById('buy');

async function json(url, options) {
  const answer = await fetch(url, options);
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}`);
  return answer.json();
}

buy.addEventListener('click', async () => {
  buy.disabled = true;
  const { order } = await json('/api/checkout', { method: 'POST' });
  const { status, total } = await json(`/api/orders/${order}`);
  document.getElementById('status').textContent = `Your order of $${(total / 100).toFixed(2)} is ${status}.`;
  document.getElementById('done').hidden = false;
});
