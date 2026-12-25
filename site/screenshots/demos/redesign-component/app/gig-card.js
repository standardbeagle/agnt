// One gig in the listings. Every card on the page comes from here.
export const gigCard = (gig) => `
  <article class="gig" id="${gig.id}" style="--stock: var(--${gig.stock})">
    <p class="gig-date">${gig.date}</p>
    <h3 class="gig-band">${gig.band}</h3>
    <p class="gig-note">${gig.note}</p>
    <img class="gig-art" src="art/${gig.id}.svg" alt="">
    <div class="gig-foot">
      <span class="gig-price">£${gig.price}, ${gig.left} left</span>
      <button class="gig-buy" data-buy="${gig.id}">Buy ticket</button>
    </div>
  </article>`;
