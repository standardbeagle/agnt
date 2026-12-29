// The HTML shell of each page. Billing was added later, without the font.
const page = (title, font) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} · Roomkey</title>
${font ? '<link rel="stylesheet" href="/font.css">' : ''}<link rel="stylesheet" href="/styles.css"></head><body><div id="root"></div>
<script src="/vendor/react.js"></script><script type="module" src="/src/main.jsx"></script></body></html>`;

export const PAGES = {
  '/': page('Rooms', true),
  '/room': page('Room', true),
  '/team': page('Team', true),
  '/billing': page('Billing', false),
};
