// A stand-in for the service in test/soak.mjs: 4 updates a second, slow pictures (600 ms), counts the requests in flight.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
const dir = path.dirname(url.fileURLToPath(import.meta.url));
const PORT = 18799;
let v = 0,
  inflight = 0,
  maxInflight = 0,
  perTab = {},
  maxPerTab = 0,
  shots = 0,
  streamsOpen = 0,
  paused = false;
const clients = new Set();
const tab = (i, extra) => ({
  id: 't' + i,
  profile: 'work',
  title: 'Page ' + i,
  url: 'https://ex' + i + '.test/',
  host: 'ex' + i + '.test',
  who: 'agent-' + i,
  what: 'Job number ' + i,
  action: 'Clicking',
  since: Date.now() - 6e5,
  lastAt: Date.now(),
  shot: '/shot/t' + i + '?v=' + v,
  icon: '/icon/t' + i,
  closesAt: null,
  pinned: false,
  ...extra,
});
const state = () => ({
  now: Date.now(),
  active: [tab(1), tab(2), tab(3)],
  waiting: [tab(4, { action: '' })],
  idle: [tab(5, { closesAt: Date.now() + 2.4e6, shot: '/shot/t5?v=1' })],
  profiles: [{ name: 'work', title: 'Work', note: '', port: 9301, state: 'awake', tabs: 5, sleepsAt: null, managed: true }],
  recent: [],
});
setInterval(() => {
  v++;
  if (paused) return;
  const d = 'data: ' + JSON.stringify(state()) + '\n\n';
  for (const c of clients) c.write(d);
}, 250);
const svg = t =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 880" width="1280" height="880"><rect width="1280" height="880" fill="#fff"/><text x="40" y="100" font-size="60">${t}</text></svg>`;
http
  .createServer((q, s) => {
    const u = new URL(q.url, 'http://x');
    if (u.pathname === '/')
      return (s.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }), s.end(fs.readFileSync(path.join(dir, '../wall.html'))));
    if (u.pathname === '/api/state') return (s.writeHead(200, { 'content-type': 'application/json' }), s.end(JSON.stringify(state())));
    if (u.pathname === '/api/stream') {
      if (paused) {
        s.destroy();
        return;
      }
      s.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      clients.add(s);
      streamsOpen++;
      s.write('data: ' + JSON.stringify(state()) + '\n\n');
      q.on('close', () => {
        clients.delete(s);
        streamsOpen--;
      });
      return;
    }
    if (u.pathname.startsWith('/shot/')) {
      const id = u.pathname.split('/')[2];
      shots++;
      inflight++;
      perTab[id] = (perTab[id] || 0) + 1;
      maxInflight = Math.max(maxInflight, inflight);
      maxPerTab = Math.max(maxPerTab, perTab[id]);
      setTimeout(() => {
        inflight--;
        perTab[id]--;
        s.writeHead(200, { 'content-type': 'image/svg+xml' });
        s.end(svg(id + ' ' + u.search));
      }, 600);
      return;
    }
    if (u.pathname.startsWith('/icon/'))
      return (
        s.writeHead(200, { 'content-type': 'image/svg+xml' }),
        s.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#38c"/></svg>')
      );
    if (u.pathname === '/_stats') return s.end(JSON.stringify({ inflight, maxInflight, maxPerTab, shots, streamsOpen }));
    if (u.pathname === '/_drop') {
      paused = true;
      for (const c of clients) c.destroy();
      return s.end('ok');
    }
    if (u.pathname === '/_resume') {
      paused = false;
      return s.end('ok');
    }
    if (q.method === 'POST' && u.pathname.startsWith('/api/')) {
      if (q.headers['x-wall'] !== '1') return (s.writeHead(403), s.end('{"error":"no header"}'));
      if (u.pathname.includes('/sleep'))
        return (s.writeHead(409, { 'content-type': 'application/json' }), s.end('{"error":"an agent is working here"}'));
      return (s.writeHead(200, { 'content-type': 'application/json' }), s.end('{"ok":true}'));
    }
    s.writeHead(404);
    s.end();
  })
  .listen(PORT, '127.0.0.1', () => console.log('fake on', PORT));
