// Writes the launchd job files for install.sh and prints what changed, one "kind label" per line.   node jobs.mjs [--app <path>] [--chromes]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const HOME = os.homedir(),
  DIR = path.dirname(fileURLToPath(import.meta.url)),
  AGENTS = path.join(HOME, 'Library/LaunchAgents');
const conf = JSON.parse(fs.readFileSync(process.env.AGENTSCREEN_CONFIG || path.join(DIR, 'config.json'), 'utf8'));
const prefix = conf.prefix || 'io.github.vokaplok',
  app = process.argv[process.argv.indexOf('--app') + 1];
const CHROME = conf.chromePath || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const fail = m => {
  console.error(m);
  process.exit(1);
};

const names = new Set(),
  ports = new Set([conf.uiPort || 18790]);
for (const p of conf.profiles || fail('config.json has no "profiles"')) {
  if (!/^[a-z0-9-]+$/.test(p.name || '')) fail(`profile name "${p.name}": use a-z, 0-9 and -`);
  if (names.has(p.name)) fail(`two profiles are called ${p.name}`);
  names.add(p.name);
  for (const n of p.managed === false ? [p.port] : [p.port, p.inner ?? p.port + 10000]) {
    if (!Number.isInteger(n) || n < 1024 || n > 65535)
      fail(`${p.name}: port ${n} is not usable (the inner port is port + 10000, or "inner")`);
    if (ports.has(n)) fail(`${p.name}: port ${n} is taken by another line of config.json`);
    ports.add(n);
  }
  if (p.managed !== false && !p.label && !p.userDataDir)
    fail(`${p.name}: needs "userDataDir" (a folder for this Chrome) or "label" (your own LaunchAgent, see README)`);
}

function write(kind, label, job) {
  const file = path.join(AGENTS, `${label}.plist`);
  const want = { Label: label, ...job };
  const plutil = (to, from, input) => execFileSync('/usr/bin/plutil', ['-convert', to, '-o', '-', from], { input, encoding: 'utf8' });
  const same = fs.existsSync(file) && isDeepStrictEqual(JSON.parse(plutil('json', file)), want);
  if (!same) fs.writeFileSync(file, plutil('xml1', '-', JSON.stringify(want)));
  console.log(kind, label, same ? 'same' : 'changed');
}
const logs = path.join(HOME, 'Library/Logs/agent-screen.out');
fs.mkdirSync(AGENTS, { recursive: true });
for (const p of conf.profiles)
  if (p.managed !== false && !p.label) {
    const dir = p.userDataDir.replace(/^~(?=\/)/, HOME);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    write('chrome', `${prefix}.agent-screen.chrome.${p.name}`, {
      RunAtLoad: false,
      ProcessType: 'Interactive',
      ProgramArguments: [
        CHROME,
        `--user-data-dir=${dir}`,
        `--remote-debugging-port=${p.inner ?? p.port + 10000}`,
        // No window at the start, because it would take the focus; the last session comes back, and with it the session cookies.
        '--no-startup-window',
        '--restore-last-session',
        '--hide-crash-restore-bubble',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--disable-background-timer-throttling',
        '--window-size=1280,900',
        ...(p.args || []),
      ],
    });
  }
if (process.argv.includes('--chromes')) process.exit(0);
write('daemon', `${prefix}.agent-screen`, {
  RunAtLoad: true,
  KeepAlive: true,
  ThrottleInterval: 5,
  ProcessType: 'Interactive',
  WorkingDirectory: DIR,
  ProgramArguments: [process.env.NODE_BIN || process.execPath, path.join(DIR, 'agentscreen.mjs')],
  StandardOutPath: logs,
  StandardErrorPath: logs,
});
if (process.argv.includes('--app'))
  write('app', `${prefix}.agent-screen-wall`, {
    RunAtLoad: true,
    KeepAlive: { SuccessfulExit: false },
    ThrottleInterval: 10,
    ProcessType: 'Interactive',
    ProgramArguments: [path.join(app, 'Contents/MacOS/Agents')],
    StandardErrorPath: path.join(HOME, 'Library/Logs/agent-screen-wall.err'),
  });
