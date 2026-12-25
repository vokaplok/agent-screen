// The wall under load for 40 s: four frames a second with slow pictures, lost connection, hidden page.
import { chromium } from 'playwright';
import './fake-daemon.mjs';
const P = 'http://127.0.0.1:18799';
const stats = async () => (await fetch(P + '/_stats')).json();
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: 'dark' });
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto(P + '/');
  await p.waitForTimeout(3000);
  const nodes = () => p.evaluate(() => document.getElementsByTagName('*').length);
  const n0 = await nodes();
  const s0 = await stats();
  const samples = [];
  for (let i = 0; i < 5; i++) {
    await p.waitForTimeout(8000);
    samples.push(await nodes());
  }
  const s1 = await stats();
  console.log('DOM nodes start', n0, 'every 8 s', samples.join(','));
  console.log(
    'shot requests in 40 s',
    s1.shots - s0.shots,
    'max in flight total',
    s1.maxInflight,
    'max per tab',
    s1.maxPerTab,
    'frames offered per tile ~160',
  );
  const shownV = await p.evaluate(() => [...document.querySelectorAll('#grid .tile img.front')].map(i => i.src.split('?v=')[1]));
  console.log('tiles showing fresh frames', shownV.join(','));
  // click waiting tile and a sleep button to check POST + error display
  await p.click('.tile.wait');
  await p.waitForTimeout(300);
  await p.hover('.prow');
  await p.click('.prow .sleep');
  await p.waitForTimeout(500);
  console.log(
    'error shown next to profile:',
    await p.evaluate(() => (document.querySelector('.prow .err').offsetParent ? document.querySelector('.prow .err').textContent : 'none')),
  );
  // drop stream
  await fetch(P + '/_drop');
  await p.waitForTimeout(1500);
  console.log(
    'after drop:',
    await p.evaluate(() => ({
      conn: !document.getElementById('conn').hidden,
      text: document.getElementById('conn').textContent,
      dimmed: document.body.classList.contains('offline'),
      tiles: document.querySelectorAll('#grid .tile').length,
    })),
  );
  await fetch(P + '/_resume');
  await p.waitForTimeout(5000);
  console.log(
    'after resume:',
    await p.evaluate(() => ({ conn: !document.getElementById('conn').hidden, dimmed: document.body.classList.contains('offline') })),
  );
  // hidden document closes stream
  await p.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await p.waitForTimeout(1000);
  console.log('streams open while hidden', (await stats()).streamsOpen);
  await p.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await p.waitForTimeout(1500);
  console.log('streams open when visible again', (await stats()).streamsOpen);
  console.log('page errors', errs);
  await b.close();
  process.exit(errs.length ? 1 : 0);
})();
