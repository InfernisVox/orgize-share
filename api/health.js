// GET /api/health → what is set up, so Orgize's „Prüfen“ can say exactly what is missing.
// Public answer: only yes/no facts (no values). With Orgize's Bearer secret it also says whether the secret matches.

import { createHash, timingSafeEqual } from 'node:crypto';
import { json } from '../lib/session.js';
import { redis, storageKind } from '../lib/store.js';

export const VERSION = 2;

export async function GET(request) {
  const secret = process.env.ORGIZE_SHARE_SECRET || '';
  const result = {
    service: 'orgize-share',
    version: VERSION,
    storage: storageKind === 'none' ? 'missing' : 'ok',
    storageKind,
    secret: !secret ? 'missing' : secret.length < 32 ? 'too-short' : 'set',
  };
  if (storageKind !== 'none') {
    try {
      const pong = await redis('PING');
      if (pong !== 'PONG') result.storage = 'error';
    } catch (e) {
      result.storage = 'error';
      result.storageError = String(e.message || e).replace(/[a-z]+:\/\/\S+/gi, '…').slice(0, 160);
    }
  }
  const header = request.headers.get('authorization') || '';
  if (header.startsWith('Bearer ') && result.secret === 'set') {
    const a = createHash('sha256').update(header.slice(7)).digest();
    const b = createHash('sha256').update(secret).digest();
    result.owner = timingSafeEqual(a, b);
  }
  result.ok = result.storage === 'ok' && result.secret === 'set' && result.owner !== false;
  return json(result);
}
