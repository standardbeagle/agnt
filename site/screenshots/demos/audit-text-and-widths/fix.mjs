// The scripted AI's edit to styles.css, as [old, new] pairs; each old text must match once.
export const FIX = [
  ['#trip{flex:1 1 300px;min-width:0}', '#trip{flex:1 1 300px;min-width:0;container-type:inline-size}'],
  ['min-width:720px;', ''],
  ['.row .what{width:150px;overflow:hidden;white-space:nowrap}', '.row .what{min-width:0;overflow-wrap:anywhere;hyphens:auto}'],
  ['.step button{width:26px;height:26px;', '.step button{width:44px;height:44px;'],
  ['#book{width:150px;height:48px;overflow:hidden;white-space:nowrap;', '#book{width:100%;min-height:48px;'],
  ['padding:0 16px;margin-top:10px}', `padding:8px 16px;margin-top:10px}
@container (max-width: 560px){
  thead{display:none}
  tr{display:grid;grid-template-columns:auto auto 1fr auto;gap:0 12px;padding:12px 14px;border-bottom:1px solid var(--line)}
  td,td:first-child{border:0;padding:0}td:nth-child(4){grid-column:1/4;order:1;font-size:15px}
}`],
  ['h1{font-size:38px;', '.table{overflow-x:auto}\nh1{font-size:38px;'],
];
