// Runs the engine: agnt compiled to WebAssembly, off the page's thread.
/* global importScripts, Go, DecompressionStream */
'use strict';
importScripts(...['memfs.js', 'wasm_exec.js', 'backends.js'].map((f) => f + self.location.search));

let engine;
const started = new Promise((resolve, reject) => {
  self.agntLiveReady = (e) => { engine = e; resolve(); };
  self.agntLiveFailed = (m) => reject(new Error(m));
});

async function load(url, size) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('the engine did not download (HTTP ' + res.status + ')');
  let got = 0;
  const counted = res.body.pipeThrough(new TransformStream({
    transform(chunk, out) { got += chunk.length; self.postMessage({ progress: Math.min(1, got / size) }); out.enqueue(chunk); },
  }));
  return new Response(counted.pipeThrough(new DecompressionStream('gzip')), { headers: { 'Content-Type': 'application/wasm' } });
}

self.onmessage = async (ev) => {
  const m = ev.data;
  try {
    if (m.start) {
      self.agntLiveConfig = m.start;
      const go = new Go();
      go.env = { HOME: '/tmp', TMPDIR: '/tmp' };
      const { instance } = await WebAssembly.instantiateStreaming(load(m.start.engine, m.start.size), go.importObject);
      go.run(instance).then(() => self.postMessage({ fatal: 'The engine stopped. Reload the page to start it again.' }));
      await started;
      self.postMessage({ id: m.id });
      return;
    }
    await started;
    if (m.socket) { engine.socket(m.socket, m.origin); return; }
    const result = await engine[m.call](...m.args);
    const reply = { id: m.id, result };
    (m.port || self).postMessage(reply, result && result.body ? [result.body.buffer] : []);
  } catch (e) {
    (m.port || self).postMessage({ id: m.id, error: String((e && e.message) || e) });
  }
};
