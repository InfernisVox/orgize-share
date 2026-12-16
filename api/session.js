// GET    /api/session?id=…&from=n   → { gone, events: [{index, blob}], next }
// POST   /api/session  {id, blob}               → append an event (anyone holding the link)
// POST   /api/session  {id, blob, create: true} → start a session (Orgize only, Bearer secret)
// DELETE /api/session?id=…                      → end a session (Orgize only)

import { append, create, end, fail, HttpError, json, read, requireOwner } from '../lib/session.js';

const MAX_BODY = 140 * 1024;

export async function GET(request) {
  try {
    const q = new URL(request.url).searchParams;
    return json(await read(q.get('id'), Number(q.get('from') || 0)));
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
      return json(await create(body.id, body.blob), 201);
    }
    return json(await append(body.id, body.blob));
  } catch (e) { return fail(e); }
}

export async function DELETE(request) {
  try {
    requireOwner(request);
    await end(new URL(request.url).searchParams.get('id'));
    return json({ ok: true });
  } catch (e) { return fail(e); }
}
