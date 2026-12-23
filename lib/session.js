// A cooking session is an append-only log of encrypted events.
// The server only ever sees opaque blobs: the key lives in the link's #fragment and never reaches it.
// On top of that, a 6-digit password (valid 30 min) gates who may fetch the blobs at all: a friend
// joins once with it and stays in until the session ends (HttpOnly cookie, plus a copy of the token in the
// browser so it can sign in again if the cookie is lost). orguys itself uses the owner secret and can
// remove someone: their token stops working at once.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { redis } from './store.js';

export const TTL_SECONDS = 24 * 60 * 60;       // sessions vanish after 24 h
export const PIN_SECONDS = 30 * 60;            // a password lets people join for 30 min
export const MAX_TRIES = 10;                   // wrong passwords until it is locked
export const MAX_EVENTS = 3000;                // per session
export const MAX_FIRST_BLOB = 128 * 1024;      // the recipe (base64 characters)
export const MAX_BLOB = 4 * 1024;              // a tick, servings change, …
export const MAX_READ = 300;                   // events per read

const ID_RE = /^[A-Za-z0-9_-]{22}$/;           // 16 random bytes, base64url
const BLOB_RE = /^[A-Za-z0-9_-]+$/;            // base64url(iv | ciphertext | tag)
const PIN_RE = /^\d{6}$/;

/** Replaceable in tests. */
export const clock = { now: () => Date.now() };

const metaKey = (id) => `s:${id}:meta`;
const logKey = (id) => `s:${id}:log`;
const triesKey = (id) => `s:${id}:tries`;
/** What orguys names to remove someone: the token's SHA-256 (the page sends it inside its encrypted hello). */
export const tokenRef = (token) => createHash('sha256').update(token).digest('base64url');
const refKey = (id, ref) => `s:${id}:tok:${ref}`;
const outKey = (id, ref) => `s:${id}:out:${ref}`;
const tokenKey = (id, token) => refKey(id, tokenRef(token));
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const cookieName = (id) => `k_${id}`;

export class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

export function checkID(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new HttpError(400, 'invalid session id');
  return id;
}

export function checkBlob(blob, max) {
  if (typeof blob !== 'string' || !BLOB_RE.test(blob) || blob.length < 40) throw new HttpError(400, 'invalid payload');
  if (blob.length > max) throw new HttpError(413, 'payload too large');
  return blob;
}

function checkPIN(pin) {
  if (typeof pin !== 'string' || !PIN_RE.test(pin)) throw new HttpError(400, 'invalid password');
  return pin;
}

function ownerSecret() {
  const secret = process.env.ORGIZE_SHARE_SECRET;
  if (!secret || secret.length < 32) throw new HttpError(503, 'sharing not configured');
  return secret;
}

const sameText = (a, b) =>
  timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());

export function isOwner(request) {
  const secret = ownerSecret();
  const header = request.headers.get('authorization') || '';
  const given = header.startsWith('Bearer ') ? header.slice(7) : '';
  return Boolean(given) && sameText(given, secret);
}

/** Only orguys (holding ORGIZE_SHARE_SECRET) may start or end sessions and set passwords. */
export function requireOwner(request) {
  if (!isOwner(request)) throw new HttpError(401, 'not allowed');
}

/** Stored instead of the password: keyed with the owner secret, so a storage dump alone can't be brute-forced. */
const pinHash = (id, pin) => createHmac('sha256', ownerSecret()).update(`${id}:${pin}`).digest('base64url');

async function meta(id) {
  const raw = await redis('GET', metaKey(id));
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function cookieToken(request, id) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === cookieName(id)) return rest.join('=');
  }
  return '';
}

/**
 * Who may read or append: orguys (owner secret) or a browser that joined with the password.
 * Returns false (without throwing) when the session doesn't exist, so callers can answer "gone".
 */
export async function authorize(request, id) {
  checkID(id);
  const m = await meta(id);
  if (!m) return false;
  if (isOwner(request)) return true;
  const token = cookieToken(request, id);
  if (token && TOKEN_RE.test(token)) {
    if (await redis('EXISTS', tokenKey(id, token))) return true;
    if (await redis('EXISTS', outKey(id, tokenRef(token)))) throw new HttpError(401, 'removed', { password: true, removed: true });
  }
  const now = clock.now();
  throw new HttpError(401, 'password required', {
    password: true, expired: now > m.pinExpires, locked: Number(await redis('GET', triesKey(id)) || 0) >= MAX_TRIES,
  });
}

