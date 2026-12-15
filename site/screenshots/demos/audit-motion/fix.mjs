// The scripted AI's edits, as [file, old, new]; each old text must match once.
export const FIX = [
  ['styles.css', ';animation:breathe 4s ease-in-out infinite alternate}', '}\n.playing #glow{animation:breathe 4s ease-in-out infinite alternate}'],
  ['styles.css', 'width:29%;animation:drift 3s linear infinite alternate}\n@keyframes drift{from{width:29%}to{width:29.2%}}', 'transform-origin:left;transform:scaleX(.29)}'],
  ['styles.css', 'background:rgba(255,255,255,.07);border', 'background:#1a3a49;border'],
  ['styles.css', ';backdrop-filter:blur(14px)}', '}'],
  ['styles.css', '#grain{position:fixed;inset:0;pointer-events:none;opacity:.06;background-image:', 'body{background-image:'],
  ['styles.css', 'radial-gradient(900px 600px at 25% 40%,#123a4b,#07141d)', '#07141d'],
  ['styles.css', `%23n)'/%3E%3C/svg%3E")}`, `%23n)' opacity='.06'/%3E%3C/svg%3E"),radial-gradient(900px 600px at 25% 40%,#123a4b,#07141d)}
.playing #meter i{animation:level .7s ease-in-out infinite alternate}.playing #meter i:nth-child(even){animation-duration:.5s}
@keyframes level{to{transform:scaleY(1)}}
@media (prefers-reduced-motion:reduce){.playing #glow,.playing #meter i{animation:none}}`],
  ['index.html', '<div id="grain"></div>\n', ''],
];
