// A slow daemon request sends STATUS frames before its reply; neither client
// may take one for the answer.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import {once} from 'node:events';
import {ping} from '../lib/daemon.mjs';
import {daemonConn} from '../lib/agent-session.mjs';
import {tempDir} from './tmp.mjs';

const serve = async (t) => {
  const sock = path.join(tempDir(t, 'dp-'), 'd.sock');
  const server = net.createServer((c) => c.once('data', () => c.end('STATUS -- 4\ne30=;;\nSTATUS -- 4\ne30=;;\nOK done;;\n')));
  server.listen(sock);
  await once(server, 'listening');
  t.after(() => server.close());
  return sock;
};

test('a one-shot request skips progress frames', async (t) => {
  assert.equal(await ping(await serve(t)), 'OK done');
});

test('a held connection skips progress frames', async (t) => {
  const conn = daemonConn(await serve(t));
  assert.equal(await conn.req('TUNNEL START x'), 'OK done');
  conn.end();
});
