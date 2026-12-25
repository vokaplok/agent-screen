// Popup, bringToFront, activateTarget, createTarget: does Chrome take the front from the person? Samples the front app for 2.5 s.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
let bad = 0;
const B = 'http://127.0.0.1:18999';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const j = await (await fetch(`${B}/json/new?${encodeURIComponent('https://example.com/')}`, { method: 'PUT' })).json();
await sleep(800);
const cp = Number(execFileSync('/usr/sbin/lsof', ['-nP', '-iTCP:28999', '-sTCP:LISTEN', '-t']).toString().trim());
const w = new WebSocket(j.webSocketDebuggerUrl);
await new Promise(r => (w.onopen = r));
let i = 0;
const m = new Map();
w.onmessage = e => {
  const d = JSON.parse(e.data);
  m.get(d.id)?.(d);
};
const s = (method, params = {}) =>
  new Promise(r => {
    const id = ++i;
    m.set(id, r);
    w.send(JSON.stringify({ id, method, params }));
    setTimeout(() => r({ error: 'timeout' }), 5000);
  });
const watch = async (n, f, max = 0) => {
  let act = 0,
    vis = 0,
    k = 0;
  const t = Date.now();
  const r = f();
  while (Date.now() - t < 2500) {
    const c = JSON.parse(execFileSync(path.join(import.meta.dirname, '.canary/helper'), ['state'])).chromes.find(x => x.pid === cp);
    k++;
    if (c?.active) act++;
    if (c && !c.hidden) vis++;
    await sleep(60);
  }
  const err = (await r).error,
    good = !err && act <= max;
  if (!good) bad++;
  console.log(
    good ? 'ok  ' : 'FAIL',
    n.padEnd(16),
    err ? JSON.stringify(err) : '',
    `in front in ${act} of ${k} samples, visible in ${vis}`,
  );
};
await watch('bringToFront', () => s('Page.bringToFront'));
await watch('activateTarget', () => s('Target.activateTarget', { targetId: j.id }));
await watch('createTarget', () => s('Target.createTarget', { url: 'https://example.org/' }));
await s('Runtime.evaluate', {
  expression: `document.body.innerHTML='<a id=p style="position:fixed;inset:0;display:block" target=_blank href="https://example.com/?p">x</a>'`,
});
await watch(
  'popup by click',
  async () => {
    await s('Input.dispatchMouseEvent', { type: 'mousePressed', x: 200, y: 200, button: 'left', clickCount: 1 });
    return s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 200, y: 200, button: 'left', clickCount: 1 });
  },
  8,
); // Chrome raises itself for a popup, we put it back within half a second
process.exit(bad ? 1 : 0);
