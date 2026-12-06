// Child process for runMiniMaxTTS: one t2a_v2 call, mp3 + SRT written to disk.
// stdin: {body, text, mp3Out, srtOut}. Key: MINIMAX_API_KEY. Transient failures
// (5xx, 429 with its Retry-After, connection resets and timeouts, MiniMax's
// rate-limit and internal-error codes) are retried up to TTS_ATTEMPTS times with
// bounded backoff; auth, quota and request errors fail at once. Exit 1 with the
// reason and every attempt's outcome on stderr.
import fs from 'node:fs';
import {subtitlesToSRT} from './tts-minimax.mjs';
import {TTS_ATTEMPTS, minimaxVerdict, retryDelayMs} from './retry.mjs';

const API = process.env.MINIMAX_API_URL || 'https://api.minimax.io/v1/t2a_v2';
// Test seams: a fake server needs no 2 s backoff or 2 min request timeout.
const BASE_MS = Number(process.env.MINIMAX_RETRY_BASE_MS) || 2000;
const REQUEST_MS = Number(process.env.MINIMAX_REQUEST_TIMEOUT_MS) || 120000;

const fail = (msg) => { process.stderr.write(msg + '\n'); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const tried = [];
let data, extra;
for (let attempt = 1; ; attempt++) {
  let httpStatus = 0, json = null, retryAfter = null, netErr = '';
  try {
    const res = await fetch(API, {
      method: 'POST',
      headers: {Authorization: 'Bearer ' + process.env.MINIMAX_API_KEY, 'Content-Type': 'application/json'},
      body: JSON.stringify(input.body), signal: AbortSignal.timeout(REQUEST_MS),
    });
    httpStatus = res.status;
    retryAfter = res.headers.get('retry-after');
    try { json = await res.json(); } catch { /* an HTML 502 page: judged on the HTTP status */ }
  } catch (e) {
    netErr = e.cause?.code || e.name || e.message;
  }
  const code = json?.base_resp?.status_code;
  const v = minimaxVerdict({httpStatus, code, hasAudio: Boolean(json?.data?.audio)});
  if (v.verdict === 'ok') { data = json.data; extra = json.extra_info || {}; break; }
  const msg = json?.base_resp?.status_msg;
  tried.push(`attempt ${attempt}: ${httpStatus ? 'HTTP ' + httpStatus : netErr}` +
    `${code != null ? ', status ' + code : ''}${msg ? ' (' + msg + ')' : ''}: ${v.reason}`);
  if (v.verdict === 'fatal') fail(`not retried, ${v.reason}\n${tried.join('\n')}`);
  if (attempt >= TTS_ATTEMPTS) fail(`gave up after ${attempt} attempts, ${v.reason}\n${tried.join('\n')}`);
  const wait = retryDelayMs(attempt + 1, {baseMs: BASE_MS, retryAfter});
  process.stderr.write(`minimax: ${tried.at(-1)}; retrying in ${wait} ms\n`);
  await sleep(wait);
}

fs.writeFileSync(input.mp3Out, Buffer.from(data.audio, 'hex'));
// The subtitle file gives per-sentence caption timing. It is retried like the
// audio; when it still cannot be read, captions fall back to one cue for the
// whole line and the worker says so (the render goes on: audio is what matters).
let entries = [];
if (data.subtitle_file) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(data.subtitle_file, {signal: AbortSignal.timeout(30000)});
      if (r.ok) { entries = await r.json(); break; }
      if (r.status < 500 && r.status !== 429) { process.stderr.write(`minimax: subtitle file HTTP ${r.status}; one caption cue for the line\n`); break; }
    } catch { /* retried below */ }
    if (attempt === 3) { process.stderr.write('minimax: subtitle file unreadable after 3 attempts; one caption cue for the line\n'); break; }
    await sleep(retryDelayMs(attempt + 1, {baseMs: BASE_MS}));
  }
}
fs.writeFileSync(input.srtOut, subtitlesToSRT(entries, input.text, Number(extra.audio_length) || 0));
