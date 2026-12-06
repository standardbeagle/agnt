// Take-head trimming for browser segments, kept free of playwright so it is
// unit-testable on hosts without a browser.
import fs from 'node:fs';
import {ffAsync, probeDur} from './util.mjs';

// Shift marks so `name` becomes t=0, dropping anything before it. Pure.
export const shiftMarks = (events, name) => {
  const m = events.find((e) => e.name === name);
  if (!m) return {offsetMs: 0, events};
  return {
    offsetMs: m.tMs,
    events: events.filter((e) => e.tMs >= m.tMs).map((e) => ({...e, tMs: e.tMs - m.tMs})),
  };
};

// Cut a recorded take so it starts at mark `name` (the page-ready moment),
// rewriting it in place and returning the shifted marks. A take with nothing
// to cut is left untouched.
export const trimTakeHead = async (take, events, name) => {
  const {offsetMs, events: shifted} = shiftMarks(events, name);
  if (offsetMs < 40 || !fs.existsSync(take)) return events;
  const tmp = take.replace(/\.webm$/, '.headtrim.webm');
  const dur = probeDur(take);
  // Seek after -i (frame-accurate) and re-encode near-losslessly; the take is
  // re-encoded again into the mezzanine anyway.
  await ffAsync(['-i', take, '-ss', (offsetMs / 1000).toFixed(3), '-t', Math.max(0.1, dur - offsetMs / 1000).toFixed(3), '-an',
    '-c:v', 'libvpx-vp9', '-crf', '18', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '6', '-row-mt', '1', tmp]);
  fs.renameSync(tmp, take);
  console.log(`  trimmed ${(offsetMs / 1000).toFixed(2)}s of page-load from the head`);
  return shifted;
};
