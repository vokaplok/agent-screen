// Moves a Chrome that already runs as your own LaunchAgent behind agent-screen.   node switch.mjs <name> [--force]
//   --back   the way back, with agent-screen stopped. uninstall.sh does it for every such profile.
// The profile in config.json names that job: "label": "com.example.my-chrome". The original job file is kept in ~/agent-screen-backup.
// Session cookies are carried over in memory only. Prints counts and hosts, never names or values.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
const HOME = os.homedir(),
  DIR = path.dirname(new URL(import.meta.url).pathname);
const name = process.argv[2],
  back = process.argv.includes('--back');
const conf = JSON.parse(fs.readFileSync(path.join(decodeURIComponent(DIR), 'config.json')));
const p = conf.profiles.find(x => x.name === name);
if (!p?.label) {
  console.log('no profile with this name and a "label" in config.json');
  process.exit(2);
}
const inner = p.port + 10000,
  plist = `${HOME}/Library/LaunchAgents/${p.label}.plist`,
  bak = `${HOME}/agent-screen-backup/${p.label}.plist`;
const dom = `gui/${process.getuid()}`,
  sleep = ms => new Promise(r => setTimeout(r, ms));
const sh = (c, ...a) => {
  try {
    return execFileSync(c, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (e) {
    return (e.stdout || '').toString().trim();
  }
};
const pidOn = port => Number(sh('/usr/sbin/lsof', '-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t').split('\n')[0]) || 0;
const cmdOf = pid => sh('/bin/ps', '-ww', '-o', 'command=', '-p', String(pid));
const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function cdp(port) {
  const v = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(50000) })).json();
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = () => j(new Error('ws'));
  });
  let id = 0;
  const w = new Map();
  ws.onmessage = e => {
    const d = JSON.parse(e.data);
    w.get(d.id)?.(d);
  };
  return {
    ws,
    s: (method, params = {}) =>
      new Promise(r => {
        const i = ++id;
        w.set(i, r);
        ws.send(JSON.stringify({ id: i, method, params }));
        setTimeout(() => r({ error: { message: 'timeout' } }), 15000);
      }),
  };
}
const key = c => [c.name, c.domain, c.path, JSON.stringify(c.partitionKey || '')].join('\u0001');
const count = cs => `${cs.length} cookies, ${cs.filter(c => c.session).length} session-only`;

if (
  back &&
  sh('/usr/sbin/lsof', '-nP', `-iTCP:${p.port}`, '-sTCP:LISTEN', '-t')
    .split('\n')
    .some(x => x && /agentscreen\.mjs/.test(cmdOf(x)))
) {
  console.log(`agent-screen still listens on ${p.port}. Stop it first (uninstall.sh does both).`);
  process.exit(3);
}
const from = back ? inner : p.port;
let pid = pidOn(from),
  cookies = [];
