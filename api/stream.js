// GET /api/stream?id=…&from=n — Server-Sent Events with new (encrypted) events as they arrive.
// Vercel functions are short-lived, so the stream closes after ~25 s and the browser's EventSource
// reconnects on its own (Last-Event-ID tells us where to continue).

import { authorize, checkID, fail, read } from '../lib/session.js';

const WINDOW_MS = 25_000;
const POLL_MS = 1200;
const GONE_EVERY = 8;   // check whether the session still exists every ~10 s (and at the start)

export async function GET(request) {
  let id, from;
  try {
    const q = new URL(request.url).searchParams;
    id = checkID(q.get('id'));
    const last = Number(request.headers.get('last-event-id'));
    if (!(await authorize(request, id))) {
      return new Response('event: gone\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' } });
    }
    from = Number.isFinite(last) && request.headers.get('last-event-id') !== null ? last + 1 : Number(q.get('from') || 0);
  } catch (e) { return fail(e); }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (text) => controller.enqueue(encoder.encode(text));
      const started = Date.now();
      let next = from;
      let round = 0;
      send('retry: 1000\n\n');
      try {
        while (Date.now() - started < WINDOW_MS && !request.signal?.aborted) {
          const r = await read(id, next, { checkGone: round++ % GONE_EVERY === 0 });
          if (r.gone) { send('event: gone\ndata: {}\n\n'); break; }
          for (const e of r.events) send(`id: ${e.index}\ndata: ${e.blob}\n\n`);
          next = r.next;
          if (r.events.length === 0) send(': ping\n\n');
          await new Promise((res) => setTimeout(res, POLL_MS));
        }
      } catch (e) {
        console.error(e);
        send('event: error\ndata: {}\n\n');
      }
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
