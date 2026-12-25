# HTTP API

Everything is on `http://127.0.0.1:18790` (`uiPort`). JSON in and out, errors are `{"error": "text"}` with a 4xx or 5xx code.
Every POST needs the header `x-wall: 1`, so a web page cannot send it from another site.

## Tell the wall what you do

```sh
curl -X POST -H 'x-wall: 1' http://127.0.0.1:18790/api/say \
  -d '{"port": 9222, "who": "invoice bot", "what": "Needs the code from your phone", "wait": true}'
```

| Field | Meaning |
|---|---|
| `port` or `profile` | which Chrome |
| `targetId` | which tab. Without it: the tab with the latest work |
| `who`, `what` | name and purpose, 140 characters each |
| `wait` | `true`: the tab waits for a person. `false`, or the next click, key or navigation from a script, ends that |
| `keepMin` | do not close the tab for this many minutes, a week at most |

Before the first tab exists, `say` is remembered for a minute and goes to the next new tab. A script can also send
`x-agent: who | what` (URL-encoded) with its CDP connection or with `PUT /json/new`.

`GET /json/version` with the header `x-agentscreen-probe: 1` on a CDP port answers 503 while that Chrome sleeps, instead of
waking it. Use it in health checks.

## Read the state

| Request | Answer |
|---|---|
| `GET /api/state` | the state below, once |
| `GET /api/stream` | server-sent events, each one a full state: on change, at most 4 a second, and every 15 s |
| `GET /shot/<tab id>` | latest picture of the tab, JPEG |
| `GET /icon/<tab id>` | site icon |

```js
{
  now,                       // clock of the service, ms. Count ages from it
  active:  [Tab],            // a script did something here in the last 3 minutes
  waiting: [Tab],            // waits for a person
  idle:    [Tab],            // open, no work
  profiles: [{ name, title, note, port, state, tabs, sleepsAt, managed }],   // state: asleep, starting, awake, broken
  recent:  [{ id, profile, title, url, host, who, what, startedAt, endedAt, reason, shot, icon }]   // last 24. reason: done, idle, blank, duplicate, person
}
Tab = { id, profile, title, url, host, who, what, action, since, lastAt, shot, icon, closesAt, pinned }
```

`action` is ready to show, in the language of the config: "Clicking", "Reading the page". `shot` gets a new `?v=` with every
new picture. `closesAt` is null when the tab does not close by itself.

## Do something

| Request | Effect |
|---|---|
| `POST /api/tab/<id>/open` | bring the real tab to the front, for a person |
| `POST /api/tab/<id>/close` | close it |
| `POST /api/tab/<id>/pin`, `/unpin` | never close it by itself, and back |
| `POST /api/recent/<id>/reopen` | open that address again in the same profile |
| `POST /api/profile/<name>/open` | start the profile if it sleeps and show its window |
| `POST /api/profile/<name>/sleep` | quit that Chrome now. 409 while an agent works or a tab waits |
