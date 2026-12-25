// The life of tabs and of Chrome itself, on the test profile with short timeouts. Started by test/canary.sh.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
const HERE = path.join(import.meta.dirname, '.canary');
const B = 'http://127.0.0.1:18999',
  W = 'http://127.0.0.1:18791';
let bad = 0;
const T = Date.now();
const ok = (n, c, x = '') => {
  if (!c) bad++;
  console.log(((Date.now() - T) / 1000).toFixed(1).padStart(5), c ? 'ok  ' : 'FAIL', n, x);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const st = async () => (await fetch(`${W}/api/state`)).json();
const prof = async () => (await st()).profiles[0];
const post = (p, b) => fetch(`${W}/api/${p}`, { method: 'POST', headers: { 'x-wall': '1' }, body: b && JSON.stringify(b) });
const until = async (f, ms) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await f()) return Date.now() - t;
    await sleep(200);
  }
  return 0;
};
const nu = async (u, h = {}) => (await fetch(`${B}/json/new?${encodeURIComponent(u)}`, { method: 'PUT', headers: h })).json();
const ws = async u => {
  const w = new WebSocket(u);
  await new Promise((r, j) => {
    w.onopen = r;
    w.onerror = () => j(new Error('ws'));
  });
  let i = 0;
  const m = new Map();
  w.onmessage = e => {
    const d = JSON.parse(e.data);
    if (d.id) m.get(d.id)?.(d);
  };
  return {
    w,
    s: (method, params = {}, sessionId) =>
      new Promise(r => {
        const id = ++i;
        m.set(id, r);
        w.send(JSON.stringify({ id, method, params, sessionId }));
        setTimeout(() => r({ error: 'timeout' }), 6000);
      }),
  };
};
const helper = () => JSON.parse(execFileSync(path.join(HERE, 'helper'), ['state']));
// clean start
for (const t of [...(await st()).idle, ...(await st()).active]) await post(`tab/${t.id}/close`);
ok('sleeps when empty', await until(async () => (await prof()).state === 'asleep', 25000));
ok(
  'quiet probe does not wake it',
  (await fetch(`${B}/json/version`, { headers: { 'x-agentscreen-probe': '1' } })).status === 503 && (await prof()).state === 'asleep',
);
// ten callers at once wake one Chrome
const vs = await Promise.all(Array.from({ length: 10 }, () => fetch(`${B}/json/version`).then(r => r.json())));
const pids = execFileSync('/bin/sh', ['-c', `pgrep -f "user-data-dir=${HERE}/profile" | xargs ps -o command= -p | grep -vc -- "--type="`])
  .toString()
  .trim();
ok('10 parallel wake-ups, one Chrome', new Set(vs.map(v => v.webSocketDebuggerUrl)).size === 1 && pids === '1', 'mains ' + pids);
ok('address shown is the public port', vs[0].webSocketDebuggerUrl.startsWith('ws://127.0.0.1:18999/'));
// an old browser address still works
const old = await ws('ws://127.0.0.1:18999/devtools/browser/00000000-0000-0000-0000-000000000000');
ok('stale browser address works', (await old.s('Browser.getVersion')).result?.product);
// label, wait, pin
const a = await nu('https://example.com/a');
await post('say', { port: 18999, targetId: a.id, who: 'mail-bot', what: 'Needs a sign-in', wait: true });
let s = await st();
ok(
  'waiting tab is listed and never expires',
  s.waiting.length === 1 && s.waiting[0].closesAt === null && s.waiting[0].what === 'Needs a sign-in',
);
const b = await nu('https://example.com/b');
await post(`tab/${b.id}/pin`);
const c1 = await nu('https://example.com/c'),
  c2 = await nu('https://example.com/c');
const d = await nu('https://example.com/d');
const dws = await ws(d.webSocketDebuggerUrl);
await sleep(900);
const cp = Number(execFileSync('/usr/sbin/lsof', ['-nP', '-iTCP:28999', '-sTCP:LISTEN', '-t']).toString().trim());
const me = helper().chromes.find(x => x.pid === cp);
ok('new tabs: Chrome stays hidden and inactive', me && me.hidden && !me.active, JSON.stringify(me));
const shot = await fetch(`${W}/shot/${d.id}`);
ok(
  'picture of a covered tab',
  (shot.status === 200 && (await shot.arrayBuffer()).byteLength > 2000) ||
    (await until(async () => (await fetch(`${W}/shot/${d.id}`)).status === 200, 4000)),
);
ok('cross-site read refused', (await fetch(`${W}/shot/${d.id}`, { headers: { 'sec-fetch-site': 'cross-site' } })).status === 403);
const gone = await until(async () => {
  s = await st();
  return !JSON.stringify([s.idle, s.active]).includes('example.com/c');
}, 30000);
ok('duplicate and abandoned tabs closed', gone, `${gone} ms`);
{
  const L = async () => JSON.stringify([(await st()).idle, (await st()).active]),
    hdr = { 'x-agent': encodeURIComponent('quick-job | test') };
  const e = await nu('https://example.com/draft'),
    n = await nu('https://example.com/plain'),
    q = await nu('https://example.com/quick', hdr),
    ew = await ws(e.webSocketDebuggerUrl);
  await until(
    async () =>
      (await ew.s('Runtime.evaluate', { expression: "document.readyState+location.pathname==='complete/draft'" })).result?.result?.value,
    8000,
  );
  await sleep(300);
  await ew.s('Runtime.evaluate', {
    expression:
      "document.body.innerHTML='<div id=h></div>';h.attachShadow({mode:'open'}).innerHTML='<div contenteditable=true>a post nobody sent</div>'",
  });
  ew.w.close();
  const tq = await until(async () => !(await L()).includes(q.id), 20000),
    still = (await L()).includes(n.id);
  ok('a job marked quick is cleaned first', tq && still, `${tq} ms`);
  const tn = await until(async () => !(await L()).includes(n.id), 30000);
  await sleep(5000);
  ok('unsent post keeps its tab, empty one closes', tn && (await L()).includes(e.id), `${tn} ms`);
  await post(`tab/${e.id}/close`);
}
s = await st();
ok(
  'kept: waiting, pinned, tab with a client',
  [a, b, d].every(x => JSON.stringify([s.idle, s.active, s.waiting]).includes(x.id)),
  s.recent.map(r => r.url.slice(-2) + ':' + r.reason).join(' '),
);
ok('sleep refused while a tab waits', (await post('profile/canary/sleep')).status === 409);
// the last page: Chrome must keep one
await post(`tab/${a.id}/close`);
await post(`tab/${b.id}/close`);
await dws.s('Page.close');
await sleep(900);
let pages = [];
await until(async () => {
  pages = (await (await fetch(`${B}/json/list`)).json()).filter(t => t.type === 'page');
  return pages.length === 1;
}, 9000);
ok('one blank page is left', pages.length === 1 && pages[0].url === 'about:blank', pages.map(p => p.url).join());
ok('a connected client keeps Chrome awake', !(await until(async () => (await prof()).state === 'asleep', 12000)));
old.w.close();
ok('sleeps after the client left', await until(async () => (await prof()).state === 'asleep', 25000));
console.log(bad ? `${bad} FAILED` : 'ALL OK');
process.exit(bad ? 1 : 0);
