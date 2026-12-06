// The engine's reaper: a small detached process that outlives the engine.
// The engine writes `+<pgid> <graceMs>` when it starts a process group and
// `-<pgid>` when it has stopped it. When the pipe closes (the engine exited,
// or was killed outright: SIGKILL, the OOM killer) every group still listed
// is stopped leader-first (SIGTERM, grace, then SIGTERM/SIGKILL to the group),
// and the reaper exits. A clean engine exit leaves nothing listed.
import {stopGroup} from './procs.mjs';

const groups = new Map();
let buf = '';
// Outlive the terminal and Ctrl-C: only the closed pipe ends the reaper.
for (const sig of ['SIGINT', 'SIGHUP', 'SIGTERM']) process.on(sig, () => {});
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    const m = line.match(/^([+-])(\d+)(?:\s+(\d+))?$/);
    if (!m) continue;
    if (m[1] === '+') groups.set(Number(m[2]), Number(m[3] || 10000));
    else groups.delete(Number(m[2]));
  }
});
let done = false;
const finish = async () => {
  if (done) return;
  done = true;
  await Promise.allSettled([...groups].map(([pgid, graceMs]) => stopGroup(pgid, {graceMs})));
  process.exit(0);
};
process.stdin.on('end', finish);
process.stdin.on('close', finish);
process.stdin.on('error', finish);
