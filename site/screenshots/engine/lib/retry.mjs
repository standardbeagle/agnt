// Retry policy for the remote calls a render makes (MiniMax t2a and its
// subtitle file, edge-tts). One transient server error partway through the
// narration used to fail the whole render with nothing produced. Transient
// failures are retried with bounded backoff; auth, quota and request errors
// fail at once, since retrying cannot fix them.

export const TTS_ATTEMPTS = 4;
const CAP_MS = 30000;

// Backoff before attempt `next` (2..n): base, 2×base, 4×base…, capped. A
// Retry-After the server sent (seconds or an HTTP date) wins, also capped, so a
// misbehaving server cannot park the render.
export const retryDelayMs = (next, {baseMs = 2000, retryAfter = null, now = Date.now()} = {}) => {
  if (retryAfter != null && String(retryAfter).trim() !== '') {
    const s = Number(retryAfter);
    const ms = Number.isFinite(s) ? s * 1000 : Date.parse(retryAfter) - now;
    if (Number.isFinite(ms)) return Math.min(Math.max(0, ms), CAP_MS);
  }
  return Math.min(baseMs * 2 ** (next - 2), CAP_MS);
};

// MiniMax base_resp codes (platform.minimax.io error codes).
const MINIMAX_TRANSIENT = new Map([
  [1000, 'unknown server error'], [1001, 'timeout'], [1002, 'rate limit'],
  [1013, 'internal service error'], [1039, 'tokens-per-minute limit'],
]);
const MINIMAX_FATAL = new Map([
  [1004, 'authentication failed: check MINIMAX_API_KEY'],
  [1008, 'insufficient balance on the key\'s account'],
  [1026, 'input flagged as sensitive'], [1027, 'output flagged as sensitive'],
  [2013, 'invalid request parameters'],
]);

// Classify one t2a response: {verdict: 'ok'|'retry'|'fatal', reason}.
// httpStatus is 0 for a request that never got a response (reset, timeout,
// DNS); code is base_resp.status_code (undefined when the body was not JSON).
export const minimaxVerdict = ({httpStatus, code, hasAudio}) => {
  if (httpStatus === 0) return {verdict: 'retry', reason: 'no response (connection reset, timeout or DNS)'};
  if (httpStatus >= 200 && httpStatus < 300 && code === 0 && hasAudio) return {verdict: 'ok', reason: ''};
  if (MINIMAX_FATAL.has(code)) return {verdict: 'fatal', reason: MINIMAX_FATAL.get(code)};
  if (httpStatus === 401 || httpStatus === 403) return {verdict: 'fatal', reason: 'authentication failed: check MINIMAX_API_KEY'};
  if (httpStatus === 429) return {verdict: 'retry', reason: 'rate limited (HTTP 429)'};
  if (httpStatus === 408 || httpStatus >= 500) return {verdict: 'retry', reason: `server error (HTTP ${httpStatus})`};
  if (MINIMAX_TRANSIENT.has(code)) return {verdict: 'retry', reason: MINIMAX_TRANSIENT.get(code)};
  if (httpStatus >= 400) return {verdict: 'fatal', reason: `request rejected (HTTP ${httpStatus})`};
  return {verdict: 'fatal', reason: code === 0 ? 'no audio in response' : `status ${code}`};
};

// edge-tts is a CLI, so all there is to go on is its exit and stderr. A kill
// signal is the supervisor's decision, and a bad voice or argument cannot pass
// on a retry; anything else (the service's 403/429/503, a dropped socket, "no
// audio received") is treated as transient.
export const edgeTTSVerdict = ({status, signal, stderr = ''}) => {
  if (status === 0) return 'ok';
  if (signal) return 'fatal';
  if (/invalid voice|usage:|error: argument|unrecognized arguments/i.test(stderr)) return 'fatal';
  return 'retry';
};

// Blocking sleep for the synchronous edge-tts path.
export const sleepSync = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
