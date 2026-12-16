// Storage: Upstash Redis over its REST API (no SDK, no extra dependency).
// Vercel's Upstash integration sets KV_REST_API_URL / KV_REST_API_TOKEN (older setups: UPSTASH_REDIS_REST_*).
// For local development only (ORGIZE_SHARE_DEV=1) an in-memory store is used instead.

const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const dev = process.env.ORGIZE_SHARE_DEV === '1';

export function configured() {
  return Boolean((url && token) || dev);
}

/** Runs one Redis command, e.g. redis('RPUSH', key, value). */
export async function redis(...command) {
  if (!url || !token) {
    if (dev) return memory(command);
    throw new Error('storage not configured');
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
    cache: 'no-store',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(json.error || `storage error ${res.status}`);
  return json.result;
}

// ---- in-memory stand-in for local tests (subset of Redis) ----
const mem = new Map(); // key -> { value, expires }

function live(key) {
  const e = mem.get(key);
  if (!e) return undefined;
  if (e.expires && e.expires < Date.now()) { mem.delete(key); return undefined; }
  return e;
}

function memory([cmd, key, ...args]) {
  switch (cmd.toUpperCase()) {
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
