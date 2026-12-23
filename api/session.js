// GET    /api/session?id=…&from=n   → { gone, events: [{index, blob}], next }      (joined browser or orguys)
// POST   /api/session  {id, blob}                     → append an event               (joined browser or orguys)
// POST   /api/session  {id, blob, pin, create: true}  → start a session              (orguys only, Bearer secret)
// POST   /api/session  {id, pin, renewPin: true}      → new 30-minute password        (orguys only)
// DELETE /api/session?id=…                            → end a session                 (orguys only)
// DELETE /api/session?id=…&remove=<ref>               → remove one person             (orguys only)

import { append, authorize, checkBlob, create, end, fail, HttpError, json, MAX_BLOB, read, remove, renewPIN, requireOwner } from '../lib/session.js';

const MAX_BODY = 140 * 1024;

export async function GET(request) {
  try {
    const q = new URL(request.url).searchParams;
    const id = q.get('id');
    if (!(await authorize(request, id))) return json({ gone: true, events: [], next: 0 });
    return json(await read(id, Number(q.get('from') || 0)));
  } catch (e) { return fail(e); }
}

export async function POST(request) {
  try {
    if (!(request.headers.get('content-type') || '').includes('application/json')) throw new HttpError(415, 'json expected');
    const text = await request.text();
    if (text.length > MAX_BODY) throw new HttpError(413, 'payload too large');
    let body;
    try { body = JSON.parse(text); } catch { throw new HttpError(400, 'invalid json'); }
    if (body.create === true) {
      requireOwner(request);
      return json(await create(body.id, body.blob, body.pin), 201);
    }
    if (body.renewPin === true) {
      requireOwner(request);
      return json(await renewPIN(body.id, body.pin));
    }
    checkBlob(body.blob, MAX_BLOB);
    if (!(await authorize(request, body.id))) throw new HttpError(404, 'session not found');
    return json(await append(body.id, body.blob));
  } catch (e) { return fail(e); }
}

export async function DELETE(request) {
  try {
    requireOwner(request);
    const q = new URL(request.url).searchParams;
    if (q.has('remove')) return json(await remove(q.get('id'), q.get('remove')));
    await end(q.get('id'));
    return json({ ok: true });
  } catch (e) { return fail(e); }
}
