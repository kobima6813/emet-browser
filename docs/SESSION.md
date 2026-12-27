# Session mode: `emet serve`

One browsing session for an agent that decides step by step. JSON lines on stdin and stdout.

```
emet serve
```

| request | answer |
|---|---|
| `{"id":1,"method":"open","params":{"url":"https://example.org","engine":"light"}}` | `{ engine, step, page, fidelity }` |
| `{"id":2,"method":"step","params":{"click":"@4"}}` | `{ step, url }` — the same verified step record as in a scenario result |
| `{"id":3,"method":"observe","params":{"map":"interactive"}}` | `{ url, title, state, map, interactive, size }` |
| `{"id":4,"method":"extract","params":{"price":{"css":".price"}}}` | `{ price: { found, value, count } }` |
| `{"id":5,"method":"state"}` | page state: `ok`, `blocked`, `error`, `consent_wall`, `login_page`, `empty` |
| `{"id":6,"method":"audit"}` | the light engine's fidelity report |
| `{"id":7,"method":"close"}` | `{ closed: true }` |

Answers are `{"id":…,"result":…}` or `{"id":…,"error":{"message":"…"}}`, one line each, in request order.

`open` parameters: `url`, `engine` (`light` default, or `chromium`), `map`, `javascript`, `dialogs`,
`block_trackers`, `step_timeout_ms`, `nav_timeout_ms`, `user_agent`.

An explicit `light` or `chromium` session stays in the selected engine. Scenario mode (`emet run`)
can replay a safe scenario in Chromium. Interactive mode has a narrower policy because a caller can
make decisions between steps.

Steps, targets and extraction queries are described in [SCENARIO.md](SCENARIO.md).

With `"engine": "auto"` a session runs in the light engine and, when a browser is installed, asks it for a
layout check whenever only layout can tell whether an element is covered. The answer to `open` says
`"layout_checks": "available"` or `"not available"`. Without it such a step is reported as
`not_verifiable_without_layout`.

Since 0.3.0, if the first action after opening a page needs to type in a readable child frame, an
`auto` session can reopen the page in Chromium. It checks the final URL, frame membership, role,
name and number of matches before handing over the input. The step records `engine_switch`, and the
session stays in Chromium. Observe again to get references in the new browser. Earlier steps or
state-changing requests prevent this switch. The restricted `emet-safe serve` process stays in light mode.

## Use as a library

```js
// run node with --experimental-vm-modules so pages that use ES modules work
const { runScenario, Session, LightEngine } = require("emet-browser");

const result = await runScenario({ url: "https://example.org", extract: { h: "h1" } });

const engine = new LightEngine();
const session = new Session(engine);
await session.step({ goto: "https://example.org" });
const page = await session.observe({});       // page.map
await session.step({ click: "@1" });
await engine.close();
```

`require("emet-browser").harden()` applies the host hardening the command line applies by default
(see [SECURITY.md](SECURITY.md)).
