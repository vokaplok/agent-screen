// Demo data for the layout tests and the pictures in the README. All names are invented.
// wall.html loads it when opened from disk with ?mock=busy|one|waiting|many|quiet|empty|offline
var mockTimer = 0,
  mockState = null,
  mockFrame = 0;
var MK = {
  hosts: [
    ['postly.app', 'Postly', 'social', 210],
    ['mail.kvitka.net', 'Kvitka Mail', 'mail', 200],
    ['tablo.dev', 'Tablo', 'sheet', 140],
    ['rejs.travel', 'Rejs', 'shop', 25],
    ['docs.rivermark.io', 'Rivermark Docs', 'docs', 260],
    ['mapa.lumo.city', 'Lumo Maps', 'map', 120],
    ['id.northbank.io', 'Northbank', 'login', 230],
    ['forum.hvylya.org', 'Hvylya', 'docs', 340],
    ['crm.ortus.app', 'Ortus', 'sheet', 290],
    ['shop.medoks.eu', 'Medoks', 'shop', 40],
    ['news.pulsar.media', 'Pulsar', 'docs', 0],
    ['cal.orbita.app', 'Orbita', 'sheet', 180],
    ['jobs.terra.work', 'Terra Work', 'mail', 160],
    ['check.safegate.net', 'SafeGate', 'captcha', 200],
    ['blog.kvas.studio', 'Kvas Studio', 'social', 15],
  ],
  whats: [
    'Schedules a post for Thursday',
    'Sorts the inbox',
    'Fills in the December expenses',
    'Looks for tickets Lviv to Krakow, 9 January',
    'Takes notes from the docs',
    'Looks for coffee near the office',
    'Needs the sign-in code from your phone',
    'Reads the release thread',
    'Updates customer records',
    'Compares headphone prices',
    'Sums up the morning news',
    'Moves meetings to next week',
    'Shortlists designer jobs',
    'The page wants proof that you are human',
    'Drafts an article',
  ],
  titles: [
    'New post',
    'Inbox (24)',
    'Expenses 2026',
    'Ticket search',
    'Getting started',
    'Coffee nearby',
    'Sign in',
    'Release 4.2: discussion',
    'Customers',
    'Headphones compared',
    'This morning',
    'Calendar',
    'Jobs',
    'One more check',
    'Drafts',
  ],
  who: [
    'post-scheduler.mjs',
    'inbox-triage.mjs',
    'Claude: expenses',
    'trip-planner',
    'docs-reader.mjs',
    'Claude: coffee',
    'login-helper',
    'Claude: releases',
    'crm-sync.mjs',
    'price-watch.mjs',
    'morning-digest',
    'calendar-bot',
    'job-scout',
    'Claude: human check',
    'blog-drafts.mjs',
  ],
  acts: ['Clicking', 'Typing', 'Reading the page', 'Scrolling', 'Opening a page', 'Taking a screenshot'],
  profiles: [
    ['work', 'Work', 'mail and spreadsheets'],
    ['social', 'Social', 'accounts for posting'],
    ['personal', 'Personal', 'tickets and shopping'],
    ['test', 'Tests', 'clean sessions'],
    ['research', 'Research', 'reads, changes nothing'],
  ],
};
function mkTab(i, prof, extra) {
  const h = MK.hosts[i % MK.hosts.length],
    n = Date.now();
  return Object.assign(
    {
      id: 't' + i,
      profile: prof,
      title: MK.titles[i % 15],
      url: 'https://' + h[0] + '/',
      host: h[0],
      who: MK.who[i % 15],
      what: MK.whats[i % 15],
      action: MK.acts[i % MK.acts.length],
      since: n - (3 + i * 7) * 60000,
      lastAt: n - 2000,
      shot: 'mock:' + i + ':0',
      icon: 'mock:icon:' + i,
      closesAt: null,
      pinned: false,
    },
    extra || {},
  );
}
function mkRecent(i, minsAgo, len, reason) {
  const t = mkTab(i, MK.profiles[i % 5][0]),
    n = Date.now();
  return {
    id: 'r' + i + '_' + minsAgo,
    profile: t.profile,
    title: t.title,
    url: t.url,
    host: t.host,
    who: t.who,
    what: t.what,
    startedAt: n - (minsAgo + len) * 60000,
    endedAt: n - minsAgo * 60000,
    reason,
    shot: 'mock:' + i + ':5',
    icon: t.icon,
  };
}
function mkState(kind) {
  const n = Date.now();
  const prof = states =>
    MK.profiles.map((p, i) => ({
      name: p[0],
      title: p[1],
      note: p[2],
      port: 9300 + i,
      state: states[i] || 'asleep',
      tabs: 0,
      sleepsAt: null,
      managed: i !== 4,
    }));
  const idle = ids =>
    ids.map((i, k) => mkTab(i, MK.profiles[k % 3][0], { closesAt: n + (12 + k * 17) * 60000, pinned: k === 2, what: '', action: '' }));
  const recent = count =>
    Array.from({ length: count }, (_, k) =>
      mkRecent((k * 4 + 3) % 15, 6 + k * 23, 4 + ((k * 7) % 40), ['done', 'done', 'idle', 'person', 'done', 'blank'][k % 6]),
    );
  const s = {
    now: n,
    active: [],
    waiting: [],
    idle: [],
    profiles: prof(['awake', 'awake', 'awake', 'asleep', 'awake']),
    recent: recent(6),
  };
  if (kind === 'busy' || kind === 'offline') {
    s.waiting = [mkTab(6, 'work', { action: '', lastAt: n - 4 * 60000 })];
    s.active = [mkTab(0, 'social'), mkTab(1, 'work'), mkTab(3, 'personal')];
    s.idle = idle([4, 8, 10, 11, 12]);
  }
  if (kind === 'one') {
    s.active = [mkTab(2, 'work')];
    s.idle = idle([9, 5]);
    s.profiles = prof(['awake', 'asleep', 'awake', 'asleep', 'asleep']);
  }
  if (kind === 'waiting') {
    s.waiting = [mkTab(6, 'work', { action: '', lastAt: n - 3 * 60000 }), mkTab(13, 'personal', { action: '', lastAt: n - 60000 })];
    s.active = [mkTab(5, 'personal')];
    s.idle = idle([1, 9]);
  }
  if (kind === 'many') {
    s.waiting = [mkTab(6, 'work', { action: '', lastAt: n - 5 * 60000 }), mkTab(13, 'personal', { action: '', lastAt: n - 2 * 60000 })];
    s.active = [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12].map((i, k) => mkTab(i, MK.profiles[k % 5][0]));
    s.idle = idle([14, 4]);
  }
  if (kind === 'quiet') {
    s.recent = recent(10);
    s.idle = idle([4, 8, 11]);
    s.profiles = prof(['awake', 'asleep', 'awake', 'asleep', 'asleep']);
  }
  if (kind === 'empty') {
    s.recent = [];
    s.profiles = prof([]);
  }
  return s;
}
function mockStart() {
  if (!mockState) mockState = mkState(MOCK);
  apply(Object.assign({}, mockState, { now: Date.now() }));
  if (MOCK === 'offline') {
    setTimeout(() => setOnline(false), 600);
    return;
  }
  if (!['busy', 'many', 'one', 'waiting'].includes(MOCK) || mockTimer) return;
  mockTimer = setInterval(() => {
    const s = mockState,
      n = Date.now();
    mockFrame++;
    s.now = n;
    s.active = s.active.map((t, k) => {
      const v = +t.shot.split(':')[2] + 1;
      const c = Object.assign({}, t, { shot: 'mock:' + t.id.slice(1) + ':' + v, lastAt: n });
      if ((mockFrame + k * 5) % 14 === 0) c.action = MK.acts[(mockFrame + k) % MK.acts.length];
      return c;
    });
    if (MOCK === 'busy' && mockFrame % 100 === 60) {
      // one task finishes, then a new one starts
      const done = s.active.pop();
      if (done)
        s.recent = [
          {
            id: 'r' + done.id + mockFrame,
            profile: done.profile,
            title: done.title,
            url: done.url,
            host: done.host,
            who: done.who,
            what: done.what,
            startedAt: done.since,
            endedAt: n,
            reason: 'done',
            shot: done.shot,
            icon: done.icon,
          },
          ...s.recent,
        ].slice(0, 24);
    }
    if (MOCK === 'busy' && mockFrame % 100 === 80)
      s.active = [
        mkTab(7 + (mockFrame % 3), 'research', { since: n, id: 'n' + mockFrame, shot: 'mock:' + (7 + (mockFrame % 3)) + ':0' }),
        ...s.active,
      ];
    apply(Object.assign({}, s));
  }, 250);
}
function mockStop() {
  clearInterval(mockTimer);
  mockTimer = 0;
}
async function mockApi(path) {
  await new Promise(r => setTimeout(r, 250));
  const m = path.match(/^\/api\/profile\/([^/]+)\/sleep$/);
  const busy = m && [...mockState.active, ...mockState.waiting].some(t => t.profile === decodeURIComponent(m[1]));
  return busy ? { ok: false, json: async () => ({ error: 'an agent is working here' }) } : { ok: true, json: async () => ({ ok: true }) };
}
const mockCache = new Map();
function mockSrc(url) {
  if (mockCache.has(url)) return mockCache.get(url);
  const p = url.split(':'),
    svg = p[1] === 'icon' ? mockIcon(+p[2]) : mockPage(+p[1], +p[2]);
  const s = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  if (mockCache.size > 300) mockCache.clear();
  mockCache.set(url, s);
  return s;
}
function mockIcon(i) {
  const h = MK.hosts[i % 15];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="hsl(${h[3]} 60% 45%)"/><text x="16" y="22" font-size="17" text-anchor="middle" fill="#fff" font-family="Helvetica,Arial" font-weight="700">${h[1][0]}</text></svg>`;
}
function mockPage(i, f) {
  const [host, brand, kind, hue] = MK.hosts[i % 15],
    c = `hsl(${hue} 55% 42%)`,
    cl = `hsl(${hue} 60% 95%)`,
    g = '#e4e4e7',
    g2 = '#f1f1f3';
  const R = (x, y, w, h, fill, r = 6) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`;
  const T = (x, y, s, size = 22, fill = '#222', w = 600) =>
    `<text x="${x}" y="${y}" font-size="${size}" font-weight="${w}" fill="${fill}" font-family="Helvetica,Arial,sans-serif">${s}</text>`;
  const lines = (x, y, n, w, gap = 30) =>
    Array.from({ length: n }, (_, k) => R(x, y + k * gap, w * (0.55 + ((k * 37 + i * 11) % 45) / 100), 12, g, 6)).join('');
  let b =
    R(0, 0, 1280, 880, '#fff', 0) +
    R(0, 0, 1280, 68, '#fbfbfc', 0) +
    R(0, 68, 1280, 1, g, 0) +
    `<circle cx="44" cy="34" r="15" fill="${c}"/>` +
    T(70, 42, brand, 22) +
    R(980, 18, 180, 32, g2, 16) +
    `<circle cx="1220" cy="34" r="16" fill="${g}"/>`;
  const cur = (x, y) => `<path d="M${x} ${y} l0 26 l7 -6 l5 11 l5 -2 l-5 -11 l9 0 z" fill="#111" stroke="#fff" stroke-width="2"/>`;
  const k = f % 40;
  if (kind === 'social') {
    b +=
      R(0, 69, 240, 811, '#fafafa', 0) +
      lines(32, 110, 8, 160, 44) +
      R(300, 100, 640, 520, '#fff', 14) +
      `<rect x="300" y="100" width="640" height="520" rx="14" fill="none" stroke="${g}"/>` +
      `<circle cx="345" cy="148" r="22" fill="${cl}"/>` +
      T(380, 156, 'New post', 20) +
      R(330, 200, 560 * Math.min(1, 0.25 + k / 40), 14, '#bbb') +
      lines(330, 236, 3, 520) +
      R(330, 340, 580, 210, cl, 10) +
      R(780, 570, 130, 36, c, 18) +
      T(803, 594, 'Publish', 15, '#fff') +
      lines(980, 110, 10, 260, 40);
    b += cur(400 + k * 9, 230 + (k % 10) * 30);
  } else if (kind === 'mail') {
    b += R(0, 69, 220, 811, '#fafafa', 0) + R(24, 96, 150, 40, c, 20) + T(46, 122, 'Compose', 16, '#fff') + lines(32, 170, 7, 150, 40);
    for (let r = 0; r < 14; r++) {
      const y = 90 + r * 56,
        sel = r === (f >> 3) % 14;
      b +=
        R(240, y, 1020, 52, sel ? cl : '#fff', 4) +
        R(260, y + 18, 140, 14, sel ? c : '#c8c8cc') +
        R(430, y + 18, 380 + ((r * 53) % 300), 14, g) +
        R(1180, y + 18, 50, 14, g2);
    }
    b += cur(700, 120 + ((f >> 3) % 14) * 56);
  } else if (kind === 'sheet') {
    b += R(0, 69, 1280, 44, '#f7f7f8', 0);
    for (let r = 0; r < 22; r++)
      for (let q = 0; q < 9; q++) {
        const x = 60 + q * 135,
          y = 120 + r * 34;
        b += `<rect x="${x}" y="${y}" width="135" height="34" fill="${r === 0 ? cl : '#fff'}" stroke="${g}"/>`;
        if ((r * 7 + q * 3 + i) % 4) b += R(x + 10, y + 12, 40 + ((r * q * 13) % 70), 10, r === 0 ? c : '#cfcfd4', 4);
      }
    const sr = 1 + ((f >> 2) % 20),
      sq = 1 + ((f >> 4) % 7);
    b += `<rect x="${60 + sq * 135}" y="${120 + sr * 34}" width="135" height="34" fill="none" stroke="${c}" stroke-width="3"/>`;
  } else if (kind === 'shop') {
    b += R(200, 100, 880, 56, g2, 28) + R(230, 122, 300, 14, '#c8c8cc');
    for (let q = 0; q < 8; q++) {
      const x = 90 + (q % 4) * 280,
        y = 200 + Math.floor(q / 4) * 330;
      b +=
        R(x, y, 250, 300, '#fff', 12) +
        `<rect x="${x}" y="${y}" width="250" height="300" rx="12" fill="none" stroke="${g}"/>` +
        R(x + 14, y + 14, 222, 150, `hsl(${(hue + q * 30) % 360} 50% 88%)`, 8) +
        R(x + 14, y + 184, 180, 14, '#bbb') +
        R(x + 14, y + 210, 120, 12, g) +
        R(x + 14, y + 248, 90, 22, c, 6);
    }
    b += cur(220 + ((k * 23) % 900), 260 + (k % 2) * 320);
  } else if (kind === 'map') {
    b += R(0, 69, 1280, 811, '#eef1ea', 0) + R(0, 69, 380, 811, '#fff', 0) + lines(30, 110, 12, 300, 52);
    for (let q = 0; q < 9; q++) b += `<path d="M${380 + q * 110} 69 L${450 + q * 90} 880" stroke="#fff" stroke-width="${q % 3 ? 6 : 14}"/>`;
    for (let q = 0; q < 6; q++)
      b += `<circle cx="${520 + ((q * 137) % 680)}" cy="${200 + ((q * 211) % 560)}" r="${q === (f >> 3) % 6 ? 18 : 12}" fill="${c}" stroke="#fff" stroke-width="4"/>`;
  } else if (kind === 'login' || kind === 'captcha') {
    b +=
      R(0, 69, 1280, 811, '#f6f6f8', 0) +
      R(440, 150, 400, kind === 'login' ? 420 : 520, '#fff', 16) +
      `<circle cx="640" cy="215" r="26" fill="${c}"/>` +
      T(kind === 'login' ? 560 : 520, 285, kind === 'login' ? 'Sign in' : 'Confirm you are human', 22, '#222');
    if (kind === 'login')
      b +=
        T(500, 330, 'Code from the SMS to …42', 16, '#666', 400) +
        [0, 1, 2, 3, 4, 5].map(q => R(492 + q * 50, 360, 40, 54, g2, 8)).join('') +
        R(492, 450, 290, 46, c, 10) +
        T(592, 480, 'Continue', 17, '#fff');
    else
      b +=
        [...Array(9)]
          .map((_, q) => R(490 + (q % 3) * 102, 310 + Math.floor(q / 3) * 102, 94, 94, `hsl(${(hue + q * 40) % 360} 35% 80%)`, 4))
          .join('') + R(490, 620, 300, 40, c, 10);
  } else {
    const off = (f * 6) % 300;
    b +=
      R(160, 100 - off, 700, 30, '#333') +
      R(160, 145 - off, 420, 18, '#aaa') +
      R(160, 200 - off, 700, 300, cl, 10) +
      lines(160, 540 - off, 10, 700, 32) +
      lines(160, 880 - off, 8, 700, 32) +
      R(940, 100, 240, 400, g2, 10) +
      lines(960, 130, 9, 200, 40);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 880" width="1280" height="880">${b}</svg>`;
}
