# agent-screen

AI agents drive real Chrome on your Mac. agent-screen puts one door in front of all those Chromes and shows on one screen
which tabs have live work, which ones wait for you, and closes the rest.

![The wall: four tabs with live work, one of them waits for a person](docs/wall.png)

*Demo data. On your Mac these are live pictures of the real tabs.*

## What it fixes

- **A pile of Chromes that never quit.** Each profile starts by itself when a script connects (about half a second) and
  quits after ten minutes without work. Logins stay, session cookies included.
- **Hundreds of forgotten tabs.** Blank, duplicate and abandoned tabs close themselves. Tabs that wait for you, tabs with
  unsent text and pinned tabs stay.
- **Windows that jump in front of you.** `Page.bringToFront`, `Target.activateTarget` and new tabs no longer move windows.
  The tab an agent works in still renders and takes the mouse as if it were in front, through CDP focus emulation. A mouse
  drag in a covered tab took 10 s without that and 33 ms with it.
- **No idea what agents are doing.** The wall shows every working tab with who drives it, what for, and the last action.
  When an agent needs a login or a code, its tab turns amber with an Open button.

Your scripts change nothing: they connect to the same `http://127.0.0.1:9222` as before.

On the Mac mini it was written for (seven profiles), 73 Chrome processes became 20 and memory at rest went from 2.6 GB to 1.5 GB.

## Install

Needs macOS 14 or newer, Google Chrome, Node 22 or newer (`brew install node`) and the Xcode command line tools
(`xcode-select --install`). No npm packages, no sudo, no Accessibility or Screen Recording permission.

```sh
git clone https://github.com/vokaplok/agent-screen
cd agent-screen
./install.sh
```

This gives you two empty profiles on ports 9222 and 9223, the service, the Agents app and the `agent-screen` command in
`~/.local/bin` (add that folder to your `PATH`). To log in somewhere, click a profile at the bottom of the wall: its Chrome comes to the front.

Change the profiles in `~/.local/share/agent-screen/config.json` and run `./install.sh` again. `./uninstall.sh` removes
everything except your Chrome profiles and that file.

## Connect your agents

Anything that speaks the Chrome DevTools Protocol to a running browser:

```js
// Playwright
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222', {
  headers: { 'x-agent': encodeURIComponent('invoice bot | Downloads the December invoices') },
});
const page = await browser.contexts()[0].newPage();
```

```sh
npx chrome-devtools-mcp --browserUrl http://127.0.0.1:9222      # Chrome DevTools MCP
npx @playwright/mcp --cdp-endpoint http://127.0.0.1:9222        # Playwright MCP
```

The `x-agent` header is optional: `who | what for`. Without it the wall shows the script's file name.

From another machine, tunnel the port: `ssh -L 9222:127.0.0.1:9222 your-mac`. The wall opens the same way with
`-L 18790:127.0.0.1:18790`; keep that port number, the wall refuses any other address.

On the Mac, agents can also talk to the wall from the shell. Put these lines in your agent's instructions:

```sh
agent-screen say  9222 "invoice bot" "Downloads the December invoices"   # label the newest tab
agent-screen wait 9222 "invoice bot" "Needs the code from your phone"    # the tab turns amber and stays open
agent-screen done 9222                                                   # stop waiting
agent-screen keep 9222 240                                               # do not close this tab for 240 minutes
agent-screen list                                                        # what is open now
```

The same over HTTP: [docs/api.md](docs/api.md).

## When a tab closes

| Tab | Closes after |
|---|---|
| blank | 2 minutes |
| same address as a newer tab, no work in it | 10 minutes |
| no agent works in it | 60 minutes |
| no commands, but a script is still connected to it | 3 hours |
| you opened it yourself | 72 hours |
| waits for you | 72 hours |
| has text typed into it that was not sent | one more day (2 hours if only an agent was there) |
| plays video or audio | one more hour, again and again |
| pinned | never |

A page you are looking at right now is never touched. Closed tabs stay in "Recently closed" with a Reopen button.

## Settings

`config.json`, all times are yours to change:

```json
{
  "lang": "en",
  "tabIdleMin": 60,
  "quitIdleMin": 10,
  "labels": { "invoices.mjs": "Invoice bot" },
  "quick": { "Invoice bot": 10 },
  "profiles": [
    { "name": "work", "title": "Work", "note": "Mail and docs", "port": 9222, "userDataDir": "~/.agent-screen/work" }
  ]
}
```

