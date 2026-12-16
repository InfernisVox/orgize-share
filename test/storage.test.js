// Storage backends and the health check. Runs with ORGIZE_SHARE_DEV=1 (see package.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import * as store from '../lib/store.js';
import * as health from '../api/health.js';
import * as session from '../api/session.js';
import { b64u } from '../public/crypto.js';

const SECRET = process.env.ORGIZE_SHARE_SECRET;
const base = 'http://local.test';

function withEnv(name, value, fn) {
  const had = Object.prototype.hasOwnProperty.call(process.env, name);
  const old = process.env[name];
  process.env[name] = value;
  store.configure();
  return Promise.resolve(fn()).finally(() => {
    if (had) process.env[name] = old; else Reflect.deleteProperty(process.env, name);
    store.configure();
  });
}

/** A tiny RESP server backed by the in-memory store. */
async function fakeRedis(seen) {
  const encode = (v) => v === null ? '$-1\r\n' : typeof v === 'number' ? `:${v}\r\n`
    : Array.isArray(v) ? `*${v.length}\r\n${v.map(encode).join('')}`
    : v === 'OK' || v === 'PONG' ? `+${v}\r\n` : `$${Buffer.byteLength(v)}\r\n${v}\r\n`;
  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const r = store.parseReply(buf);
        if (!r) break;
        buf = buf.subarray(r[1]);
        seen.push(r[0]);
        try { sock.write(encode(store.memory(r[0]))); } catch (e) { sock.write(`-ERR ${e.message}\r\n`); }
      }
    });
  });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  return server;
}

test('health says what is set up; owner flag only with the right secret', async () => {
  const call = (auth) => health.GET(new Request(`${base}/api/health`, { headers: auth ? { Authorization: `Bearer ${auth}` } : {} }));
  const pub = await (await call()).json();
  assert.equal(pub.service, 'orgize-share');
  assert.equal(pub.storage, 'ok');
  assert.equal(pub.secret, 'set');
  assert.equal(pub.owner, undefined);
  assert.equal(pub.ok, true);
  assert.equal((await (await call(SECRET)).json()).owner, true);
  const wrong = await (await call('x'.repeat(40))).json();
  assert.equal(wrong.owner, false);
  assert.equal(wrong.ok, false);
});

test('speaks the Redis protocol for a plain REDIS_URL (with password and full session flow)', async () => {
  const seen = [];
  const server = await fakeRedis(seen);
  try {
    await withEnv('REDIS_URL', `redis://default:pw%40x@127.0.0.1:${server.address().port}/0`, async () => {
      assert.equal(store.storageKind, 'redis');
      assert.equal(await store.redis('PING'), 'PONG');
      assert.deepEqual(seen[0], ['AUTH', 'pw@x']);
      assert.equal(await store.redis('SET', 'k', 'wört', 'NX', 'EX', 60), 'OK');
      assert.equal(await store.redis('GET', 'k'), 'wört');
      assert.equal(await store.redis('RPUSH', 'l', 'a', 'b'), 2);
      assert.deepEqual(await store.redis('LRANGE', 'l', 0, -1), ['a', 'b']);
      assert.equal(await store.redis('GET', 'nope'), null);
      await assert.rejects(store.redis('BOGUS', 'x'), /ERR/);

      const id = b64u.encode(randomBytes(16));
      const created = await session.POST(new Request(`${base}/api/session`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
        body: JSON.stringify({ id, blob: 'A'.repeat(60), pin: '123456', create: true }),
      }));
      assert.equal(created.status, 201);
      const read = await session.GET(new Request(`${base}/api/session?id=${id}`, { headers: { Authorization: `Bearer ${SECRET}` } }));
      assert.equal((await read.json()).events.length, 1);
      assert.equal((await (await health.GET(new Request(`${base}/api/health`))).json()).storageKind, 'redis');
    });
  } finally { server.close(); }
});

test('finds Upstash REST variables with any prefix', async () => {
  await withEnv('STORAGE_REST_API_URL', 'https://example.invalid', () =>
    withEnv('STORAGE_REST_API_TOKEN', 't', () => assert.equal(store.storageKind, 'upstash-rest')));
  assert.equal(store.storageKind, 'memory');
});

test('storage problems answer 503 and health names them', async () => {
  await withEnv('REDIS_URL', 'redis://127.0.0.1:1', async () => {   // nothing listens on port 1
    const res = await session.GET(new Request(`${base}/api/session?id=${b64u.encode(randomBytes(16))}`));
    assert.equal(res.status, 503);
    assert.equal((await res.json()).storage, true);
    const h = await (await health.GET(new Request(`${base}/api/health`))).json();
    assert.equal(h.storage, 'error');
    assert.equal(h.ok, false);
  });
});
