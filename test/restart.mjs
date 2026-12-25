// A tab that waits for the person survives a restart of the service, a crash of Chrome, and both at once. Started by test/canary.sh.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const B = 'http://127.0.0.1:18999',
  W = 'http://127.0.0.1:18791',
  HERE = path.join(import.meta.dirname, '.canary');
let bad = 0;
const ok = (n, c, x = '') => {
    if (!c) bad++;
    console.log(c ? 'ok  ' : 'FAIL', n, x);
  },
  sleep = ms => new Promise(r => setTimeout(r, ms));
const st = async () => {
  try {
    return await (await fetch(`${W}/api/state`)).json();
  } catch {
    return { waiting: [], idle: [], active: [] };
  }
};
const post = (p, b) => fetch(`${W}/api/${p}`, { method: 'POST', headers: { 'x-wall': '1' }, body: b && JSON.stringify(b) });
const nu = async u => (await fetch(`${B}/json/new?${encodeURIComponent(u)}`, { method: 'PUT' })).json();
const kill = (sig, ...pattern) => {
  try {
    execFileSync('/usr/bin/pkill', [sig, '-f', ...pattern]);
  } catch {}
};
const service = {
  stop: () => kill('-TERM', 'agentscreen.mjs --canary'),
  start: () =>
    spawn(process.execPath, [path.join(HERE, '../../agentscreen.mjs'), '--canary'], {
      env: { ...process.env, AGENTSCREEN_CONFIG: path.join(HERE, 'config.json') },
      detached: true,
      stdio: 'ignore',
    }).unref(),
};
const crash = () => {
  const pid = execFileSync('/usr/sbin/lsof', ['-nP', '-iTCP:28999', '-sTCP:LISTEN', '-t']).toString().trim();
  process.kill(+pid, 'SIGKILL');
};
const here = async () => {
  const s = await st(),
    w = s.waiting.find(t => t.url.endsWith('/wait')),
    p = [...s.idle, ...s.active].find(t => t.url.endsWith('/pin'));
  return w?.who === 'mail-bot' && w.what === 'Needs a sign-in' && !!p?.pinned;
};
const back = async ms => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await here()) return Date.now() - t;
    await sleep(300);
  }
  return 0;
};

const a = await nu('https://example.com/wait'),
  b = await nu('https://example.org/pin');
await post('say', { port: 18999, targetId: a.id, who: 'mail-bot', what: 'Needs a sign-in', wait: true });
await post(`tab/${b.id}/pin`);
await sleep(4000);
ok('one waits, one is pinned', await here());
ok('the memory file is private', (fs.statSync(path.join(HERE, 'memory.json')).mode & 0o777) === 0o600);
service.stop();
await sleep(800);
service.start();
await sleep(800);
let t = await back(8000);
ok('after a restart of the service', t, `${t} ms`);
crash();
await sleep(1500);
t = await back(20000);
ok('after a crash of Chrome', t, `${t} ms`);
service.stop();
await sleep(400);
crash();
await sleep(800);
service.start();
await sleep(800);
t = await back(20000);
ok('after both at once', t, `${t} ms`);
const s = await st();
for (const x of [...s.waiting, ...s.idle, ...s.active]) await post(`tab/${x.id}/close`);
await sleep(4000);
try {
  crash();
} catch {}
await sleep(7000);
const e = await st();
ok('closed tabs do not come back', ![...e.waiting, ...e.idle, ...e.active].length);
console.log(bad ? `${bad} FAILED` : 'ALL OK');
process.exit(bad ? 1 : 0);
