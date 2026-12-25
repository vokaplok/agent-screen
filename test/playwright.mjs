// A Playwright script against the test profile: connect, type, drag, popups, 3 MB messages, labels, clean-up.
// On the Mac, or from another machine:  ssh -L 18999:127.0.0.1:18999 -L 18791:127.0.0.1:18791 <mac>
import assert from 'node:assert';
import { chromium } from 'playwright';
const P = process.env.PORT || 18999,
  U = process.env.UI || 18791,
  B = `http://127.0.0.1:${P}`,
  W = `http://127.0.0.1:${U}`;
const wall = async () => (await fetch(`${W}/api/state`)).json();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(((Date.now() - T) / 1000).toFixed(1) + 's', ...a);
const T = Date.now();
const profile = s => s.profiles[0];
const viewers = await fetch(`${W}/api/stream`).catch(e => log('stream', e.message));
log('at start', profile(await wall()).state);
const b = await chromium.connectOverCDP(B);
log('connected, contexts', b.contexts().length, 'pages', b.contexts()[0].pages().length);
let s = await wall();
assert.equal(s.active.length, 0, 'connect alone must not look like work');
log('connect alone: active', s.active.length);
const pg = await b.contexts()[0].newPage();
await pg.goto('https://example.com/');
await pg.setContent(
  '<title>Drag</title><div id=a style="position:absolute;left:50px;top:50px;width:100px;height:100px;background:tomato"></div><input id=i style="position:absolute;top:200px"><a target=_blank href="https://example.com/?popup">pop</a>',
);
await pg.evaluate(() => {
  let d = 0;
  const a = document.getElementById('a');
  a.onmousedown = () => (d = 1);
  onmouseup = () => (d = 0);
  onmousemove = e => {
    if (d) a.style.left = e.x - 50 + 'px';
  };
});
let t0 = Date.now();
await pg.bringToFront();
await pg.mouse.move(100, 100);
await pg.mouse.down();
await pg.mouse.move(300, 100, { steps: 2 });
await pg.mouse.up();
log(
  'drag',
  await pg.evaluate(() => document.getElementById('a').style.left),
  Date.now() - t0,
  'ms, visibility',
  await pg.evaluate(() => document.visibilityState),
);
await pg.fill('#i', 'hello');
s = await wall();
log('active', s.active.map(t => [t.host, t.title, t.who, t.action, !!t.shot]).join(' | '));
assert.equal(s.active.length, 1);
const shot = await pg.screenshot();
assert(shot.length > 1000);
log('screenshot', shot.length);
const [pop] = await Promise.all([pg.context().waitForEvent('page'), pg.click('a')]);
await pop.waitForLoadState();
log('popup', pop.url());
await pop.close();
const big = 'x'.repeat(3e6);
assert.equal(await pg.evaluate(s => s.length, big), 3e6);
assert.equal((await pg.evaluate(() => 'y'.repeat(3e6))).length, 3e6);
log('3 MB both ways ok');
const two = await b.contexts()[0].newPage();
await two.goto('https://example.org/');
await Promise.all([1, 2, 3, 4].map(() => two.evaluate(() => new Promise(r => requestAnimationFrame(() => r(1))))));
log('second tab renders in the background');
await b.close();
log('client gone');
// raw HTTP endpoints
const r = await fetch(`${B}/json/new?https://example.com/raw`, {
  method: 'PUT',
  headers: { 'x-agent': encodeURIComponent('mail-bot | Looks at a page') },
});
const j = await r.json();
log('json/new', r.status, j.url, j.webSocketDebuggerUrl.replace(/page.*/, ''));
assert.equal((await fetch(`${B}/json/new?https://example.com/`)).status, 405);
assert.equal((await fetch(`${B}/json/activate/${j.id}`)).status, 200);
assert.equal((await fetch(`${B}/json/activate/nope`)).status, 404);
s = await wall();
log('label', s.active.map(t => t.who + ' / ' + t.what).join(' | '));
// security
assert.equal((await fetch(`${W}/api/tab/${j.id}/close`, { method: 'POST' })).status, 403);
log('POST without x-wall refused');
// reaper: unsaved text keeps a tab, the rest goes, then Chrome sleeps
let last = '';
for (let i = 0; i < 28; i++) {
  await sleep(1000);
  s = await wall();
  const l = `${profile(s).state} tabs=${profile(s).tabs} idle=${s.idle.map(t => t.host).join()} recent=${s.recent.map(x => x.host + ':' + x.reason).join()}`;
  if (l !== last) log((last = l));
  if (profile(s).state === 'asleep') break;
}
const c2 = await chromium.connectOverCDP(B);
log('woken again, pages', c2.contexts()[0].pages().length);
await c2.close();
process.exit(0);
