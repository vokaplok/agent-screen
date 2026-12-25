#!/usr/bin/env node
// agent-screen: one door to every Chrome your agents drive on a Mac, and one screen that shows what they do there.
// Runs as a launchd agent in the GUI session. Node 22, no dependencies.
//
//   relay    Listens on the ports your scripts already use (say 9222). The real Chrome sits on an inner port
//            (public + 10000). A request to a sleeping profile starts its Chrome (about 0.5 s), so scripts change nothing.
//   focus    Agents may not take the person's focus. New tabs open in the background; Page.bringToFront and
//            Target.activateTarget are answered without moving windows. Instead every tab an agent works in gets focus
//            emulation, so it renders and takes the mouse as if it were in front (measured: a mouse drag in a covered tab
//            took 10 s without it, 33 ms with it).
//   reaper   Blank, duplicate and abandoned tabs are closed. A Chrome with no work left quits. Session cookies survive that
//            because each profile starts with --restore-last-session.
//   wall     http://127.0.0.1:18790 shows tabs with live work, tabs that wait for the person, idle ones and recent ones.
//
// Never logged: page text, typed text, cookies. The log holds hosts, script names, reasons.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CONF = JSON.parse(fs.readFileSync(process.env.AGENTSCREEN_CONFIG || path.join(DIR, 'config.json'), 'utf8'));
const O = {
  lang: 'en',
  prefix: 'io.github.vokaplok',
  uiPort: 18790,
  helper: path.join(DIR, 'helper'),
  log: path.join(os.homedir(), 'Library/Logs/agent-screen.log'),
  activeSec: 180,
  tabIdleMin: 60,
  waitMaxHours: 72,
  blankMin: 2,
  duplicateMin: 10,
  silentClientHours: 3,
  quitIdleMin: 10,
  watchedIdleHours: 6,
  humanHours: 72,
  personMin: 10,
  startTimeoutSec: 45,
  reapEverySec: 20,
  windowsEverySec: 5,
  shotEverySec: 20,
  ...CONF,
};
const now = () => Date.now();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MIN = 60e3,
  HOUR = 3600e3;

// ---------- log ----------
function log(...a) {
  const line = `${new Date().toISOString()} ${a.join(' ')}\n`;
  try {
    if (fs.existsSync(O.log) && fs.statSync(O.log).size > 2e6) fs.renameSync(O.log, O.log + '.1');
    fs.appendFileSync(O.log, line);
  } catch {
    /* a full disk must not stop the relay */
  }
  if (process.env.AGENTSCREEN_VERBOSE) process.stdout.write(line);
}
const run = (cmd, args, timeout = 8000) =>
  new Promise(r =>
    execFile(cmd, args, { timeout, maxBuffer: 8e6 }, (e, out, err) =>
      r({ ok: !e, out: String(out || ''), err: String(err || e?.message || '') }),
    ),
  );
const helper = async (...args) => {
  const r = await run(O.helper, args.map(String), 5000);
  try {
    return JSON.parse(r.out.trim().split('\n').pop());
  } catch {
    return null;
  }
};

// ---------- page kinds ----------
const isBlank = u =>
  !u ||
  u === 'about:blank' ||
  /^(chrome|chrome-search):\/\/(newtab|new-tab-page|local-ntp|welcome)/.test(u) ||
  /^chrome-extension:\/\/[a-p]{32}\/options\.html/.test(u) ||
  u.startsWith('data:text/html'); // data: = a placeholder some watchdogs keep open
const hostOf = u => {
  try {
    const x = new URL(u);
    return x.protocol.startsWith('http') ? x.hostname.replace(/^www\./, '') : x.protocol.replace(':', '');
  } catch {
    return '';
  }
};

// Commands that mean "an agent does something in this tab". Everything else (enable, getTargetInfo, the 20 set-up commands
// Playwright sends to every open tab on connect) must not make a tab look busy.
const WORK = {
  'Page.navigate': 'open',
  'Page.reload': 'reload',
  'Page.navigateToHistoryEntry': 'back',
  'Page.captureScreenshot': 'shot',
  'Page.printToPDF': 'pdf',
  'Page.handleJavaScriptDialog': 'dialog',
  'Page.setDocumentContent': 'prepare',
  'Input.dispatchKeyEvent': 'type',
  'Input.insertText': 'type',
  'Input.imeSetComposition': 'type',
  'Input.dispatchTouchEvent': 'tap',
  'Input.synthesizeTapGesture': 'tap',
  'Input.synthesizeScrollGesture': 'scroll',
  'Input.dispatchDragEvent': 'drag',
  'DOM.setFileInputFiles': 'file',
  'Runtime.evaluate': 'read',
  'Runtime.callFunctionOn': 'read',
  'DOMSnapshot.captureSnapshot': 'read',
  'Accessibility.getFullAXTree': 'read',
  'DOM.getOuterHTML': 'read',
  'DOM.getDocument': 'read',
  'DOM.querySelector': 'read',
  'DOM.querySelectorAll': 'read',
  'Network.getResponseBody': 'read',
};
const WORDS = {
  en: {
    open: 'Opening a page',
    reload: 'Reloading',
    back: 'Going back',
    shot: 'Taking a screenshot',
    pdf: 'Saving a PDF',
    dialog: 'Answering a dialog',
    prepare: 'Preparing a page',
    type: 'Typing',
    tap: 'Tapping',
    scroll: 'Scrolling',
    drag: 'Dragging',
    file: 'Adding a file',
    read: 'Reading the page',
    click: 'Clicking',
    move: 'Moving the mouse',
    remote: 'Script over SSH',
    noStart: 'Chrome did not start',
    tabGone: 'this tab is already closed',
    recentGone: 'this tab is no longer in the list',
    watchOnly: 'this Chrome is only shown here',
    busy: 'an agent is working here',
  },
  uk: {
    open: 'Відкриває сторінку',
    reload: 'Оновлює сторінку',
    back: 'Повертається назад',
    shot: 'Робить знімок',
    pdf: 'Зберігає PDF',
    dialog: 'Відповідає на вікно',
    prepare: 'Готує сторінку',
    type: 'Друкує',
    tap: 'Натискає',
    scroll: 'Гортає',
    drag: 'Перетягує',
    file: 'Додає файл',
    read: 'Читає сторінку',
    click: 'Клікає',
    move: 'Веде мишею',
    remote: 'Скрипт із сервера',
    noStart: 'Chrome не стартував',
    tabGone: 'вкладку вже закрито',
    recentGone: 'цієї вкладки вже немає в списку',
    watchOnly: 'цей Chrome ми лише показуємо',
    busy: 'тут зараз працює агент',
  },
};
const W = { ...WORDS.en, ...WORDS[O.lang] };
function actionOf(m) {
  if (m.method === 'Input.dispatchMouseEvent') {
    const t = m.params?.type;
    return t === 'mouseWheel' ? W.scroll : t === 'mousePressed' || t === 'mouseReleased' ? W.click : W.move;
  }
  return W[WORK[m.method]] || null;
}

