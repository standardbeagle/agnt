// The scripted AI's source edits on the working copy, one group per audit
// area: [file, old, new]. Old text must match exactly once.
const T = 'Fernhill Bike Hire | Day bikes from the station yard';
const D = 'Hire a bike for the day in Fernhill. Trail, gravel, electric and kids bikes, ready at the station yard from nine. Pick a day and a time, then ride the valley.';
const H = 'index.html';
const og = (p, v) => `<meta property="og:${p}" content="${v}">`;
const tw = (p, v) => `<meta name="twitter:${p}" content="${v}">`;

export const FIXES = {
  accessibility: [
    ['styles.css', '--muted: #a9b5a4;', '--muted: #4d5f4b;'],
    [H, '<html>', '<html lang="en">'],
    [H, '<input name="day" value="Saturday 20 June">', '<label>Day <input name="day" value="Saturday 20 June"></label>'],
    [H, '<input name="time" value="09:30">', '<label>Time <input name="time" value="09:30"></label>'],
    [H, '<button type="button" class="map">', '<button type="button" class="map" aria-label="Show the station yard on a map">'],
    [H, '<img class="photo" src="/valley.svg">', '<img class="photo" src="/valley.svg" alt="A bike on the path through the Fernhill valley">'],
  ],
  security: [
    [H, "const API_KEY = 'fernhill-demo-not-a-real-key';\n", ''],
    [H, "'/api/weather?key=' + API_KEY", "'/api/weather'"],
    [H, '<form class="book" method="post" action="/book">', '<form class="book" method="post" action="/book">\n        <input type="hidden" name="csrf_token" value="set-by-the-server">'],
    [H, 'target="_blank">', 'target="_blank" rel="noopener">'],
  ],
  seo: [
    [H, '<title>Home</title>', [`<title>${T}</title>`, `<meta name="description" content="${D}">`, '<link rel="canonical" href="https://fernhill.example/">',
      og('title', T), og('description', D), og('image', 'https://fernhill.example/valley.png'), og('url', 'https://fernhill.example/'), og('type', 'website'),
      tw('card', 'summary_large_image'), tw('title', T), tw('description', D), tw('image', 'https://fernhill.example/valley.png')].join('\n')],
    [H, '<h2>Ride the valley today</h2>', '<h1>Ride the valley today</h1>'],
    [H, '<h3>Ready to ride</h3>', '<h2>Ready to ride</h2>'],
    [H, '<h3>On the trail</h3>', '<h2>On the trail</h2>'],
    [H, '>Read more</a> <a href="#">More</a>', '>Trail conditions</a> <a href="/trails">All trails</a>'],
  ],
  // One request per question, all started together, behind one loader; text
  // goes in as text, not markup.
  api: [[H, /async function step[\s\S]*?\nload\(\);/, `function add(box, tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.textContent = text;
  box.append(el);
  return el;
}

async function load() {
  const wait = loader($('slot-bikes'), 'Loading bikes…');
  const [shop, bikes, weather] = await Promise.all(
    ['/api/shop', '/api/bikes?prices=1', '/api/weather'].map(get));
  wait.remove();
  $('slot-shop').textContent = shop.text;
  for (const b of bikes) {
    const card = add($('slot-bikes'), 'div', 'bike card', '');
    add(card, 'strong', '', b.name);
    add(card, 'span', 'note', b.note);
    add(card, 'span', 'price', b.price);
  }
  add($('slot-weather'), 'strong', '', weather.now);
  add($('slot-weather'), 'p', 'note', weather.later);
  document.body.dataset.ready = '1';
}
load();`],
    ['styles.css', '.bike strong {', '.card { box-shadow: 0 2px 6px #0001; border-top: 4px solid var(--leaf); }\n.bike strong {']],
  performance: [
    [H, '<script src="/dates.js">', '<script src="/dates.js" defer>'],
    ['valley.svg', 'width="1680" height="840"', 'width="560" height="280"'],
    [H, '<main>', '<main>\n  <p class="tip">Helmets are free with every hire this month.</p>'],
  ],
};
