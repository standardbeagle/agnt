// The AI's clean-up, as exact edits to the working copy (app/), applied by
// flow-history's applyFix: an anchor that does not occur exactly once fails
// the take.
const own = (name, cls, text) => `function ${name}() { return h('button', {className: '${cls}'}, '${text}'); }`;
const shared = (name, kind, text) => `function ${name}() { return h(Button, {kind: '${kind}'}, '${text}'); }`;
const swap = (name, cls, kind, text) => ['app.js', own(name, cls, text), shared(name, kind, text)];

export const FIXES = [
  {
    id: 'shared_button',
    hud: ['Edit app.js: one shared Button, primary and secondary', 'Edit styles.css: seven button rules become two'],
    edits: [
      ['app.js', '  function BookButton() {', `  function Button({kind, children}) { return h('button', {className: 'btn ' + kind}, children); }
  function BookButton() {`],
      swap('BookButton', 'book', 'primary', 'Book'),
      swap('ReserveButton', 'reserve', 'primary', 'Reserve this room'),
      swap('HoldButton', 'hold', 'secondary', 'Hold for an hour'),
      swap('InviteButton', 'invite', 'primary', 'Invite someone'),
      swap('RemoveButton', 'remove', 'secondary', 'Remove'),
      swap('PayButton', 'pay', 'primary', 'Pay invoice'),
      swap('ReceiptButton', 'receipt', 'secondary', 'Download receipt'),
      ['styles.css', `/* buttons, one per component */
.book { background: #2563eb; color: #fff; border: 1px solid #2563eb; border-radius: 8px; padding: 8px 16px; }
.reserve { background: #2563eb; color: #fff; border: 1px solid #2563eb; border-radius: 6px; padding: 9px 16px; }
.hold { background: #fff; color: #2563eb; border: 1px solid #c9d3e0; border-radius: 8px; padding: 8px 16px; }
.invite { background: #2461e8; color: #fff; border: 1px solid #2461e8; border-radius: 8px; padding: 8px 18px; font-family: Arial, sans-serif; }
.remove { background: #fff; color: #2563eb; border: 1px solid #c9d3e0; border-radius: 6px; padding: 5px 12px; font-family: Arial, sans-serif; }
.pay { background: #2563eb; color: #fff; border: 1px solid #2563eb; border-radius: 10px; padding: 10px 18px; }
.receipt { background: #fff; color: #2563eb; border: 1px solid #c9d3e0; border-radius: 10px; padding: 10px 18px; }
`, `.btn { border: 1px solid var(--acc); border-radius: 8px; padding: 8px 16px; }
.btn.primary { background: var(--acc); color: #fff; }
.btn.secondary { background: #fff; color: var(--acc); border-color: #c9d3e0; }
`],
    ],
  },
  {
    id: 'billing_font',
    hud: ['Edit pages.mjs: Billing loads the brand font'],
    edits: [['pages.mjs', "page('Billing', false)", "page('Billing', true)"]],
  },
];
