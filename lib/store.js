// Storage: any Redis that Vercel's marketplace attaches.
//  1. Upstash REST (KV_REST_API_URL / KV_REST_API_TOKEN, UPSTASH_REDIS_REST_*, or any <PREFIX>_REST_API_URL/_TOKEN pair)
//  2. A plain Redis URL (REDIS_URL, KV_URL, <PREFIX>_REDIS_URL …; redis:// or rediss:// with TLS), spoken directly
//     via the Redis protocol (RESP) over node:net/tls, no dependency.
// For local development only (ORGIZE_SHARE_DEV=1 without any of the above) an in-memory store is used.

import net from 'node:net';
import tls from 'node:tls';

const env = process.env;
const dev = env.ORGIZE_SHARE_DEV === '1';

function findREST() {
  const pairs = [['KV_REST_API_URL', 'KV_REST_API_TOKEN'], ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN']];
  for (const name of Object.keys(env)) {
    if (name.endsWith('_REST_API_URL') || name.endsWith('_REDIS_REST_URL')) pairs.push([name, name.replace(/_URL$/, '_TOKEN')]);
  }
  for (const [u, t] of pairs) if (env[u] && env[t]) return { url: env[u], token: env[t] };
  return null;
}

function findRedisURL() {
  const names = ['REDIS_URL', 'KV_URL', ...Object.keys(env).filter((n) => /(^|_)(REDIS|KV)_URL$/.test(n) && !n.includes('REST'))];
  for (const n of names) if (/^rediss?:\/\//.test(env[n] || '')) return env[n];
  return null;
}

let rest = null;
let redisURL = null;
/** Which storage is in use: 'upstash-rest', 'redis', 'memory' or 'none'. */
export let storageKind = 'none';

/** Reads the environment (again). Called at load; tests call it after changing process.env. */
export function configure() {
  rest = findREST();
  redisURL = rest ? null : findRedisURL();
  storageKind = rest ? 'upstash-rest' : redisURL ? 'redis' : dev ? 'memory' : 'none';
  connection?.socket.destroy();
  connection = null;
}

export class StorageError extends Error {
  constructor(message) { super(message); this.storage = true; }
}

export function configured() { return storageKind !== 'none'; }

/** Runs one Redis command, e.g. redis('RPUSH', key, value). Results look the same for every backend. */
export async function redis(...command) {
  if (rest) return restCommand(command);
  if (redisURL) return respCommand(command);
  if (dev) return memory(command);
  throw new StorageError('storage not configured');
}

async function restCommand(command) {
  let res;
  try {
    res = await fetch(rest.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${rest.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
      cache: 'no-store',
    });
  } catch (e) { throw new StorageError(`storage unreachable: ${e.message}`); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new StorageError(json.error || `storage error ${res.status}`);
  return json.result;
}

// ---- minimal RESP client (one cached connection per function instance) ----

let connection = null;

export function encodeCommand(args) {
  let out = `*${args.length}\r\n`;
  for (const a of args) { const s = String(a); out += `$${Buffer.byteLength(s)}\r\n${s}\r\n`; }
  return out;
}

/** Parses one reply (or command) from buf at offset; returns [value, nextOffset] or null when incomplete. */
export function parseReply(buf, offset = 0) {
  if (buf.length <= offset) return null;
  const end = buf.indexOf('\r\n', offset);
  if (end < 0) return null;
  const type = String.fromCharCode(buf[offset]);
  const line = buf.toString('utf8', offset + 1, end);
  const next = end + 2;
  switch (type) {
    case '+': return [line, next];
    case '-': return [new StorageError(line), next];
    case ':': return [Number(line), next];
    case '$': {
      const len = Number(line);
      if (len < 0) return [null, next];
      if (buf.length < next + len + 2) return null;
      return [buf.toString('utf8', next, next + len), next + len + 2];
    }
    case '*': {
      const n = Number(line);
      if (n < 0) return [null, next];
      const items = []; let at = next;
      for (let i = 0; i < n; i++) {
        const r = parseReply(buf, at);
        if (!r) return null;
        items.push(r[0]); at = r[1];
      }
      return [items, at];
    }
    default: throw new StorageError(`bad reply type ${type}`);
  }
}

function connect() {
  const url = new URL(redisURL);
  const secure = url.protocol === 'rediss:';
  const opts = { host: url.hostname, port: Number(url.port || 6379) };
  const socket = secure ? tls.connect({ ...opts, servername: url.hostname }) : net.connect(opts);
  socket.unref?.();
  const c = { socket, waiting: [], buf: Buffer.alloc(0), dead: false };
  const failAll = (e) => {
    c.dead = true;
    if (connection === c) connection = null;
    for (const w of c.waiting.splice(0)) { clearTimeout(w.timer); w.reject(new StorageError(`storage connection: ${e?.message || 'closed'}`)); }
  };
  socket.on('data', (d) => {
    c.buf = c.buf.length ? Buffer.concat([c.buf, d]) : d;
    try {
      for (;;) {
        const r = parseReply(c.buf);
        if (!r) break;
        c.buf = c.buf.subarray(r[1]);
        const w = c.waiting.shift();
        if (!w) continue;
        clearTimeout(w.timer);
        r[0] instanceof Error ? w.reject(r[0]) : w.resolve(r[0]);
      }
    } catch (e) { failAll(e); socket.destroy(); }
  });
  socket.on('error', failAll);
  socket.on('close', () => failAll());
  c.send = (args) => new Promise((resolve, reject) => {
    if (c.dead) { reject(new StorageError('storage connection closed')); return; }
    const timer = setTimeout(() => { failAll(new Error('timeout')); socket.destroy(); }, 8000);
    timer.unref?.();
    c.waiting.push({ resolve, reject, timer });
    socket.write(encodeCommand(args));
  });
  const user = decodeURIComponent(url.username || '');
  const pass = decodeURIComponent(url.password || '');
  const db = url.pathname.replace('/', '');
  c.ready = (async () => {
    if (pass) await c.send(user && user !== 'default' ? ['AUTH', user, pass] : ['AUTH', pass]);
    if (db && db !== '0') await c.send(['SELECT', db]);
  })();
  c.ready.catch(() => {});
  return c;
}

async function respCommand(command) {
  if (!connection || connection.dead) connection = connect();
  const c = connection;
  try {
    await c.ready;
    return await c.send(command);
  } catch (e) {
    throw e instanceof StorageError ? e : new StorageError(e.message);
  }
}

// ---- in-memory stand-in for local tests (subset of Redis) ----
const mem = new Map(); // key -> { value, expires }

function live(key) {
  const e = mem.get(key);
  if (!e) return undefined;
  if (e.expires && e.expires < Date.now()) { mem.delete(key); return undefined; }
  return e;
}

export function memory([cmd, key, ...args]) {
  switch (cmd.toUpperCase()) {
    case 'PING': return 'PONG';
    case 'AUTH': case 'SELECT': return 'OK';
    case 'SET': {
      const nx = args.includes('NX');
      const xx = args.includes('XX');
      const ex = args.indexOf('EX');
      const old = live(key);
      if (nx && old) return null;
      if (xx && !old) return null;
      const expires = ex >= 0 ? Date.now() + Number(args[ex + 1]) * 1000 : args.includes('KEEPTTL') && old ? old.expires : 0;
      mem.set(key, { value: args[0], expires });
      return 'OK';
    }
    case 'INCR': case 'DECR': {
      const e = live(key) || { value: '0', expires: 0 };
      e.value = String(Number(e.value) + (cmd.toUpperCase() === 'INCR' ? 1 : -1));
      mem.set(key, e); return Number(e.value);
    }
    case 'GET': return live(key)?.value ?? null;
    case 'EXISTS': return live(key) ? 1 : 0;
    case 'DEL': { let n = 0; for (const k of [key, ...args]) n += mem.delete(k) ? 1 : 0; return n; }
    case 'EXPIRE': { const e = live(key); if (!e) return 0; e.expires = Date.now() + Number(args[0]) * 1000; return 1; }
    case 'RPUSH': {
      const e = live(key) || { value: [], expires: 0 };
      e.value.push(...args); mem.set(key, e); return e.value.length;
    }
    case 'LLEN': return live(key)?.value.length ?? 0;
    case 'LRANGE': {
      const list = live(key)?.value ?? [];
      const start = Number(args[0]); const stop = Number(args[1]);
      return list.slice(start, stop === -1 ? undefined : stop + 1);
    }
    default: throw new Error(`memory store: ${cmd} not supported`);
  }
}

export function resetMemory() { mem.clear(); }

configure();
