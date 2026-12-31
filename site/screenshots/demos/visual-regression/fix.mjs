// The scripted AI's two edits to nightjar.css, as [old, new] pairs; each old
// text must match once. The first is the sensible change that also reaches the
// ticket, the second keeps it to tonight's list.
const SMALL = '.time{font-size:24px;', BIG = '.time{font-size:44px;';
export const CHANGE = [[SMALL, BIG]];
export const NARROW = [[BIG, SMALL], ['.row .time{width:210px}', '.row .time{width:210px;font-size:44px}']];
