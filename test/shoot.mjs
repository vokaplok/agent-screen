// Pictures of the wall with demo data.   node test/shoot.mjs [state] [lang] [width] [height] [scale] [out.png] [dark|light]
import { chromium } from 'playwright';
const [state = 'busy', lang = 'en', w = 1920, h = 1080, scale = 2, out = `${state}-${lang}.png`, colorScheme = 'dark'] =
  process.argv.slice(2);
const b = await chromium.launch(),
  p = await b.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: +scale, colorScheme });
p.on('pageerror', e => console.log('page error:', e.message));
await p.goto(new URL(`../wall.html?mock=${state}&lang=${lang}`, import.meta.url).href);
await p.waitForTimeout(1500);
await p.screenshot({ path: out, fullPage: +w < 700 });
await b.close();
console.log(out);