// ---------- CDP client used by the daemon itself ----------
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.wait = new Map();
    this.on = () => {};
    this.closed = false;
    ws.onmessage = e => {
      let d;
      try {
        d = JSON.parse(e.data);
      } catch {
        return;
      }
      if (d.id) {
        const w = this.wait.get(d.id);
        if (w) {
          this.wait.delete(d.id);
          clearTimeout(w.t);
          w.r(d);
        }
      } else this.on(d);
    };
    ws.onclose = () => {
      this.closed = true;
      for (const w of this.wait.values()) {
        clearTimeout(w.t);
        w.r({ error: { message: 'closed' } });
      }
      this.wait.clear();
      this.onclose?.();
    };
    ws.onerror = () => {};
  }
  static open(url, timeout = 5000) {
    return new Promise((res, rej) => {
      const ws = new WebSocket(url);
      const t = setTimeout(() => {
        try {
          ws.close();
        } catch {}
        rej(new Error('ws timeout'));
      }, timeout);
      ws.onopen = () => {
        clearTimeout(t);
        res(new Cdp(ws));
      };
      ws.onerror = () => {
        clearTimeout(t);
        rej(new Error('ws error'));
      };
    });
  }
  send(method, params = {}, sessionId, timeout = 8000) {
    if (this.closed) return Promise.resolve({ error: { message: 'closed' } });
    return new Promise(r => {
      const id = ++this.id;
      const t = setTimeout(() => {
        this.wait.delete(id);
        r({ error: { message: 'timeout' } });
      }, timeout);
      this.wait.set(id, { r, t });
      try {
        this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch (e) {
        clearTimeout(t);
        this.wait.delete(id);
        r({ error: { message: String(e) } });
      }
    });
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

// ---------- profiles and tabs ----------
const profiles = new Map();
const recent = [];
let dirty = true;
const touch = () => {
  dirty = true;
};

// What must outlive a restart of this daemon, of Chrome or of the Mac: who works where, which tabs wait for the person.
// The file holds addresses and titles, no pictures, no page text. Mode 600.
const MEMO = O.memo || path.join(DIR, 'memory.json');
const FIELDS = ['who', 'what', 'labelled', 'waiting', 'pinned', 'keepUntil', 'born', 'changed', 'since', 'lastAt', 'spared', 'human'];
const memo = (() => {
  try {
    return JSON.parse(fs.readFileSync(MEMO, 'utf8'));
  } catch {
    return { tabs: {}, recent: [] };
  }
})();
let memoText = '';
function remember() {
  const tabs = {};
  for (const p of profiles.values()) {
    for (const t of p.tabs.values())
      if (!t.blank) tabs[t.id] = { profile: p.name, url: t.url, title: t.title, ...Object.fromEntries(FIELDS.map(k => [k, t[k]])) };
    for (const x of p.lost) tabs[x.id] = { ...x };
  }
  const text = JSON.stringify({ tabs, recent: recent.map(({ buf, pic, ...x }) => x) });
  if (text === memoText) return;
  try {
    fs.writeFileSync(MEMO + '.new', text, { mode: 0o600 });
    fs.renameSync(MEMO + '.new', MEMO);
    memoText = text;
  } catch (e) {
    log('memory not saved:', e.code);
  }
}

class Tab {
  constructor(p, info) {
    this.id = info.targetId;
    this.p = p;
    this.url = info.url;
    this.title = info.title || '';
    this.born = now();
    this.changed = now();
    this.since = 0;
    this.lastAt = 0;
    this.action = '';
    this.actionAt = 0;
    this.who = '';
    this.what = '';
    this.waiting = false;
    this.pinned = false;
    this.human = false;
    this.clients = new Set();
    this.session = null;
    this.shot = null;
    this.shotV = now() % 1e8; // never a number the page may still have cached
    this.shotAt = 0;
    this.icon = null;
    this.iconTry = 0;
    this.iconAt = 0;
    this.keepUntil = 0;
    this.casting = false;
    this.borrowed = 0;
    this.silent = 0;
  }
  get blank() {
    return isBlank(this.url);
  }
  get busy() {
    return this.lastAt > now() - O.activeSec * 1000;
  }
  // When this tab may go. null = never by itself.
  closesAt() {
    if (this.pinned || (this.waiting && now() - this.born < O.waitMaxHours * HOUR)) return null;
    const last = Math.max(this.lastAt, this.changed, this.born, this.p.personAt || 0);
    let at;
    if (this.blank) at = Math.max(this.lastAt, this.changed, this.born) + O.blankMin * MIN;
    else if (this.human && !this.lastAt) at = last + O.humanHours * HOUR;
    else if (!this.p.managed) at = last + O.watchedIdleHours * HOUR;
    else at = last + (this.clients.size ? O.silentClientHours * HOUR : (O.quick?.[this.who] ?? this.p.tabIdleMin ?? O.tabIdleMin) * MIN); // quick: jobs that open their own tab every time
    return Math.max(at, this.keepUntil);
  }
}

class Profile {
  constructor(c) {
    Object.assign(this, { managed: true, title: c.name, note: '', args: [], ...c });
    this.inner = c.inner ?? (this.managed ? c.port + 10000 : c.port);
    this.tabs = new Map();
    this.cdp = null;
    this.state = 'asleep';
    this.starting = null;
    this.conns = new Set();
    this.pid = 0;
    this.emptySince = now();
    this.personAt = 0;
    this.personSince = 0;
    this.browserPath = '';
    this.lastUse = 0;
    this.label = c.label || `${O.prefix}.agent-screen.chrome.${c.name}`;
    this.lost = Object.entries(memo.tabs)
      .filter(([, x]) => x.profile === c.name && (x.waiting || x.pinned))
      .map(([id, x]) => ({ id, ...x })); // to bring back
    this.home = c.home || 'about:blank';
    this.pendingLabel = null;
    this.popupAt = 0;
    this.quitting = false;
    this.attaching = null;
  }

  // --- life ---
  async version() {
    try {
      const r = await fetch(`http://127.0.0.1:${this.inner}/json/version`, { signal: AbortSignal.timeout(3000) });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  }
  async ensureUp(why = '') {
    if (this.quitting) await this.quitting;
    if (this.cdp && !this.cdp.closed) return true;
    if (this.starting) return this.starting;
    return (this.starting = this.#up(why).finally(() => {
      this.starting = null;
      touch();
    }));
  }
  async #up(why) {
    let v = await this.version();
    if (!v) {
      if (!this.managed) return false;
      this.state = 'starting';
      touch();
      const t0 = now();
      const dom = `gui/${process.getuid()}`;
      const kick = async () => {
        let r = await run('/bin/launchctl', ['kickstart', `${dom}/${this.label}`]);
        for (let i = 0; !r.ok && i < 4; i++) {
          // unloaded job: load it and try again
          await run('/bin/launchctl', ['bootstrap', dom, path.join(os.homedir(), `Library/LaunchAgents/${this.label}.plist`)]);
          await sleep(300 * i);
          r = await run('/bin/launchctl', ['kickstart', `${dom}/${this.label}`]);
        }
        if (!r.ok) log(this.name, 'kickstart failed:', r.err.trim().slice(0, 200));
      };
      await kick();
      let kicked = now();
      while (!(v = await this.version())) {
        if (now() - kicked > 8000) {
          await kick();
          kicked = now();
        } // a job that was not there yet, or quit at once; no-op while it runs
        if (now() - t0 > O.startTimeoutSec * 1000) {
          this.state = 'broken';
          log(this.name, 'did not start in', O.startTimeoutSec, 's');
          return false;
        }
        await sleep(120);
      }
      log(this.name, `started in ${now() - t0} ms`, why && `for ${why}`);
    }
    return this.attach(v);
  }
  // Watch a running Chrome. Discover only, never auto-attach: a second auto-attaching client can pause new tabs.
  attach(v) {
    return (this.attaching ??= this.#attach(v).finally(() => {
      this.attaching = null;
    }));
  }
  async #attach(v) {
    if (this.cdp && !this.cdp.closed) return true;
    try {
      this.browserPath = new URL(v.webSocketDebuggerUrl).pathname;
      const cdp = await Cdp.open(`ws://127.0.0.1:${this.inner}${this.browserPath}`);
      this.tabs.clear();
      cdp.on = d => this.event(d);
      cdp.onclose = () => {
        if (this.cdp === cdp) this.gone();
      };
      this.cdp = cdp;
      this.state = 'awake';
      this.emptySince = now();
      await cdp.send('Target.setDiscoverTargets', { discover: true });
      const t = await cdp.send('Target.getTargets');
      for (const i of t.result?.targetInfos || []) if (i.type === 'page') this.upsert(i);
      this.pid = await listenerPid(this.inner);
      await this.keepOnePage();
      await this.bringBack();
      touch();
      return true;
    } catch (e) {
      log(this.name, 'attach failed:', e.message);
      return false;
    }
  }
  // Tabs that waited for the person and went away with a crash, an update or a reboot open again.
  async bringBack() {
    const lost = this.lost.filter(x => !this.tabs.has(x.id));
    this.lost = [];
    if (!this.managed) return;
    for (const x of lost) {
      const r = await this.cdp.send('Target.createTarget', { url: x.url, background: true });
      const id = r.result?.targetId;
      for (let i = 0; i < 40 && id && !this.tabs.has(id); i++) await sleep(50);
      const t = this.tabs.get(id);
      if (!t) continue;
      for (const k of FIELDS) if (x[k] !== undefined) t[k] = x[k];
      log(this.name, `tab back: ${hostOf(x.url)}`);
    }
    if (lost.length) this.hideSoon();
  }
  gone() {
    log(this.name, 'chrome gone');
    if (this.managed && !this.quitting) {
      this.lost = [...this.tabs.values()]
        .filter(t => !t.blank && (t.waiting || t.pinned))
        .map(t => ({ id: t.id, profile: this.name, url: t.url, title: t.title, ...Object.fromEntries(FIELDS.map(k => [k, t[k]])) }));
      if (this.lost.length || this.always) setTimeout(() => this.ensureUp('restart'), 5000);
    }
    for (const t of this.tabs.values()) this.finish(t, t.busy ? 'done' : 'idle');
    this.tabs.clear();
    this.cdp = null;
    this.pid = 0;
    this.state = 'asleep';
    touch();
  }
  // Playwright cannot connect to a Chrome without a page, so an awake Chrome always has one.
  async keepOnePage() {
    if (!this.managed || !this.cdp || this.quitting || [...this.tabs.values()].length) return;
    await this.cdp.send('Target.createTarget', { url: this.home, background: true });
    for (let i = 0; i < 20 && !this.tabs.size; i++) await sleep(50);
    this.hideSoon();
  }
  hideSoon() {
    clearTimeout(this.hideT);
    this.hideT = setTimeout(() => windows(true), 250);
  }
  async quit(why) {
    if (this.quitting || !this.cdp) return;
    const cdp = this.cdp;
    log(this.name, 'quit:', why);
    return (this.quitting = (async () => {
      await cdp.send('Browser.close', {}, undefined, 4000);
      for (let i = 0; i < 100 && (await listenerPid(this.inner)); i++) await sleep(150);
    })().finally(() => {
      if (this.cdp === cdp) this.gone();
      this.quitting = null;
    }));
  }

  // --- tabs ---
  upsert(i) {
    let t = this.tabs.get(i.targetId);
    if (!t) {
      t = new Tab(this, i);
      this.tabs.set(t.id, t);
      this.takePending(t);
      const m = memo.tabs[t.id];
      if (m?.profile === this.name) {
        for (const k of FIELDS) if (m[k] !== undefined) t[k] = m[k];
        delete memo.tabs[t.id];
      }
      this.whose(t);
      touch();
      return t;
    }
    if (t.url !== i.url) {
      if (hostOf(t.url) !== hostOf(i.url)) t.icon = null;
      t.url = i.url;
      t.changed = now();
      t.iconTry = 0;
      t.iconAt = now();
      this.whose(t);
      touch();
    }
    if (t.title !== i.title) {
      t.title = i.title;
      touch();
    }
    return t;
  }
  // The person is in this Chrome. personSince: when this visit began.
  visit(since = now()) {
    if (now() - this.personAt > this.personMin * MIN) this.personSince = since;
    this.personAt = now();
  }
  // Opened or filled by the person: this Chrome is in front of them and no agent has just asked for a tab or worked in this one.
  whose(t) {
    if (!t.blank && !t.lastAt && now() - this.personAt < 15e3 && now() - (this.pendingLabel?.at || 0) > 5000) t.human = true;
  }
  takePending(t) {
    const l = this.pendingLabel;
    if (l && now() - l.at < 60e3) {
      t.who = l.who || t.who;
      t.what = l.what || '';
    }
  }
  event(d) {
    const i = d.params?.targetInfo;
    if (d.method === 'Target.targetCreated' || d.method === 'Target.targetInfoChanged') {
      if (i.type !== 'page') return;
      const fresh = !this.tabs.has(i.targetId);
      const t = this.upsert(i);
      // A page that opens a new tab brings its whole Chrome to the front. Nobody asked for that: put it back.
      if (fresh && i.openerId && now() - this.personAt > MIN) {
        const o = this.tabs.get(i.openerId);
        if (o) {
          t.who = o.who;
          t.what = o.what;
          if (o.busy) {
            t.since = t.lastAt = now();
            t.action = W.open;
          }
        }
        this.popupAt = now();
        for (const ms of [60, 400, 1200]) setTimeout(() => windows(true), ms);
      }
      return;
    }
    if (d.method === 'Target.targetDestroyed') {
      const t = this.tabs.get(d.params.targetId);
      if (t) {
        this.tabs.delete(t.id);
        this.finish(t, t.closing || 'done');
        touch();
        setTimeout(() => this.keepOnePage(), 400);
      }
      return;
    }
    if (d.method === 'Target.detachedFromTarget') {
      for (const t of this.tabs.values())
        if (t.session === d.params.sessionId) {
          t.session = null;
          t.casting = false;
        }
      return;
    }
    if (d.method === 'Page.screencastFrame' && d.sessionId) {
      const t = [...this.tabs.values()].find(x => x.session === d.sessionId);
      if (t) {
        t.shot = Buffer.from(d.params.data, 'base64');
        t.shotV++;
        t.shotAt = now();
        touch();
      }
      // The acknowledgement paces the stream: Chrome sends the next frame only after it.
      setTimeout(() => this.cdp?.send('Page.screencastFrameAck', { sessionId: d.params.sessionId }, d.sessionId), 300);
    }
  }
  finish(t, reason) {
    if (t.blank || (!t.since && reason === 'done' && !t.shot)) return;
    recent.unshift({
      id: t.id,
      profile: this.name,
      title: t.title,
      url: t.url,
      host: hostOf(t.url),
      who: t.who,
      what: t.what,
      startedAt: t.since || t.born,
      endedAt: now(),
      reason,
      buf: t.shot,
      pic: t.icon,
    });
    recent.length = Math.min(recent.length, 24);
    log(this.name, `tab ${reason}: ${hostOf(t.url)}`, t.who && `(${t.who})`);
  }
  async session(t) {
    if (t.session) return t.session;
    if (t.attachP) return t.attachP;
    return (t.attachP = (async () => {
      const r = await this.cdp?.send('Target.attachToTarget', { targetId: t.id, flatten: true });
      return (t.session = r?.result?.sessionId || null);
    })().finally(() => {
      t.attachP = null;
    }));
  }
  // The tab an agent works in renders and takes input although its window is hidden.
  async wake(t) {
    if (t.awakeP) return t.awakeP;
    return (t.awakeP = (async () => {
      const s = await this.session(t);
      if (!s) {
        t.awakeP = null;
        return;
      }
      await this.cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, s, 4000);
      this.cast(t);
    })());
  }
  // Live frames only while somebody has the wall open.
  cast(t) {
    if (!t.session || !!t.casting === !!viewers.size) return;
    t.casting = !!viewers.size;
    if (t.casting)
      this.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 1280, maxHeight: 900, everyNthFrame: 2 }, t.session);
    else this.cdp.send('Page.stopScreencast', {}, t.session);
  }
  async rest(t) {
    const s = t.session;
    t.awakeP = null;
    t.casting = false;
    t.session = null;
    if (s) await this.cdp?.send('Target.detachFromTarget', { sessionId: s });
  }
  // One still picture, for tabs nobody works in.
  async still(t) {
    if (!this.cdp || t.shooting) return;
    t.shooting = true;
    await this.borrow(t, async s => {
      const r = await this.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 55, optimizeForSpeed: true }, s, 5000);
      if (r.result?.data) {
        const b = Buffer.from(r.result.data, 'base64');
        if (!t.shot || !b.equals(t.shot)) {
          if (t.shot && !this.managed) t.changed = now();
          t.shot = b;
          t.shotV++;
          touch();
        }
      }
      t.shotAt = now();
    });
    t.shooting = false;
  }
  // The value, or null when the page did not answer.
  evalIn(t, expression) {
    return this.borrow(t, async s => {
      const r = await this.cdp.send('Runtime.evaluate', { expression, returnByValue: true, timeout: 1500 }, s, 2500);
      return r.result?.result?.value ?? null;
    });
  }
  // Attach for one question. The last one out detaches, unless an agent works in the tab.
  async borrow(t, ask) {
    t.borrowed++;
    try {
      const s = await this.session(t);
      return s && this.cdp ? await ask(s) : null;
    } finally {
      t.borrowed--;
      if (!t.borrowed && !t.awakeP && t.session) {
        const s = t.session;
        t.session = null;
        this.cdp?.send('Target.detachFromTarget', { sessionId: s });
      }
    }
  }
  // An agent did something in a tab.
  work(id, m, conn) {
    const t = this.tabs.get(id);
    if (!t) return;
    const a = actionOf(m);
    if (!a) return;
    if (!t.busy) {
      t.since = now();
      touch();
    }
    t.lastAt = this.lastUse = now();
    if (a !== W.read || now() - t.actionAt > 4000) {
      if (t.action !== a) touch();
      t.action = a;
      if (a !== W.read) t.actionAt = now();
    }
    if (conn?.who && (!t.labelled || t.who === '')) t.who = conn.who;
    if (conn?.what) t.what = conn.what;
    if (t.waiting && a !== W.read) {
      t.waiting = false;
      touch();
    }
    this.wake(t);
  }
  async close(t, reason) {
    t.closing = reason;
    if (this.tabs.size === 1) await this.cdp?.send('Target.createTarget', { url: this.home, background: true });
    await this.cdp?.send('Target.closeTarget', { targetId: t.id });
    for (let i = 0; i < 40 && this.tabs.has(t.id); i++) await sleep(50); // so the next decision counts tabs right
  }
}