if (back && !pid) {
  // asleep: wake it, or the old flags would drop its session cookies
  sh('/bin/launchctl', 'kickstart', `${dom}/${p.label}`);
  for (let i = 0; i < 100 && !(pid = pidOn(from)); i++) await sleep(100);
  await sleep(800);
}
if (pid && !/Google Chrome/.test(cmdOf(pid))) pid = 0; // already moved: the relay listens here
if (pid) {
  const busy = sh('/usr/sbin/lsof', '-nP', `-iTCP:${from}`, '-sTCP:ESTABLISHED', '-t');
  if (busy && !back && !process.argv.includes('--force')) {
    // --force: some tools keep a connection open for good
    console.log('somebody is connected, not touching it');
    process.exit(3);
  }
  const c = await cdp(from);
  cookies = (await c.s('Storage.getCookies')).result.cookies;
  const pages = (await c.s('Target.getTargets')).result.targetInfos
    .filter(t => t.type === 'page')
    .map(t => {
      try {
        return new URL(t.url).host || t.url.slice(0, 40);
      } catch {
        return '?';
      }
    });
  console.log(name, 'before:', count(cookies), '| pages:', pages.join(', '));
}
// new job file
fs.mkdirSync(path.dirname(bak), { recursive: true });
if (!back) {
  const cur = JSON.parse(sh('/usr/bin/plutil', '-convert', 'json', '-o', '-', plist));
  if (cur.ProgramArguments.includes(`--remote-debugging-port=${p.port}`)) fs.copyFileSync(plist, bak); // only ever keep the original
  const src = JSON.parse(sh('/usr/bin/plutil', '-convert', 'json', '-o', '-', bak));
  const a = src.ProgramArguments;
  const keep = a
    .slice(1)
    .filter(x => x.startsWith('--') && !/^--remote-debugging-port=|^--disable-features=|^--restore-last-session/.test(x));
  const feat = [...new Set([...a.filter(x => x.startsWith('--disable-features=')).flatMap(x => x.split('=')[1].split(','))])];
  const add = [
    '--no-startup-window',
    '--restore-last-session',
    '--hide-crash-restore-bubble',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
  ];
  src.ProgramArguments = [
    a[0],
    ...keep,
    ...add.filter(x => !keep.includes(x)),
    `--remote-debugging-port=${inner}`,
    ...(feat.length ? [`--disable-features=${feat.join(',')}`] : []),
  ]; // no start page: agent-screen opens one in the background
  src.RunAtLoad = false;
  delete src.KeepAlive;
  delete src.ThrottleInterval;
  fs.writeFileSync('/tmp/agent-screen-job.json', JSON.stringify(src));
  sh('/usr/bin/plutil', '-convert', 'xml1', '-o', plist, '/tmp/agent-screen-job.json');
  fs.unlinkSync('/tmp/agent-screen-job.json');
} else fs.copyFileSync(bak, plist);
// stop the old one, politely
if (pid) {
  const c = await cdp(from).catch(() => null);
  if (c) await Promise.race([c.s('Browser.close'), sleep(3000)]);
  for (let i = 0; i < 100 && alive(pid); i++) await sleep(100);
}
sh('/bin/launchctl', 'bootout', `${dom}/${p.label}`);
for (let i = 0; i < 50 && sh('/bin/launchctl', 'print', `${dom}/${p.label}`); i++) await sleep(100);
if (pid && alive(pid)) {
  console.log('old Chrome did not quit');
  process.exit(4);
}
sh('/bin/launchctl', 'bootstrap', dom, plist);
if (!sh('/bin/launchctl', 'print', `${dom}/${p.label}`)) {
  await sleep(1000);
  sh('/bin/launchctl', 'bootstrap', dom, plist);
}
if (back) sh('/bin/launchctl', 'kickstart', `${dom}/${p.label}`);
// wake it through the public port, as any script would
let up = null;
const t0 = Date.now();
while (!up && Date.now() - t0 < 40000) {
  const l = pidOn(p.port);
  if (l && back === /Google Chrome/.test(cmdOf(l))) up = await cdp(p.port).catch(() => null);
  if (!up) await sleep(500);
}
if (!up) {
  console.log(name, 'FAILED to come up on', p.port);
  process.exit(5);
}
const got = (await up.s('Storage.getCookies')).result.cookies,
  have = new Set(got.map(key));
const lost = cookies.filter(c => !have.has(key(c)) && (c.session || c.expires > Date.now() / 1000));
console.log(
  name,
  'after: ',
  count(got),
  '| missing',
  lost.length,
  `(${lost.filter(c => c.session).length} session-only)`,
  `| ${Date.now() - t0} ms`,
);
if (lost.length) {
  const put = lost.map(c => ({
    name: c.name,
    value: c.value,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    ...(c.sameSite ? { sameSite: c.sameSite } : {}),
    priority: c.priority,
    sourceScheme: c.sourceScheme,
    sourcePort: c.sourcePort,
    ...(c.partitionKey ? { partitionKey: c.partitionKey } : {}),
    ...(c.domain.startsWith('.') ? { domain: c.domain } : {}),
    url: `${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}${c.path}`,
    ...(c.session ? {} : { expires: c.expires }),
  }));
  let okN = 0;
  for (const c of put) {
    const r = await up.s('Storage.setCookies', { cookies: [c] });
    if (!r.error) okN++;
  }
  const g2 = new Set((await up.s('Storage.getCookies')).result.cookies.map(key));
  const still = lost.filter(c => !g2.has(key(c)));
  console.log(
    name,
    'put back',
    okN,
    '| still missing',
    still.length,
    still.length ? 'on ' + [...new Set(still.map(c => c.domain.replace(/^\./, '')))].slice(0, 8).join(', ') : '',
  );
}
process.exit(0);
