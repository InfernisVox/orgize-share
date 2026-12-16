// A cooking session is an append-only log of encrypted events.
// The server only ever sees opaque blobs: the key lives in the link's #fragment and never reaches it.

import { createHash, timingSafeEqual } from 'node:crypto';
import { redis } from './store.js';

export const TTL_SECONDS = 24 * 60 * 60;       // sessions vanish after 24 h
export const MAX_EVENTS = 3000;                // per session
export const MAX_FIRST_BLOB = 128 * 1024;      // the recipe (base64 characters)
export const MAX_BLOB = 4 * 1024;              // a tick, servings change, …
export const MAX_READ = 300;                   // events per read

const ID_RE = /^[A-Za-z0-9_-]{22}$/;           // 16 random bytes, base64url
const BLOB_RE = /^[A-Za-z0-9_-]+$/;            // base64url(iv | ciphertext | tag)

const metaKey = (id) => `s:${id}:meta`;
const logKey = (id) => `s:${id}:log`;

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function checkID(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new HttpError(400, 'invalid session id');
  return id;
}

function checkBlob(blob, max) {
  if (typeof blob !== 'string' || !BLOB_RE.test(blob) || blob.length < 40) throw new HttpError(400, 'invalid payload');
  if (blob.length > max) throw new HttpError(413, 'payload too large');
  return blob;
}

/** Only Orgize (holding ORGIZE_SHARE_SECRET) may start or end sessions; friends may only append. */
export function requireOwner(request) {
  const secret = process.env.ORGIZE_SHARE_SECRET;
  if (!secret || secret.length < 32) throw new HttpError(503, 'sharing not configured');
  const header = request.headers.get('authorization') || '';
  const given = header.startsWith('Bearer ') ? header.slice(7) : '';
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(secret).digest();
  if (!given || !timingSafeEqual(a, b)) throw new HttpError(401, 'not allowed');
}

export async function create(id, blob) {
  checkID(id); checkBlob(blob, MAX_FIRST_BLOB);
  const ok = await redis('SET', metaKey(id), String(Date.now()), 'NX', 'EX', TTL_SECONDS);
  if (ok !== 'OK') throw new HttpError(409, 'session exists');
  await redis('RPUSH', logKey(id), blob);
  await redis('EXPIRE', logKey(id), TTL_SECONDS);
  return { index: 0 };
}

export async function append(id, blob) {
  checkID(id); checkBlob(blob, MAX_BLOB);
  if (!(await redis('EXISTS', metaKey(id)))) throw new HttpError(404, 'session not found');
  const length = await redis('LLEN', logKey(id));
  if (length >= MAX_EVENTS) throw new HttpError(429, 'session full');
  const n = await redis('RPUSH', logKey(id), blob);
  return { index: n - 1 };
}

/** Events from index `from` on. `gone` is true once the session expired or was ended. */
export async function read(id, from = 0) {
  checkID(id);
  const start = Math.max(0, Number.isFinite(from) ? Math.floor(from) : 0);
  if (!(await redis('EXISTS', metaKey(id)))) return { gone: true, events: [], next: start };
  const blobs = await redis('LRANGE', logKey(id), start, start + MAX_READ - 1);
  return { gone: false, events: blobs.map((blob, i) => ({ index: start + i, blob })), next: start + blobs.length };
}

export async function end(id) {
  checkID(id);
  await redis('DEL', metaKey(id), logKey(id));
}

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export function fail(error) {
  if (error instanceof HttpError) return json({ error: error.message }, error.status);
  console.error(error);
  return json({ error: 'server error' }, 500);
}
