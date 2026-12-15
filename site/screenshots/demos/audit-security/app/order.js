// Delivery notes go to the order desk with the order
const status = document.getElementById('status');
document.getElementById('send').addEventListener('click', async () => {
  const text = document.getElementById('note-text').value;
  const res = await fetch('/api/notes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cafe: 'Juno & Co', text }),
  });
  status.className = res.ok ? 'ok' : 'error';
  status.textContent = res.ok ? 'Note sent to Copperline.' : 'Not sent: ' + (await res.json()).error;
});
document.body.dataset.ready = '1';
