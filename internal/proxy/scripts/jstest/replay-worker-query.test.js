// @vitest-environment node
// The replaytest in-page worker (internal/replaytest/worker.js) picks a
// recording for a GET by its query values the way the CDP matcher does
// (internal/replaytest/query.go). The cases live in
// internal/replaytest/testdata/query_match_cases.json, which a Go test
// (TestReplayQueryMatchSharedCases) reads too, so the two cannot drift.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const REPLAYTEST = new URL('../../../replaytest/', import.meta.url);
const WORKER_SRC = readFileSync(new URL('worker.js', REPLAYTEST), 'utf8');
const { cases } = JSON.parse(readFileSync(new URL('testdata/query_match_cases.json', REPLAYTEST), 'utf8'));

const PAGE = 'http://127.0.0.1:8080';

// boot runs the shipped worker source with a recording set and returns ask,
// which sends one match message and returns the reply.
function boot(recordings, { version = 2, ignoreQuery = [] } = {}) {
  let reply = null;
  const self = { postMessage: (m) => { reply = m; } };
  new Function('self', WORKER_SRC)(self);
  const blobs = {};
  recordings.forEach((r) => { blobs[r.body_ref] = r.body_ref; });
  self.onmessage({ data: { type: 'init', payload: { activePreset: '', blobs, recordings, version, ignoreQuery } } });
  let id = 0;
  return (url, method = 'GET') => {
    reply = null;
    self.onmessage({ data: { type: 'match', id: ++id, method, url, pageOrigin: PAGE } });
    return reply;
  };
}

describe('replay worker query values (shared cases)', () => {
  it('has the shared cases', () => {
    expect(cases.length).toBeGreaterThan(20);
    expect(cases.map((c) => c.name)).toContain('action=a vs action=b');
  });

  for (const c of cases) {
    it(c.name, () => {
      const ask = boot([{ match: c.recorded, status: 200, body_ref: 'hit', hits: 1 }],
        { version: c.version || 2, ignoreQuery: c.ignore_query || [] });
      const r = ask(c.live);
      expect(r.miss ? 'miss' : r.body, `recorded ${JSON.stringify(c.recorded)} vs ${c.live}`)
        .toBe(c.match ? 'hit' : 'miss');
    });
  }
});

describe('replay worker recording order', () => {
  const ajax = (action) => ({
    match: { method: 'GET', path: '/wp-admin/admin-ajax.php', query_keys: ['action', '_ajax_nonce'],
      query: { action: [action], _ajax_nonce: ['0f3a9c2b1d'] } },
    status: 200, body_ref: action, hits: 1,
  });

  it('answers each request with its own recording, in any order', () => {
    const ask = boot([ajax('load_a'), ajax('load_b')]);
    expect(ask('/wp-admin/admin-ajax.php?action=load_b&_ajax_nonce=77aa11bb22&_=1765400000000').body).toBe('load_b');
    expect(ask(`${PAGE}/wp-admin/admin-ajax.php?_ajax_nonce=x&action=load_a`).body).toBe('load_a');
    expect(ask('/wp-admin/admin-ajax.php?action=delete_all&_ajax_nonce=x').miss).toBe(true);
  });

  it('uses each recording for its hits, then the last match keeps answering', () => {
    const rec = (ref, hits) => ({ match: { method: 'GET', path: '/api/list', query_keys: ['page'], query: { page: ['1'] } }, status: 200, body_ref: ref, hits });
    const ask = boot([rec('first', 2), rec('second', 1)]);
    expect([1, 2, 3, 4].map(() => ask('/api/list?page=1').body)).toEqual(['first', 'first', 'second', 'second']);
  });
});
