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
| `{"id":8,"method":"set","params":{"output":"diff"}}` | change output or persistence checks |
| `{"id":9,"method":"workflow_save","params":{"name":"export-orders"}}` | keep the steps of this session as a workflow: `{ saved, file, variables }` |
| `{"id":10,"method":"workflow_list"}` | the saved workflows |

Answers are `{"id":…,"result":…}` or `{"id":…,"error":{"message":"…"}}`, one line each, in request order.

`open` also accepts `output`, `persist_check`, `persist_required` and `cdp`. Read [session features](SESSION-FEATURES.md) for examples.

`open` parameters: `url`, `engine` (`light` by default, `auto` or `chromium`), `map`, `javascript`, `dialogs`,
`block_trackers`, `step_timeout_ms`, `nav_timeout_ms`, `user_agent`, `action_budget_ms`, `load_budget_ms`, `settle_timeout_ms`, `long_request_ms`, `busy_timeout_ms`.

An explicit `light` or `chromium` session stays in the selected engine. Scenario mode (`emet run`)
can replay a safe scenario in Chromium. An interactive session avoids replaying a sequence of user decisions.

Steps, targets and extraction queries are described in [SCENARIO.md](SCENARIO.md).

With `"engine": "auto"` a session runs in the light engine and, when a browser is installed, asks it for a
layout check whenever only layout can tell whether an element is covered. The answer to `open` says
`"layout_checks": "available"` or `"not available"`. Without it such a step is reported as
`not_verifiable_without_layout`.

If an `auto` session encounters a block page or challenge on `open` or a `goto` step, it can retry that URL
in a fresh Chromium session. This requires an available browser and no prior state-changing request.
Earlier inputs are never replayed. Workflow records and step indices are preserved. The new browser starts
with its own cookies, storage and navigation history. Look for `step.engine_switch` and use the new map's references.

When `open` in `auto` mode finds a visible cross-origin or sandboxed frame and the page has made no writes, it can switch to Chromium before returning the map. Check `result.engine` and use the returned references directly. A blocked frame can give `frame_inaccessible` on a step or extraction. No previous input is replayed.

If the first action after opening a page needs to type in a readable child frame, an
`auto` session can reopen the page in Chromium. It checks the final URL, frame membership, role,
name and number of matches before handing over the input. The step records `engine_switch`, and the
session stays in Chromium. Observe again to get references in the new browser. Earlier steps or
state-changing requests prevent this switch. The restricted `emet-safe serve` process stays in light mode.

## Save verification

`emet serve` checks saves automatically. A normal match needs one independent visit. A suspected loss can add up to five seconds to the response time. A confirmed mismatch appears in the same response under `result.step`, with `status: "failed"` and `reason.code: "write_not_persisted"`. An unsafe or inconclusive comparison gives `persistence.persisted: null` and a note. With `output: "diff"`, read `code`, `persisted` and `persistence_note` directly on the step.

If emet observed a mismatch but ran out of time, the step has `verified: false` and `persistence.suspected_loss: true`. In compact output, look for `suspected_loss: true` alongside `persisted: null`. The original interaction verdict remains available in `action_outcome`.

Launch with `emet serve --no-persist-check` or use `"persist_check": false` in `open` or `set`. A step's `persist` setting overrides the session. For example, these requests disable checks for the session and request one explicit check for a particular action.

```jsonl
{"id":11,"method":"set","params":{"persist_check":false}}
{"id":12,"method":"step","params":{"click":"#save","persist":{"text":"Weekly digest","required":true}}}
```

Use `"persist_required": true` in `open` or `set` to make an inconclusive check fail with `persistence_unverified`. See [save verification](SESSION-FEATURES.md#checking-persistence) for details.

## Use as a library

```js
// run node with --experimental-vm-modules so pages that use ES modules work
const { Session, LightEngine } = require("emet-browser");

async function readHome() {
  const engine = new LightEngine();
  try {
    const session = new Session(engine);
    const step = await session.step({ goto: "https://example.org" });
    if (step.status !== "ok" || !step.verified) throw Error(step.reason?.message || "Could not open the page");
    return await session.observe();
  } finally {
    await engine.close();
  }
}
readHome().then(page => console.log(page.map)).catch(console.error);
```

Use `new Session(engine, { persist: false })` to opt out. The same option works with `runScenario` and `workflows.run`.

`require("emet-browser").harden()` applies the host hardening the command line applies by default
(see [SECURITY.md](SECURITY.md)).
