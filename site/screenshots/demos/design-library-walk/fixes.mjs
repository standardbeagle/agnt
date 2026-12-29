// The AI's clean-up of the working copy (app/): `write` is new files, `edits`
// exact edits, applied by flow-history's applyFix, where an anchor that does
// not occur exactly once fails the take.
const swap = (file, name, cls, kind, text) => [`src/${file}/${name}.jsx`,
  `export function ${name}() {\n  return <button className="${cls}">${text}</button>;\n}`,
  `import {Button} from '../ui/Button.jsx';\n\nexport function ${name}() {\n  return <Button kind="${kind}">${text}</Button>;\n}`];

export const FIXES = [
  {
    id: 'shared_button',
    hud: ['Write src/ui/Button.jsx: one shared button', 'Edit seven files: each one uses it'],
    write: {'src/ui/Button.jsx': `export function Button({kind, children}) {
  return <button className={'btn ' + kind}>{children}</button>;
}
`},
    edits: [
      swap('rooms', 'BookButton', 'book', 'primary', 'Book'),
      swap('rooms', 'ReserveButton', 'reserve', 'primary', 'Reserve this room'),
      swap('rooms', 'HoldButton', 'hold', 'secondary', 'Hold for an hour'),
      swap('team', 'InviteButton', 'invite', 'primary', 'Invite someone'),
      swap('team', 'RemoveButton', 'remove', 'secondary', 'Remove'),
      swap('billing', 'PayButton', 'pay', 'primary', 'Pay invoice'),
      swap('billing', 'ReceiptButton', 'receipt', 'secondary', 'Download receipt'),
      ['styles.css', `/* buttons, one per component */
.book { background: #2563eb; color: #fff; border: 2px solid #2563eb; border-radius: 8px; padding: 8px 16px; }
.reserve { background: #2563eb; color: #fff; border: 2px solid #2563eb; border-radius: 6px; padding: 9px 16px; }
.hold { background: #fff; color: #2563eb; border: 2px solid #c9d3e0; border-radius: 8px; padding: 8px 16px; }
.invite { background: #2461e8; color: #fff; border: 2px solid #2461e8; border-radius: 8px; padding: 8px 18px; font-family: Arial, sans-serif; }
.remove { background: #fff; color: #2563eb; border: 2px solid #c9d3e0; border-radius: 6px; padding: 5px 12px; font-family: Arial, sans-serif; }
.pay { background: #2563eb; color: #fff; border: 2px solid #2563eb; border-radius: 10px; padding: 10px 18px; }
.receipt { background: #fff; color: #2563eb; border: 2px solid #c9d3e0; border-radius: 10px; padding: 10px 18px; }
`, `.btn { border: 2px solid var(--acc); border-radius: 8px; padding: 8px 16px; }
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
