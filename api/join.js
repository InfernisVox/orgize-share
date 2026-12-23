// POST /api/join {id, pin}   → sets an HttpOnly cookie for this session (valid as long as the session)
//                               and returns the token, so the page can sign in again without the password.
// POST /api/join {id, token} → the same cookie again for a token from an earlier join (cookie lost, tab reloaded).
// Wrong passwords count against the session; after 10 the password is locked until orguys sets a new one.

import { cookieName, fail, HttpError, join, json, resume, TTL_SECONDS } from '../lib/session.js';

export async function POST(request) {
  try {
    if (!(request.headers.get('content-type') || '').includes('application/json')) throw new HttpError(415, 'json expected');
    const text = await request.text();
    if (text.length > 1024) throw new HttpError(413, 'payload too large');
    let body;
    try { body = JSON.parse(text); } catch { throw new HttpError(400, 'invalid json'); }
    const token = body.token !== undefined && body.pin === undefined ? await resume(body.id, body.token) : await join(body.id, body.pin);
    const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
    return json({ ok: true, token }, 200, {
      'Set-Cookie': `${cookieName(body.id)}=${token}; Path=/api; Max-Age=${TTL_SECONDS}; HttpOnly; SameSite=Strict${secure}`,
    });
  } catch (e) { return fail(e); }
}