async function listenerPid(port) {
  const r = await run('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
  return Number(r.out.trim().split('\n')[0]) || 0;
}

// ---------- who is on the other end ----------
// Scripts that never introduce themselves get a readable name from config.json: "labels" by file name, "agent" per profile
// for callers from another machine (all we can see of those is an ssh tunnel).
async function whoIs(remotePort, p, req) {
  const w = await caller(remotePort, req);
  const named = Object.entries(O.labels || {}).find(([k]) => w.who.includes(k));
  if (named) return { who: named[1], what: w.what };
  return w.remote && p.agent ? { who: p.agent, what: w.what } : w;
}
async function caller(remotePort, req) {
  const h = req.headers['x-agent'];
  if (h) {
    const [who, what] = decodeURIComponent(String(h))
      .split('|')
      .map(s => s.trim().slice(0, 140));
    return { who, what: what || '' };
  }
  const r = await run('/usr/sbin/lsof', ['-nP', '-a', `-iTCP@127.0.0.1:${remotePort}`, '-sTCP:ESTABLISHED', '-Fpc'], 5000);
  let pid = 0;
  for (const l of r.out.split('\n'))
    if (l[0] === 'p' && Number(l.slice(1)) !== process.pid) {
      pid = Number(l.slice(1));
      break;
    }
  if (!pid) return { who: '', what: '' };
  const c = (await run('/bin/ps', ['-ww', '-o', 'command=', '-p', String(pid)])).out.trim();
  const pw = /playwright/i.test(req.headers['user-agent'] || '') ? 'Playwright' : '';
  if (/^sshd/.test(c)) return { who: W.remote, what: '', remote: true };
  const file = c
    .split(/\s+/)
    .slice(1)
    .find(x => /\.(m?js|cjs|ts|py|sh)$/.test(x));
  if (file) {
    const f = path.basename(file),
      d = path.basename(path.dirname(file));
    return { who: d && d !== os.userInfo().username && !/^(scripts?|bin|tmp|src|\.)$/.test(d) ? `${d}/${f}` : f, what: '' };
  }
  if (/openclaw/i.test(c)) return { who: 'OpenClaw', what: '' };
  return { who: pw || path.basename(c.split(/\s+/)[0]), what: '' };
}

// ---------- WebSocket frames ----------
// Client to Chrome. Whole small text messages are read, a few are changed, the rest passes byte for byte.
const MAX_READ = 512 * 1024;
function frameHead(b) {
  if (b.length < 2) return null;
  let len = b[1] & 0x7f,
    off = 2;
  if (len === 126) {
    if (b.length < 4) return null;
    len = b.readUInt16BE(2);
    off = 4;
  } else if (len === 127) {
    if (b.length < 10) return null;
    len = Number(b.readBigUInt64BE(2));
    off = 10;
  }
  const masked = !!(b[1] & 0x80);
  if (masked) off += 4;
  if (b.length < off) return null;
  return { fin: !!(b[0] & 0x80), op: b[0] & 0x0f, len, off, masked };
}
function xor(buf, mask) {
  const o = Buffer.allocUnsafe(buf.length);
  for (let i = 0; i < buf.length; i++) o[i] = buf[i] ^ mask[i & 3];
  return o;
}
function clientFrame(text) {
  const p = Buffer.from(text),
    mask = crypto.randomBytes(4);
  let h;
  if (p.length < 126) h = Buffer.from([0x81, 0x80 | p.length]);
  else if (p.length < 65536) {
    h = Buffer.alloc(4);
    h[0] = 0x81;
    h[1] = 0x80 | 126;
    h.writeUInt16BE(p.length, 2);
  } else {
    h = Buffer.alloc(10);
    h[0] = 0x81;
    h[1] = 0x80 | 127;
    h.writeBigUInt64BE(BigInt(p.length), 2);
  }
  return Buffer.concat([h, mask, xor(p, mask)]);
}
export class ClientStream extends Transform {
  constructor(onMessage) {
    super();
    this.b = Buffer.alloc(0);
    this.skip = 0;
    this.onMessage = onMessage;
  }
  _transform(chunk, _e, cb) {
    try {
      if (this.skip) {
        if (chunk.length <= this.skip) {
          this.skip -= chunk.length;
          return cb(null, chunk);
        }
        this.push(chunk.subarray(0, this.skip));
        chunk = chunk.subarray(this.skip);
        this.skip = 0;
      }
      let b = this.b.length ? Buffer.concat([this.b, chunk]) : chunk;
      for (;;) {
        const h = frameHead(b);
        if (!h) break;
        const end = h.off + h.len;
        const whole = h.fin && h.op === 1 && h.masked && h.len <= MAX_READ;
        if (!whole) {
          if (b.length >= end) {
            this.push(b.subarray(0, end));
            b = b.subarray(end);
            continue;
          }
          this.push(b);
          this.skip = end - b.length;
          b = Buffer.alloc(0);
          break;
        }
        if (b.length < end) break;
        const raw = b.subarray(0, end);
        b = b.subarray(end);
        let out = null;
        try {
          out = this.onMessage(JSON.parse(xor(raw.subarray(h.off), raw.subarray(h.off - 4, h.off)).toString()));
        } catch {
          /* not ours to judge: pass it on */
        }
        this.push(out ? clientFrame(JSON.stringify(out)) : raw);
      }
      this.b = b.length ? Buffer.from(b) : Buffer.alloc(0);
      cb();
    } catch (e) {
      cb(e);
    }
  }
}
// Chrome to client: only listens. Reads small text messages to learn which session belongs to which tab.
export class ServerPeek {
  constructor(onMessage) {
    this.b = Buffer.alloc(0);
    this.skip = 0;
    this.onMessage = onMessage;
  }
  feed(chunk) {
    if (this.skip) {
      if (chunk.length <= this.skip) {
        this.skip -= chunk.length;
        return;
      }
      chunk = chunk.subarray(this.skip);
      this.skip = 0;
    }
    let b = this.b.length ? Buffer.concat([this.b, chunk]) : chunk;
    for (;;) {
      const h = frameHead(b);
      if (!h) break;
      const end = h.off + h.len;
      if (h.len > 32768 || h.op !== 1 || !h.fin) {
        if (b.length >= end) {
          b = b.subarray(end);
          continue;
        }
        this.skip = end - b.length;
        b = Buffer.alloc(0);
        break;
      }
      if (b.length < end) break;
      const head = b.subarray(h.off, Math.min(end, h.off + 200)).toString('latin1');
      if (head.includes('attachedToTarget') || head.includes('"result":{"sessionId"')) {
        try {
          this.onMessage(JSON.parse(b.subarray(h.off, end).toString()));
        } catch {}
      }
      b = b.subarray(end);
    }
    this.b = b.length ? Buffer.from(b) : Buffer.alloc(0);
  }
}

// ---------- relay ----------
const localHost = h => /^(localhost|\d+\.\d+\.\d+\.\d+|\[[0-9a-f:]+\])(:\d+)?$/i.test(h || '');
let connSeq = 0;
function relay(p) {
  const srv = http.createServer({ keepAliveTimeout: 5000 }, async (req, res) => {
    const plain = (code, text) => {
      res.writeHead(code, { 'content-type': 'text/html; charset=UTF-8', 'content-length': Buffer.byteLength(text) });
      res.end(text);
    };
    try {
      if (!localHost(req.headers.host)) return plain(500, 'Host header is specified and is not an IP address or localhost.');
      const quiet = req.headers['x-agentscreen-probe']; // a health check that must not wake a sleeping Chrome
      if (quiet && !p.cdp) return plain(503, 'asleep');
      if (!(await p.ensureUp(req.url.split('?')[0]))) return plain(502, `agent-screen: Chrome ${p.name} did not start`);
      p.lastUse = now();
      const m = req.url.match(/^\/json\/(new|activate)\/?([^?]*)(?:\?(.*))?$/);
      if (m && m[1] === 'new' && req.method === 'PUT') {
        const who = await whoIs(req.socket.remotePort, p, req);
        p.pendingLabel = { ...who, at: now() };
        let url = 'about:blank';
        try {
          url = m[3] ? decodeURIComponent(m[3]) : url;
          new URL(url);
        } catch {
          url = 'about:blank';
        }
        const r = await p.cdp.send('Target.createTarget', { url, background: true });
        const id = r.result?.targetId;
        if (!id) return plain(500, 'Could not create new page');
        p.hideSoon();
        for (let i = 0; i < 40 && !p.tabs.has(id); i++) await sleep(25);
        const t = p.tabs.get(id);
        if (t && !t.blank) {
          t.lastAt = t.since = now();
          t.who = who.who;
          t.action = W.open;
          p.wake(t);
          touch();
        }
        const list = await (await fetch(`http://127.0.0.1:${p.inner}/json/list`)).json();
        const e = list.find(x => x.id === id) || { id, type: 'page', url, title: '' };
        const host = req.headers.host || `127.0.0.1:${p.port}`;
        e.webSocketDebuggerUrl = `ws://${host}/devtools/page/${id}`;
        const body = JSON.stringify(e, null, 3);
        res.writeHead(200, { 'content-type': 'application/json; charset=UTF-8', 'content-length': Buffer.byteLength(body) });
        return res.end(body);
      }
      if (m && m[1] === 'activate') {
        const t = p.tabs.get(m[2]);
        if (!t) return plain(404, `No such target id: ${m[2]}`);
        t.keepUntil = Math.max(t.keepUntil, now() + 5 * MIN);
        p.wake(t);
        return plain(200, 'Target activated');
      }
      const up = http.request(
        { host: '127.0.0.1', port: p.inner, path: req.url, method: req.method, headers: req.headers, agent: false },
        r => {
          res.writeHead(r.statusCode, r.headers);
          r.pipe(res);
        },
      );
      up.on('error', e => {
        if (!res.headersSent) plain(502, `agent-screen: ${e.code || e.message}`);
        else res.destroy();
      });
      req.pipe(up);
    } catch (e) {
      log(p.name, 'http error', e.message);
      if (!res.headersSent) plain(500, 'agent-screen error');
    }
  });
  srv.on('upgrade', async (req, sock, head) => {
    sock.on('error', () => {});
    const conn = { id: ++connSeq, who: '', what: '', sessions: new Map(), pend: new Map(), pages: new Set(), at: now() };
    sock.pause();
    try {
      if (!(await p.ensureUp('websocket'))) {
        sock.end('HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\n\r\n');
        return;
      }
      p.lastUse = now();
      let url = req.url;
      if (url.startsWith('/devtools/browser/')) url = p.browserPath; // the id changes when Chrome restarts; callers may hold an old one
      const pageId = url.match(/^\/devtools\/page\/([^/?]+)/)?.[1];
      const link = id => {
        const t = p.tabs.get(id);
        if (t) {
          t.clients.add(conn);
          conn.pages.add(id);
        }
      };
      whoIs(sock.remotePort, p, req).then(w => {
        conn.who = w.who;
        conn.what = w.what;
      });
      const up = net.connect(p.inner, '127.0.0.1');
      const bye = () => {
        if (!p.conns.delete(conn)) return;
        for (const t of p.tabs.values()) t.clients.delete(conn);
        up.destroy();
        sock.destroy();
        p.lastUse = now();
        touch();
      };
      up.on('error', bye);
      up.on('close', bye);
      sock.on('close', bye);
      sock.on('error', bye);
      p.conns.add(conn);
      if (pageId) link(pageId);
      const hs = [`${req.method} ${url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2)
        if (!/^sec-websocket-extensions$/i.test(req.rawHeaders[i])) hs.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      up.setNoDelay(true);
      sock.setNoDelay(true);
      up.write(hs.join('\r\n') + '\r\n\r\n');
      const tabOf = m => (m.sessionId ? conn.sessions.get(m.sessionId) : pageId);
      const cs = new ClientStream(m => {
        const id = tabOf(m);
        if (id) p.work(id, m, conn);
        switch (m.method) {
          case 'Target.attachToTarget':
            conn.pend.set(m.id, m.params?.targetId);
            return null;
          // Same id, same empty answer, but the window does not jump in front of the person.
          case 'Page.bringToFront':
            return { ...m, method: 'Emulation.setFocusEmulationEnabled', params: { enabled: true } };
          case 'Target.activateTarget': {
            const t = p.tabs.get(m.params?.targetId);
            if (t) p.wake(t);
            return { ...m, method: 'Browser.getVersion', params: {} };
          }
          case 'Target.createTarget':
            p.pendingLabel = { who: conn.who, what: conn.what, at: now() };
            p.hideSoon();
            return m.params?.background ? null : { ...m, params: { ...m.params, background: true } };
        }
        return null;
      });
      cs.on('error', bye);
      let gotHead = false,
        hb = Buffer.alloc(0);
      const peek = new ServerPeek(m => {
        const inf = m.params?.targetInfo;
        if (m.method === 'Target.attachedToTarget') {
          const id = inf.type === 'page' ? inf.targetId : m.sessionId ? conn.sessions.get(m.sessionId) || pageId : pageId;
          if (id) {
            conn.sessions.set(m.params.sessionId, id);
            if (inf.type === 'page') link(id);
          }
        } else if (m.id && conn.pend.has(m.id)) {
          const id = conn.pend.get(m.id);
          conn.pend.delete(m.id);
          if (id) {
            conn.sessions.set(m.result.sessionId, id);
            link(id);
          }
        }
      });
      up.on('data', c => {
        if (!sock.write(c)) {
          up.pause();
          sock.once('drain', () => up.resume());
        }
        try {
          if (gotHead) return peek.feed(c);
          hb = Buffer.concat([hb, c]);
          const i = hb.indexOf('\r\n\r\n');
          if (i >= 0) {
            gotHead = true;
            peek.feed(hb.subarray(i + 4));
            hb = null;
          }
        } catch {
          peek.feed = () => {};
        }
      });
      up.on('end', () => sock.end());
      if (head?.length) cs.write(head);
      sock.pipe(cs).pipe(up);
      touch();
    } catch (e) {
      log(p.name, 'upgrade error', e.message);
      sock.destroy();
    }
  });
  srv.on('clientError', (_e, s) => s.destroy());
  srv.on('error', e => {
    log(p.name, 'cannot listen on', p.port, e.code);
    setTimeout(() => srv.listen(p.port, '127.0.0.1'), 5000);
  });
  srv.listen(p.port, '127.0.0.1');
  p.server = srv;
}

// ---------- reaper ----------
// A tab with typed but unsaved text or playing media is somebody's, whatever the clock says. Post and mail editors are
// contenteditable, some of them inside an open shadow root.
export const IN_USE = `(()=>{try{if([...document.querySelectorAll('video,audio')].some(m=>!m.paused&&!m.muted&&m.currentTime>0))return 'media';
const roots=[document];for(let i=0;i<roots.length&&i<200;i++)for(const e of roots[i].querySelectorAll('*'))if(e.shadowRoot)roots.push(e.shadowRoot);
for(const r of roots){for(const e of r.querySelectorAll('input,textarea')){if(['hidden','submit','button','checkbox','radio','search'].includes(e.type))continue;if(e.value&&e.value!==e.defaultValue)return 'typed'}
for(const e of r.querySelectorAll('[contenteditable]'))if(e.isContentEditable&&e.textContent.trim())return 'typed'}
return ''}catch(e){return ''}})()`;
let reaping = false;
async function reap() {
  if (reaping) return;
  reaping = true;
  try {
    for (const p of profiles.values()) {
      if (!p.cdp || p.quitting) continue;
      const inFront = now() - p.personAt < MIN; // a person has this Chrome open right now
      const tabs = [...p.tabs.values()];
      for (const t of tabs) {
        if (!t.busy && t.awakeP) p.rest(t);
        if (inFront) continue;
        const at = t.closesAt();
        if (at === null) continue;
        let reason = null;
        if (at < now()) reason = t.blank ? 'blank' : 'idle';
        else if (
          !t.blank &&
          p.managed &&
          !t.human &&
          !t.clients.size &&
          !t.busy &&
          now() - Math.max(t.lastAt, t.changed) > O.duplicateMin * MIN &&
          tabs.some(
            x => x !== t && p.tabs.has(x.id) && x.url === t.url && (x.lastAt > t.lastAt || (x.lastAt === t.lastAt && x.born > t.born)),
          )
        )
          reason = 'duplicate';
        if (!reason) continue;
        if (reason === 'blank' && (p.tabs.size === 1 || t.clients.size || (!p.managed && !t.url.startsWith('about:')))) continue;
        if (reason === 'blank' && !p.managed) continue; // whoever runs this Chrome sweeps its blank tabs
        if (reason !== 'blank' && !t.spared) {
          const use = await p.evalIn(t, IN_USE);
          // No answer is not a "no". Ask again next time; a page that is silent five times in a row is dead.
          if (use === null && ++t.silent < 5) continue;
          t.silent = 0;
          // Text a person may have typed waits a day; text only an agent typed waits two hours.
          if (use) {
            t.keepUntil = now() + (use === 'media' ? 1 : !p.managed || p.personAt > t.born ? 24 : 2) * HOUR;
            if (use === 'typed') t.spared = true;
            continue;
          }
        }
        await p.close(t, reason);
      }
      // Quit a Chrome that has nothing left to do.
      if (!p.managed || p.always) continue;
      const left = [...p.tabs.values()].filter(t => !t.blank);
      if (left.length || p.conns.size || inFront) {
        p.emptySince = now();
        continue;
      }
      const last = Math.max(p.emptySince, p.lastUse, p.personAt);
      if (now() - last > (p.quitIdleMin ?? O.quitIdleMin) * MIN && !(await downloading(p.pid)))
        await p.quit(`no work for ${Math.round((now() - last) / MIN)} min`);
    }
  } catch (e) {
    log('reap error', e.message);
  } finally {
    reaping = false;
  }
}
// Asks the system which files Chrome holds open. Never read ~/Downloads itself: macOS then shows a permission window.
async function downloading(pid) {
  return pid ? /\.crdownload$/m.test((await run('/usr/sbin/lsof', ['-p', String(pid), '-Fn'])).out) : false;
}

// ---------- windows ----------
// Agent Chromes stay hidden. A person who opens one (wall, Dock) keeps it until they leave it for personMin minutes.
let winBusy = false;
async function windows(force) {
  if (winBusy) return;
  if (![...profiles.values()].some(p => p.cdp) && !force) return;
  winBusy = true;
  try {
    const s = await helper('state');
    if (!s) return;
    for (const p of profiles.values()) {
      if (!p.cdp || !p.pid || !p.managed) continue;
      const c = s.chromes.find(x => x.pid === p.pid);
      if (!c) continue;
      const theirs = now() - p.personAt < p.personMin * MIN;
      if (c.active && now() - (p.popupAt || 0) > 4000 && s.idleHid < (theirs ? p.personMin * 60 : 15)) {
        p.visit();
        continue;
      }
      if (!c.hidden && !theirs) await helper('hide', p.pid);
    }
  } finally {
    winBusy = false;
  }
}
async function show(p, t) {
  if (!(await p.ensureUp('person'))) throw Object.assign(new Error(W.noStart), { code: 502 });
  p.visit(now() - 10e3);
  if (t) {
    const c = await Cdp.open(`ws://127.0.0.1:${p.inner}/devtools/page/${t.id}`);
    await c.send('Page.bringToFront');
    c.close();
  } else {
    // nothing but an empty page: give the person a usable one
    const only = [...p.tabs.values()];
    if (only.length === 1 && only[0].url === 'about:blank' && p.home !== 'about:blank' && !only[0].clients.size) {
      const s = await p.session(only[0]);
      await p.cdp.send('Page.navigate', { url: p.home }, s);
      await p.rest(only[0]);
    }
  }
  await helper('front', p.pid);
  touch();
}

// ---------- the wall ----------
const tabJson = t => ({
  id: t.id,
  profile: t.p.name,
  title: t.title,
  url: t.url,
  host: hostOf(t.url),
  who: t.who,
  what: t.what,
  action: t.busy ? t.action : '',
  since: t.since || t.born,
  lastAt: t.lastAt || t.changed,
  shot: t.shot ? `/shot/${t.id}?v=${t.shotV}` : null,
  icon: t.icon ? `/icon/${t.id}?h=${encodeURIComponent(hostOf(t.url))}` : null,
  closesAt: t.closesAt(),
  pinned: t.pinned,
});
function state() {
  const all = [...profiles.values()].flatMap(p => [...p.tabs.values()]).filter(t => !t.blank);
  const waiting = all.filter(t => t.waiting),
    active = all.filter(t => !t.waiting && t.busy),
    idle = all.filter(t => !t.waiting && !t.busy);
  active.sort((a, b) => a.since - b.since);
  return {
    now: now(),
    waiting: waiting.map(tabJson),
    active: active.map(t => ({ ...tabJson(t), closesAt: null })),
    idle: idle.sort((a, b) => b.lastAt - a.lastAt).map(tabJson),
    profiles: [...profiles.values()].map(p => ({
      name: p.name,
      title: p.title,
      note: p.note,
      port: p.port,
      state: p.state,
      tabs: [...p.tabs.values()].filter(t => !t.blank).length,
      managed: p.managed,
      sleepsAt:
        p.managed && p.cdp && !p.conns.size && ![...p.tabs.values()].some(t => !t.blank)
          ? Math.max(p.emptySince, p.lastUse, p.personAt) + (p.quitIdleMin ?? O.quitIdleMin) * MIN
          : null,
    })),
    recent: recent.map(({ buf, pic, ...r }) => ({
      ...r,
      icon: pic ? `/icon/${r.id}?h=${encodeURIComponent(r.host)}` : null,
      shot: buf ? `/shot/${r.id}?v=end` : null,
    })),
  };
}
const viewers = new Set();
const tabById = id => {
  for (const p of profiles.values()) if (p.tabs.has(id)) return p.tabs.get(id);
  return null;
};
async function icon(t) {
  t.iconTry++;
  t.iconAt = now();
  const hrefs = await t.p.evalIn(
    t,
    `(()=>{const l=[...document.querySelectorAll('link[rel~=icon],link[rel="shortcut icon"],link[rel="apple-touch-icon"]')].map(x=>x.href).filter(h=>/^https?:/.test(h));
    return [l.find(h=>/svg|png/.test(h)),l[0],location.origin+'/favicon.ico'].filter((x,i,a)=>x&&a.indexOf(x)===i)})()`,
  );
  for (const href of Array.isArray(hrefs) ? hrefs : []) {
    if (!/^https?:/.test(href) || localTarget(href)) continue;
    try {
      const r = await fetch(href, { signal: AbortSignal.timeout(5000), headers: { accept: 'image/*', 'user-agent': 'Mozilla/5.0' } });
      const type = r.headers.get('content-type') || '';
      if (r.ok && /^image\//.test(type)) {
        const b = Buffer.from(await r.arrayBuffer());
        if (b.length && b.length < 3e5) {
          t.icon = { b, type };
          touch();
          return;
        }
      }
    } catch {}
  }
}
// A page chooses its own icon address: never let it point the daemon at this machine or the private network.
const localTarget = u => {
  const h = new URL(u).hostname;
  return (
    h === 'localhost' ||
    /^(127|10|0|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(h) ||
    h.includes(':') ||
    !h.includes('.')
  );
};

const body = req =>
  new Promise(r => {
    let s = '';
    req.on('data', c => {
      s += c;
      if (s.length > 1e4) req.destroy();
    });
    req.on('end', () => {
      try {
        r(s ? JSON.parse(s) : {});
      } catch {
        r({});
      }
    });
  });
const uiHost = h => h === `127.0.0.1:${O.uiPort}` || h === `localhost:${O.uiPort}`;
const ui = http.createServer(async (req, res) => {
  const json = (c, o) => {
    const b = JSON.stringify(o);
    res.writeHead(c, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(b);
  };
  try {
    // Pictures here show signed-in pages: only this machine's own page may read them (no DNS rebinding, no cross-site POST).
    if (!uiHost(req.headers.host)) return json(403, { error: 'host' });
    const u = new URL(req.url, 'http://x');
    const a = u.pathname.split('/').filter(Boolean);
    if (req.method === 'GET') {
      if (!a.length) {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy':
            "default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
        });
        return res.end(
          fs
            .readFileSync(path.join(DIR, 'wall.html'), 'utf8')
            .replace('<html lang="en">', `<html lang="${WORDS[O.lang] ? O.lang : 'en'}">`),
        );
      }
      if (u.pathname === '/api/state') return json(200, state());
      if (u.pathname === '/api/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`data: ${JSON.stringify(state())}\n\n`);
        viewers.add(res);
        res.on('close', () => viewers.delete(res));
        return;
      }
      const site = req.headers['sec-fetch-site'];
      if (site && site !== 'same-origin' && site !== 'none') return json(403, { error: 'site' });
      if (a[0] === 'shot') {
        const b = tabById(a[1])?.shot || recent.find(r => r.id === a[1])?.buf;
        if (!b) return json(404, { error: 'none' });
        res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=60' });
        return res.end(b);
      }
      if (a[0] === 'icon') {
        const i = tabById(a[1])?.icon || recent.find(r => r.id === a[1])?.pic;
        if (!i) return json(404, { error: 'none' });
        res.writeHead(200, {
          'content-type': i.type,
          'cache-control': 'private, max-age=600',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
          'x-content-type-options': 'nosniff',
        });
        return res.end(i.b);
      }
      return json(404, { error: 'not found' });
    }
    if (req.method !== 'POST' || a[0] !== 'api') return json(405, { error: 'method' });
    if (req.headers['x-wall'] !== '1') return json(403, { error: 'x-wall' });
    const b = await body(req);
    if (a[1] === 'tab') {
      const t = tabById(a[2]);
      if (!t) return json(404, { error: W.tabGone });
      if (a[3] === 'open') await show(t.p, t);
      else if (a[3] === 'close') await t.p.close(t, 'person');
      else if (a[3] === 'pin') t.pinned = true;
      else if (a[3] === 'unpin') {
        t.pinned = false;
        t.changed = now();
      } else return json(404, { error: 'not found' });
      touch();
      return json(200, { ok: true });
    }
    // A person's click brought a Chrome forward (the Dock icon, Cmd-Tab). If it is not one they opened from the wall, they meant
    // their own Chrome: the profile marked "main".
    if (a[1] === 'front') {
      const main = [...profiles.values()].find(p => p.main),
        it = [...profiles.values()].find(p => p.pid === Number(b.pid));
      if (!main || it === main) {
        it?.visit();
        return json(200, { ok: true, main: true });
      }
      await sleep(250); // a page that opened a new tab is announced a moment later
      if (it && ((now() - it.personAt < it.personMin * MIN && now() - it.personSince > 2000) || now() - it.popupAt < 4000))
        return json(200, { ok: true, kept: it.name });
      if (it) {
        it.personAt = 0;
        await helper('hide', it.pid);
      }
      log('main chrome brought forward instead of', it?.name || 'an unknown one');
      await show(main);
      return json(200, { ok: true, shown: main.name });
    }
    if (a[1] === 'recent' && a[3] === 'reopen') {
      const r = recent.find(x => x.id === a[2]);
      const p = r && profiles.get(r.profile);
      if (!p) return json(404, { error: W.recentGone });
      if (!(await p.ensureUp('reopen'))) return json(502, { error: W.noStart });
      const n = await p.cdp.send('Target.createTarget', { url: r.url, background: true });
      await sleep(300);
      const t = p.tabs.get(n.result?.targetId);
      if (t) await show(p, t);
      return json(200, { ok: true });
    }
    if (a[1] === 'profile') {
      const p = profiles.get(a[2]);
      if (!p) return json(404, { error: 'not found' });
      if (a[3] === 'open') {
        await show(p, [...p.tabs.values()].filter(t => !t.blank).sort((x, y) => y.lastAt - x.lastAt)[0]);
        return json(200, { ok: true });
      }
      if (a[3] === 'sleep') {
        if (!p.managed) return json(409, { error: W.watchOnly });
        if ([...p.tabs.values()].some(t => t.busy || t.waiting)) return json(409, { error: W.busy });
        for (const t of p.tabs.values()) t.closing = 'person';
        await p.quit('person');
        return json(200, { ok: true });
      }
    }
    // Agents say who they are and what they do: {port|profile, targetId?, who?, what?, wait?, keepMin?}
    if (a[1] === 'say') {
      const p = [...profiles.values()].find(x => x.name === b.profile || x.port === Number(b.port));
      if (!p) return json(404, { error: 'no such profile' });
      const t = b.targetId
        ? p.tabs.get(b.targetId)
        : [...p.tabs.values()].filter(x => !x.blank).sort((x, y) => Math.max(y.lastAt, y.born) - Math.max(x.lastAt, x.born))[0];
      const cut = s => String(s).slice(0, 140);
      if (!t) {
        p.pendingLabel = { who: cut(b.who || ''), what: cut(b.what || ''), at: now() };
        return json(200, { ok: true, tab: null });
      }
      if (b.who) {
        t.who = cut(b.who);
        t.labelled = true;
      }
      if (b.what !== undefined) t.what = cut(b.what);
      if (b.wait !== undefined) {
        t.waiting = !!b.wait;
        if (t.waiting) p.still(t);
      }
      if (b.keepMin) t.keepUntil = now() + Math.min(Number(b.keepMin) || 0, 7 * 24 * 60) * MIN;
      touch();
      return json(200, { ok: true, tab: t.id });
    }
    return json(404, { error: 'not found' });
  } catch (e) {
    log('ui error', e.message);
    if (!res.headersSent) json(e.code || 500, { error: e.message });
  }
});

// ---------- main ----------
// Things that end a connection, not the daemon. Anything else: log and let launchd start a clean one.
const SOFT = /ECONNRESET|EPIPE|ECONNREFUSED|ETIMEDOUT|ENOTCONN|ERR_STREAM|setTypeOfService|terminated|WebSocket/i;
process.on('uncaughtException', e => {
  log('uncaught', e.stack?.split('\n').slice(0, 3).join(' | '));
  if (!SOFT.test(`${e.code} ${e.message}`)) process.exit(1);
});
process.on('unhandledRejection', e => log('unhandled', e?.message));

for (const c of O.profiles) profiles.set(c.name, new Profile({ personMin: O.personMin, ...c }));
for (const p of profiles.values()) if (p.managed) relay(p);
ui.listen(O.uiPort, '127.0.0.1');
ui.on('error', e => {
  log('ui', e.code);
  process.exit(1);
});

let ready = false;
const adopt = async () => {
  for (const p of profiles.values())
    if (!p.cdp && !p.starting && !p.quitting) {
      const v = await p.version();
      if (v) await p.attach(v);
      else if (p.state === 'broken') p.state = 'asleep';
      else if (p.always && ready) p.ensureUp('always');
    }
};
recent.push(...memo.recent.slice(0, 24));
adopt().then(() => {
  for (const p of profiles.values()) if (p.managed && !p.cdp && (p.always || p.lost.length)) p.ensureUp('start');
  ready = true;
  setInterval(remember, 3000);
});
setInterval(adopt, 5000);
setInterval(reap, O.reapEverySec * 1000);
setInterval(windows, O.windowsEverySec * 1000);
// Chrome does not announce every title change, so ask.
setInterval(async () => {
  for (const p of profiles.values())
    if (p.cdp && !p.quitting) {
      const r = await p.cdp.send('Target.getTargets', {}, undefined, 3000);
      for (const i of r.result?.targetInfos || []) if (i.type === 'page' && p.tabs.has(i.targetId)) p.upsert(i);
    }
}, 3000);
setInterval(() => {
  // The site's icon: asked once the page had time to load, three times at most.
  for (const p of profiles.values())
    for (const t of p.tabs.values())
      if (!t.icon && t.iconTry < 3 && t.url.startsWith('http') && now() - Math.max(t.iconAt, t.born) > [2, 6, 20][t.iconTry] * 1000)
        icon(t);
  for (const p of profiles.values())
    for (const t of p.tabs.values())
      if (!t.blank && now() - t.shotAt > (viewers.size ? O.shotEverySec * 1000 : 5 * MIN) * (t.busy || !t.shot ? 1 : 3)) p.still(t);
}, 3000);
let lastPush = 0,
  wasBusy = '';
setInterval(() => {
  const busy = [...profiles.values()].flatMap(p => [...p.tabs.values()].filter(t => t.busy).map(t => t.id)).join();
  if (busy !== wasBusy) {
    wasBusy = busy;
    touch();
  }
  for (const p of profiles.values()) for (const t of p.tabs.values()) if (t.awakeP) p.cast(t);
  if (!viewers.size || (!dirty && now() - lastPush < 15e3)) return;
  dirty = false;
  lastPush = now();
  const s = `data: ${JSON.stringify(state())}\n\n`;
  for (const v of viewers) if (v.writableLength < 1e6) v.write(s);
}, 250);
log('agent-screen up:', [...profiles.values()].map(p => `${p.name}:${p.port}${p.managed ? '>' + p.inner : ' (watch)'}`).join(' '));
