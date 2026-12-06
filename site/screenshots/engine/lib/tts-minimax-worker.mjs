// Child process for runMiniMaxTTS: one t2a_v2 call, mp3 + SRT written to disk.
// stdin: {body, text, mp3Out, srtOut}. Key: MINIMAX_API_KEY. Exit 1 with the
// API's own status on any failure; a rate limit or server error is retried.
import fs from 'node:fs';
import {subtitlesToSRT} from './tts-minimax.mjs';

const API = process.env.MINIMAX_API_URL || 'https://api.minimax.io/v1/t2a_v2';
const RETRYABLE = new Set([1002, 1039]); // rate limit, TPM limit

const fail = (msg) => { process.stderr.write(msg + '\n'); process.exit(1); };

const input = JSON.parse(fs.readFileSync(0, 'utf8'));
let data, extra;
for (let attempt = 1; ; attempt++) {
  let res, json;
  try {
    res = await fetch(API, {
      method: 'POST',
      headers: {Authorization: 'Bearer ' + process.env.MINIMAX_API_KEY, 'Content-Type': 'application/json'},
      body: JSON.stringify(input.body), signal: AbortSignal.timeout(120000),
    });
    json = await res.json();
  } catch (e) {
    if (attempt < 3) { await new Promise((r) => setTimeout(r, 2000 * attempt)); continue; }
    fail(`request failed: ${e.message}`);
  }
  const st = json?.base_resp?.status_code;
  if (res.ok && st === 0 && json.data?.audio) { data = json.data; extra = json.extra_info || {}; break; }
  if (attempt < 3 && (res.status >= 500 || RETRYABLE.has(st))) { await new Promise((r) => setTimeout(r, 3000 * attempt)); continue; }
  fail(`HTTP ${res.status}, status ${st}: ${json?.base_resp?.status_msg || 'no audio in response'}`);
}

fs.writeFileSync(input.mp3Out, Buffer.from(data.audio, 'hex'));
let entries = [];
if (data.subtitle_file) {
  try {
    const r = await fetch(data.subtitle_file, {signal: AbortSignal.timeout(30000)});
    if (r.ok) entries = await r.json();
  } catch { /* subtitlesToSRT falls back to one cue for the whole line */ }
}
fs.writeFileSync(input.srtOut, subtitlesToSRT(entries, input.text, Number(extra.audio_length) || 0));
