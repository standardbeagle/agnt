// Routes the sample app's requests to the engine in the demo's own tab. It
// answers only for pages under run/, in/, crawl/ and replay/; everything else on the
// docs site goes to the network untouched.
'use strict';
const BASE = new URL('./', self.location).pathname;
const RUN = new RegExp('^' + BASE + '(?:run|in|crawl|replay)/([a-z0-9]+)(?:[/?#]|$)');
const owners = new Map(); // demo id -> client id of the tab running its engine

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (ev) => ev.waitUntil(self.clients.claim()));

const demoOf = (url) => { const u = new URL(url); const m = u.origin === self.location.origin && RUN.exec(u.pathname); return m ? m[1] : ''; };

function ask(client, message, transfer) {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = (ev) => resolve(ev.data);
    client.postMessage(message, [ch.port2, ...(transfer || [])]);
  });
}

// The browser may stop this worker between requests, so an unknown demo's tab
// is found again by asking.
async function ownerOf(sid) {
  const known = owners.get(sid) && await self.clients.get(owners.get(sid));
  if (known) return known;
  const tabs = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((c) => new URL(c.url).pathname.startsWith(BASE) && !demoOf(c.url));
  const owner = await Promise.any(tabs.map(async (c) => { if (await ask(c, { whose: sid }) !== true) throw 0; return c; })).catch(() => null);
  if (owner) owners.set(sid, owner.id);
  return owner;
}

async function answer(req, sid) {
  const owner = await ownerOf(sid);
  if (!owner) {
    return new Response('<!doctype html><meta charset="utf-8"><title>agnt live demo</title><p style="font:16px/1.5 system-ui;margin:3rem">This page belongs to a live demo that is no longer open. <a target="_top" href="' + BASE + '">Start a demo</a>.</p>',
      { status: 410, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  const url = new URL(req.url);
  const body = req.method === 'GET' || req.method === 'HEAD' ? null : await req.arrayBuffer();
  const r = await ask(owner, {
    request: { method: req.method, path: url.pathname + url.search, headers: [...req.headers], body, dest: req.destination, navigate: req.mode === 'navigate' },
  }, body ? [body] : []);
  if (r.error) return Response.error();
  const { status, headers } = r.result;
  return new Response([101, 204, 205, 304].includes(status) || req.method === 'HEAD' ? null : r.result.body, { status, headers });
}

self.addEventListener('fetch', (ev) => {
  const own = demoOf(ev.request.url);
  if (own) { ev.respondWith(answer(ev.request, own)); return; }
  if (ev.request.mode === 'navigate' || new URL(ev.request.url).origin !== self.location.origin) return;
  // A request from a demo page to any other path is the sample app's own. The
  // tab running the demo is not one of those pages, so the engine's own files
  // still come from the network.
  const from = ev.request.referrer && demoOf(ev.request.referrer);
  if (from) { ev.respondWith(answer(ev.request, from)); return; }
  ev.respondWith((async () => {
    const c = ev.clientId && await self.clients.get(ev.clientId);
    const sid = c && demoOf(c.url);
    return sid ? answer(ev.request, sid) : fetch(ev.request);
  })());
});
