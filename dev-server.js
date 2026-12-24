// Local stand-in for Vercel (only for development and tests): static files from public/,
// /k/<id> → k.html, /e/<id> → e.html, /api/* → the same handlers Vercel runs. Listens on 127.0.0.1 only.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import * as session from './api/session.js';
import * as stream from './api/stream.js';
import * as joinRoute from './api/join.js';
import * as health from './api/health.js';

const port = Number(process.env.PORT || 8787);
const root = new URL('./public/', import.meta.url).pathname;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png' };
const routes = { '/api/session': session, '/api/stream': stream, '/api/join': joinRoute, '/api/health': health };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  const mod = routes[url.pathname];
  if (mod) {
    const handler = mod[req.method];
    if (!handler) { res.writeHead(405).end(); return; }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const ac = new AbortController();
    req.on('close', () => ac.abort());
    const request = new Request(url, { method: req.method, headers: req.headers, signal: ac.signal,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
    const response = await handler(request);
    const headers = Object.fromEntries(response.headers);
    const cookies = response.headers.getSetCookie();
    if (cookies.length) headers['set-cookie'] = cookies;
    res.writeHead(response.status, headers);
    if (response.body) for await (const chunk of response.body) res.write(chunk);
    res.end();
    return;
  }
  let path = url.pathname.startsWith('/k/') ? '/k.html' : url.pathname.startsWith('/e/') ? '/e.html' : url.pathname === '/' ? '/index.html' : url.pathname;
  if (!extname(path)) path += '.html';
  const file = normalize(join(root, path));
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch { res.writeHead(404).end('not found'); }
}).listen(port, '127.0.0.1', () => console.log(`orgize-share dev on http://127.0.0.1:${port}`));
