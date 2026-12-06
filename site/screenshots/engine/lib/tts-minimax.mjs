// MiniMax narration voice (narration.provider "minimax"). The engine's TTS seam
// is synchronous (cachedTTS → run), so the HTTP calls run in a short-lived child
// (tts-minimax-worker.mjs) and this side stays a plain spawnSync, like edge-tts.
// The API key comes from MINIMAX_API_KEY only: it never enters demo.json, argv,
// the cache key or a log line.
import {spawnSync} from 'node:child_process';
import {TTS_ATTEMPTS} from './retry.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// A timed pause written inside a narration line: `<#0.8#>` is 0.8 s of silence
// (MiniMax's own syntax, passed through to it). Captions never show it, and
// edge-tts, which has no pause markup, just reads the line without it.
export const PAUSE_RE = /\s*<#(\d+(?:\.\d+)?)#>\s*/g;
export const stripPauses = (text) => text.replace(PAUSE_RE, ' ').replace(/\s+/g, ' ').trim();

export const MINIMAX_DEFAULTS = Object.freeze({model: 'speech-2.8-hd', speed: 1, vol: 1, pitch: 0, timbre: 0, intensity: 0});

// The settings that decide the sound, defaults filled in. Used for the request
// and for the cache key, so changing any of them re-synthesizes.
// A narration line may carry its own `minimax` overrides (a slower tagline).
export const minimaxSettings = (narration, line) =>
  ({...MINIMAX_DEFAULTS, ...(narration.minimax || {}), ...(line?.minimax || {}), voice: narration.voice});

// The t2a_v2 request body for one line.
export const minimaxBody = (settings, text) => {
  const voiceSetting = {voice_id: settings.voice, speed: settings.speed, vol: settings.vol, pitch: settings.pitch};
  if (settings.emotion) voiceSetting.emotion = settings.emotion;
  const body = {
    model: settings.model, text, stream: false, language_boost: 'English', subtitle_enable: true,
    voice_setting: voiceSetting,
    audio_setting: {sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1},
  };
  if (settings.timbre || settings.intensity) body.voice_modify = {timbre: settings.timbre, intensity: settings.intensity};
  return body;
};

const srtTime = (ms) => {
  const t = Math.max(0, Math.round(ms));
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(t / 3600000))}:${p(Math.floor(t / 60000) % 60)}:${p(Math.floor(t / 1000) % 60)},${p(t % 1000, 3)}`;
};

// MiniMax's subtitle file (sentence entries, times in ms) → SRT. With no usable
// entries, one cue spans the whole line (durationMs) so the caption still shows.
export const subtitlesToSRT = (entries, text, durationMs) => {
  const cues = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && typeof e.text === 'string' && e.text.trim() && Number.isFinite(e.time_begin) && Number.isFinite(e.time_end))
    .map((e) => ({a: e.time_begin, b: e.time_end, text: stripPauses(e.text)}))
    .filter((c) => c.text);
  if (!cues.length) cues.push({a: 0, b: durationMs, text: stripPauses(text)});
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.a)} --> ${srtTime(c.b)}\n${c.text}\n`).join('\n');
};

// Synthesize one line into mp3Out + srtOut. Same failure contract as runEdgeTTS:
// throw with the provider's own reason and the line.
// The worker's whole budget: every attempt's request timeout plus the capped
// backoffs, then the subtitle fetch. A kill before that would cut its retries.
const WORKER_TIMEOUT_MS = TTS_ATTEMPTS * 120000 + (TTS_ATTEMPTS - 1) * 30000 + 3 * 30000 + 30000;

export const runMiniMaxTTS = (settings, spoken, mp3Out, srtOut, {spawn = spawnSync, env = process.env, log = (m) => process.stderr.write(m + '\n')} = {}) => {
  if (!env.MINIMAX_API_KEY) {
    throw new Error('narration.provider is "minimax" but MINIMAX_API_KEY is not set ' +
      '(export it, or run the render under a secret runner that provides it).');
  }
  const r = spawn(process.execPath, [path.join(here, 'tts-minimax-worker.mjs')], {
    input: JSON.stringify({body: minimaxBody(settings, spoken), text: spoken, mp3Out, srtOut}),
    encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env, timeout: WORKER_TIMEOUT_MS,
  });
  if (r.error) throw new Error(`minimax tts could not start: ${r.error.message}`);
  // Retries and a caption fallback are reported even when the line succeeds.
  if (r.status === 0 && r.stderr) log(`[minimax] "${spoken.slice(0, 40)}": ${r.stderr.trim()}`);
  if (r.status !== 0) {
    throw new Error(`minimax tts failed (${r.signal ? 'signal ' + r.signal : 'exit ' + r.status}) ` +
      `voice=${settings.voice} text="${spoken.slice(0, 60)}"\n${(r.stderr || '').trim()}`);
  }
};
