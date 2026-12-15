// Undertow: play and pause.
const play = document.getElementById('play');
play.addEventListener('click', () => {
  const on = document.body.classList.toggle('playing');
  play.textContent = on ? 'Pause' : 'Play';
  document.getElementById('state').textContent = on ? 'Playing' : 'Paused';
});
document.documentElement.dataset.ready = '1';
