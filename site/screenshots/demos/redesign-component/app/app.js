import {gigCard} from './gig-card.js';

const listings = document.getElementById('listings');
const basket = document.getElementById('basket');
const bought = new Map();

const gigs = await (await fetch('/api/gigs')).json();
listings.innerHTML = gigs.map(gigCard).join('');

listings.addEventListener('click', async (event) => {
  const id = event.target.dataset.buy;
  if (!id) return;
  const gig = await (await fetch('/api/buy/' + id, {method: 'POST'})).json();
  document.querySelector(`#${id} .gig-price`).textContent = `£${gig.price}, ${gig.left} left`;
  bought.set(gig.band, (bought.get(gig.band) || 0) + 1);
  basket.innerHTML = [...bought].map(([band, n]) => `${n} × ${band}`).join('<br>');
});
