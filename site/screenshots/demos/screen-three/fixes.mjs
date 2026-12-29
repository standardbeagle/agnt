// The AI's edits to the working copy, [file, old, new]; each old text must
// occur exactly once (applyEdits throws otherwise).
export const FIXES = {
  // The closed help chat was only see-through, so it still took the clicks.
  chat: [
    ['styles.css', 'opacity: 0; transition: opacity .15s; }', 'opacity: 0; visibility: hidden; transition: opacity .15s; }'],
    ['styles.css', '#help-chat.open { opacity: 1; }', '#help-chat.open { opacity: 1; visibility: visible; }'],
  ],
  breakfast: [['app.js', "name: 'Breakfast', price: 14}", "name: 'Breakfast', price: 14, min: 0}"]],
  dog: [['app.js', '  if (on) S.fees.dog = 25;', '  S.fees.dog = on ? 25 : 0;']],
  names: [
    ['app.js', '<span>Wake-up call</span>', '<label for="wake">Wake-up call</label>'],
    ['styles.css', '--hint: #a3adc6;', '--hint: #55608a;'],
  ],
};