export async function create(id, blob, pin) {
  checkID(id); checkBlob(blob, MAX_FIRST_BLOB); checkPIN(pin);
  const m = { created: clock.now(), pin: pinHash(id, pin), pinExpires: clock.now() + PIN_SECONDS * 1000 };
  const ok = await redis('SET', metaKey(id), JSON.stringify(m), 'NX', 'EX', TTL_SECONDS);
  if (ok !== 'OK') throw new HttpError(409, 'session exists');
  await redis('RPUSH', logKey(id), blob);
  await redis('EXPIRE', logKey(id), TTL_SECONDS);
  return { index: 0, pinExpires: m.pinExpires };
}

/** A fresh password for latecomers (also unlocks after too many wrong tries). */
export async function renewPIN(id, pin) {
  checkID(id); checkPIN(pin);
  const m = await meta(id);
  if (!m) throw new HttpError(404, 'session not found');
  m.pin = pinHash(id, pin);
  m.pinExpires = clock.now() + PIN_SECONDS * 1000;
  await redis('SET', metaKey(id), JSON.stringify(m), 'XX', 'KEEPTTL');
  await redis('DEL', triesKey(id));
  return { pinExpires: m.pinExpires };
}

/** Checks the password and returns a session token (for the cookie). */
export async function join(id, pin) {
  checkID(id);
  const m = await meta(id);
  if (!m) throw new HttpError(404, 'session not found');
  if (typeof pin !== 'string' || !PIN_RE.test(pin)) throw new HttpError(400, 'invalid password');
  if (clock.now() > m.pinExpires) throw new HttpError(410, 'password expired', { expired: true });
  // Count first (atomic), so parallel guessing can't exceed MAX_TRIES; a correct password gives its try back.
  const tries = await redis('INCR', triesKey(id));
  if (tries === 1) await redis('EXPIRE', triesKey(id), TTL_SECONDS);
  if (tries > MAX_TRIES) throw new HttpError(429, 'too many attempts', { locked: true });
  if (!sameText(pinHash(id, pin), m.pin)) {
    throw new HttpError(401, 'wrong password', { left: MAX_TRIES - tries, locked: tries >= MAX_TRIES });
  }
  await redis('DECR', triesKey(id));
  const token = randomBytes(32).toString('base64url');
  await redis('SET', tokenKey(id, token), '1', 'EX', TTL_SECONDS);
  return token;
}

/**
 * Signs a browser in again with the token it got from `join` (e.g. after its cookie was lost),
 * without the password, for as long as the session runs. Returns the same token.
 */
export async function resume(id, token) {
  checkID(id);
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new HttpError(400, 'invalid token');
  if (!(await redis('EXISTS', metaKey(id)))) throw new HttpError(404, 'session not found');
  if (await redis('EXISTS', tokenKey(id, token))) return token;
  if (await redis('EXISTS', outKey(id, tokenRef(token)))) throw new HttpError(401, 'removed', { removed: true });
  throw new HttpError(401, 'unknown token');
}

/** orguys removes someone: their token stops working, and their page says so. */
export async function remove(id, ref) {
  checkID(id);
  if (typeof ref !== 'string' || !TOKEN_RE.test(ref)) throw new HttpError(400, 'invalid ref');
  if (!(await redis('EXISTS', metaKey(id)))) throw new HttpError(404, 'session not found');
  await redis('DEL', refKey(id, ref));
  await redis('SET', outKey(id, ref), '1', 'EX', TTL_SECONDS);
  return { ok: true };
}

export async function append(id, blob) {
  checkID(id); checkBlob(blob, MAX_BLOB);
  if (!(await redis('EXISTS', metaKey(id)))) throw new HttpError(404, 'session not found');
  const length = await redis('LLEN', logKey(id));
  if (length >= MAX_EVENTS) throw new HttpError(429, 'session full');
  const n = await redis('RPUSH', logKey(id), blob);
  return { index: n - 1 };
}

/**
 * Events from index `from` on. `gone` is true once the session expired or was ended.
 * `checkGone: false` skips the existence check (one storage command instead of two, for frequent polls).
 */
export async function read(id, from = 0, { checkGone = true } = {}) {
  checkID(id);
  const start = Math.max(0, Number.isFinite(from) ? Math.floor(from) : 0);
  if (checkGone && !(await redis('EXISTS', metaKey(id)))) return { gone: true, events: [], next: start };
  const blobs = await redis('LRANGE', logKey(id), start, start + MAX_READ - 1);
  return { gone: false, events: blobs.map((blob, i) => ({ index: start + i, blob })), next: start + blobs.length };
}

export async function end(id) {
  checkID(id);
  await redis('DEL', metaKey(id), logKey(id), triesKey(id));
}

export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

export function fail(error) {
  if (error instanceof HttpError) return json({ error: error.message, ...error.extra }, error.status);
  if (error?.storage) {
    console.error(error);
    return json({ error: 'storage unavailable', storage: true }, 503);
  }
  console.error(error);
  return json({ error: 'server error' }, 500);
}