| Key | Meaning |
|---|---|
| `lang` | `en` or `uk` |
| `uiPort` | port of the wall, 18790 |
| `appName`, `prefix` | name of the app, `Agents`, and the start of the launchd labels, `io.github.vokaplok` |
| `tabIdleMin`, `blankMin`, `duplicateMin`, `waitMaxHours`, `humanHours` | the table above |
| `quitIdleMin` | minutes without tabs and scripts before a Chrome quits, 10 |
| `labels` | part of a script's file name → the name on the wall |
| `quick` | name on the wall → minutes, for jobs that open their own tab every time |

| Profile key | Meaning |
|---|---|
| `name`, `title`, `note` | id (a-z, 0-9, -), the name on the wall, a hint |
| `port` | where scripts connect. The real Chrome listens on `port` + 10000, or on `inner` |
| `userDataDir` | folder of this Chrome profile. It cannot be Chrome's default folder: Chrome refuses remote debugging there |
| `args` | extra Chrome flags |
| `always` | `true`: this Chrome never quits |
| `tabIdleMin`, `quitIdleMin` | own times for this profile |
| `agent` | name for scripts that come through an SSH tunnel and do not introduce themselves |
| `main` | `true`: this is also your everyday Chrome. A click on Chrome in the Dock then always leads here |
| `managed` | `false`: only show a Chrome that something else starts. It is not hidden and not quit, but its idle tabs still close, after 6 hours |
| `label` | this Chrome already runs as your own LaunchAgent with this label, see below |

**You already have a profile folder.** Quit that Chrome and put its folder into `userDataDir`. Keep the flags you started it
with, in `args`.

**You already have a LaunchAgent.** Use `label` instead of `userDataDir`, install, then run
`node ~/.local/share/agent-screen/switch.mjs <name>`. It moves the job to the inner port, compares the cookies before and
after, puts back what got lost, and keeps the original job file in `~/agent-screen-backup`. `uninstall.sh` moves it back.

## How it works

```
your script ──► 127.0.0.1:9222  agent-screen ──► 127.0.0.1:19222  Chrome (started by launchd, hidden)
                                     │
                                     └─► http://127.0.0.1:18790  the wall, in the Agents app or any browser
```

`agentscreen.mjs` is one file without dependencies. It passes CDP traffic through and rewrites only the commands that would
move windows. "Work" means commands such as navigate, click, type or read, so a client that only connects does not make every
tab look busy. The window app comes forward when nobody has touched the Mac for three minutes or when somebody connects over
Screen Sharing, and never takes the keyboard. It stays back during full-screen video and calls.

## Good to know

- **There is no password on a CDP port**, with or without agent-screen: every program on your Mac can drive these Chromes.
  Everything listens on 127.0.0.1 only. Do not forward the ports to a network.
- The wall shows pictures of signed-in pages. They live in memory, are served only to the wall itself, and are never written to
  disk. `memory.json` (mode 600) keeps addresses and titles of open tabs so that waiting tabs survive a restart. The log has
  host names and script names, no page text.
- The service makes one kind of outside request: it downloads site icons. There is no telemetry.
- If something on your Mac starts its own Chrome on the same port, tell it to attach only. For OpenClaw that is
  `browser.attachOnly: true`.
- Chrome 158 and newer encrypts the cookies of a custom profile folder with a new key. Adding or removing
  `--disable-features=KeychainKeyProviderUserDataDirProtection` on an existing profile makes Chrome drop all its cookies.
- When a page opens a popup, Chrome puts itself in front. agent-screen hides it again within about half a second, so you may
  see a flash.
- macOS may show an "App Running in Background" banner after the first start. It comes once per app.
- Tested on one Mac mini (Apple silicon, macOS 27, Chrome 159, Node 22) with Playwright, Puppeteer, Chrome DevTools MCP,
  Playwright MCP, OpenClaw and raw CDP. macOS 14 to 26 should work and is not tested. Only Google Chrome, only macOS.

## Tests

```sh
test/canary.sh                              # on the Mac: focus, tab rules, restarts, on a separate empty profile
npm install && npx playwright install chromium
node test/layout.mjs                        # the wall: seven states, two languages, phone to 4K
node test/soak.mjs                          # the wall under load
```

## License

[MIT](LICENSE)
