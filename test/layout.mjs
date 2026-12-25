// Layout checks of the wall in both languages, seven states, light and dark, phone to 4K: nothing clipped, overlapped or scrolled.
//   npm install && node test/layout.mjs
import { chromium } from 'playwright';
const FILE = new URL('../wall.html', import.meta.url).href;
const jobs = [];
for (const m of ['busy', 'one', 'waiting', 'quiet', 'many', 'offline', 'empty'])
  for (const sch of ['dark', 'light']) jobs.push([m, 3840, 2160, sch]);
for (const m of ['busy', 'waiting', 'quiet', 'many', 'one', 'empty'])
  for (const [w, h] of [
    [1920, 1080],
    [1280, 800],
    [1000, 700],
    [390, 844],
  ])
    jobs.push([m, w, h, 'dark']);
const b = await chromium.launch();
let fails = 0;
async function check(lang, [m, w, h, sch]) {
  const p = await b.newPage({ viewport: { width: w, height: h }, colorScheme: sch });
  await p.goto(FILE + '?mock=' + m + '&lang=' + lang);
  await p.waitForTimeout(1200);
  const r = await p.evaluate(() => {
    const out = { problems: [] };
    const de = document.documentElement,
      flow = de.classList.contains('flow');
    out.flow = flow;
    if (de.scrollWidth > innerWidth) out.problems.push('horizontal scroll ' + de.scrollWidth);
    if (!flow && de.scrollHeight > innerHeight + 1) out.problems.push('vertical scroll in fit mode ' + de.scrollHeight);
    const vis = e => {
      const s = getComputedStyle(e);
      if (s.visibility === 'hidden' || s.display === 'none') return false;
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !e.closest('[hidden],.ghost');
    };
    // text leaves
    const texts = [];
    for (const e of document.body.querySelectorAll('*')) {
      if (!vis(e) || e.tagName === 'SCRIPT' || e.tagName === 'STYLE') continue;
      const own = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
      if (!own) continue;
      // effective visibility: ancestors visibility hidden
      texts.push(e);
    }
    let minFont = 999,
      minEl = '';
    for (const e of texts) {
      const s = getComputedStyle(e),
        fs = parseFloat(s.fontSize);
      if (fs < minFont) {
        minFont = fs;
        minEl = e.className + ':' + e.textContent.slice(0, 20);
      }
      const r = e.getBoundingClientRect();
      if (r.right > innerWidth + 0.5 || r.left < -0.5) out.problems.push('text outside viewport: ' + e.textContent.slice(0, 30));
      if (!flow && r.bottom > innerHeight + 0.5) out.problems.push('text below viewport: ' + e.textContent.slice(0, 30));
      // clipped by an overflow ancestor (not ellipsis)
      const ell = s.textOverflow === 'ellipsis';
      if (!ell && e.scrollWidth > e.clientWidth + 1 && s.overflow !== 'visible')
        out.problems.push('clipped x: ' + e.textContent.slice(0, 30));
      for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) {
        const as = getComputedStyle(a);
        if (as.overflow === 'visible' && as.overflowX === 'visible' && as.overflowY === 'visible') continue;
        const ar = a.getBoundingClientRect();
        if (r.bottom > ar.bottom + 1 || r.top < ar.top - 1 || (!ell && (r.right > ar.right + 1 || r.left < ar.left - 1))) {
          out.problems.push('clipped by ' + a.className + ': ' + e.textContent.slice(0, 30));
          break;
        }
      }
    }
    out.minFont = minFont;
    out.minEl = minEl;
    // overlaps between text leaves
    const rects = texts.map(e => [e, e.getBoundingClientRect()]);
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        const [a, ra] = rects[i],
          [c, rc] = rects[j];
        if (a.contains(c) || c.contains(a)) continue;
        const ox = Math.min(ra.right, rc.right) - Math.max(ra.left, rc.left),
          oy = Math.min(ra.bottom, rc.bottom) - Math.max(ra.top, rc.top);
        if (ox > 2 && oy > 2) out.problems.push('overlap: "' + a.textContent.slice(0, 20) + '" / "' + c.textContent.slice(0, 20) + '"');
      }
    if (/[\u2014\u2013]/.test(document.body.innerText)) out.problems.push('dash in visible text');
    const tiles = [...document.querySelectorAll('#grid .tile:not(.ghost)')];
    out.tiles = tiles.length;
    out.tilesOut = tiles.filter(t => {
      const r = t.getBoundingClientRect();
      return r.bottom > innerHeight || r.right > innerWidth || r.left < 0 || r.top < 0;
    }).length;
    return out;
  });
  const name = `${lang} ${m}-${w}x${h}-${sch}`;
  if (['busy', 'many', 'one', 'waiting'].includes(m) && !r.flow && r.tilesOut) r.problems.push(r.tilesOut + ' tiles outside viewport');
  if (w === 3840 && r.minFont < 26) r.problems.push('min font ' + r.minFont + ' ' + r.minEl);
  const uniq = [...new Set(r.problems)];
  if (uniq.length) fails++;
  console.log(
    (uniq.length ? 'FAIL ' : 'ok   ') +
      name.padEnd(28) +
      ' flow=' +
      r.flow +
      ' tiles=' +
      r.tiles +
      ' minFont=' +
      r.minFont +
      (uniq.length ? '\n   ' + uniq.slice(0, 8).join('\n   ') : ''),
  );
  await p.close();
}
const queue = ['en', 'uk'].flatMap(l => jobs.map(j => [l, j]));
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let x; (x = queue.shift());) await check(...x);
  }),
);
await b.close();
console.log(fails ? fails + ' failing' : 'all ok');
process.exit(fails ? 1 : 0);
