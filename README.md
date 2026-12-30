<div align="center">

<img src="assets/hero.png" alt="emet-browser: Stop letting your AI agent's browser lie to it." width="100%">

<br><br>

<a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-blue?style=flat-square" alt="Apache 2.0"></a>
<a href="https://www.npmjs.com/package/emet-browser"><img src="https://img.shields.io/npm/v/emet-browser?style=flat-square&color=cb3837&logo=npm" alt="npm"></a>
<a href="https://glama.ai/mcp/servers/kobima6813/emet-browser"><img src="https://img.shields.io/badge/Glama-emet--browser-555555?style=flat-square" alt="emet-browser on Glama"></a>
<a href="#miniwob-benchmark"><img src="https://img.shields.io/badge/MiniWoB%2B%2B-60%2F60-10b981?style=flat-square" alt="MiniWoB++ 60/60"></a>
<a href="#miniwob-benchmark"><img src="https://img.shields.io/badge/warm%20median-192ms-10b981?style=flat-square" alt="192ms"></a>
<a href="#miniwob-benchmark"><img src="https://img.shields.io/badge/tokens-4x%20fewer-10b981?style=flat-square" alt="4x fewer tokens"></a>

**[Setup](#5-second-setup)** · **[Lie Test](#run-the-10-second-lie-test-yourself)** · **[20 Traps](#silent-failure-benchmark-20-traps-we-built)** · **[Benchmark](#miniwob-benchmark)** · **[Why switch](#why-developers-switch)** · **[emet-cloud](#emet-cloud-optional)**

</div>

## Your agent clicked Save. Nothing was saved. Its browser said it worked.

A typical browser driver tells your agent `Clicked ✓` as soon as the click lands. Even when the button was dead. Even when the form threw a validation error. Even when the backend returned HTTP 500. Your agent believes it and moves on.

**`emet-browser` checks what happened next.** It verifies actions against the DOM and network. It also [checks saves automatically](#automatic-save-verification) in both engines, including through MCP.

```text
OTHER AGENT BROWSER                     │  emet-browser v1.0
--------------------------------------  │  --------------------------------------
"Clicked: DOM changed."  [dead btn]     │  no_effect
"Clicked: DOM changed."  [bad form]     │  page_reported_error
"Clicked: DOM changed."  [HTTP 500]     │  request_failed
isError: false  ->  agent moves on      │  exit 1  ->  agent knows it failed
```

<sub>Same three traps, run live on a local server. Left: blood-browser 0.1.12, which gave that answer on all three. Right: emet-browser.</sub>

## 5-Second Setup

```sh
npx emet-browser setup claude
```

Not on Claude Code? Swap the last word:

```sh
npx emet-browser setup codex
npx emet-browser setup cursor
npx emet-browser setup windsurf
```

That previews the MCP config. To install it, close your client, add `--write`, then restart the client. For a permanent install, use `npm install -g emet-browser` and then `emet setup claude --write`.

## Run the 10-Second Lie Test Yourself

Don't take our word for it. This starts a local server with three traps and runs emet-browser into each one.

```sh
git clone https://github.com/kobima6813/emet-browser.git && cd emet-browser && npm ci
node examples/silent-failure-demo.js
```

```text
  Case                            emet-browser reported     Result
  Dead button                     no_effect                 caught
  Form rejected by validation     page_reported_error       caught
  Fake save (HTTP 500)            request_failed            caught
  --------------------------------------------------------------------------
  3/3 silent failures caught
```

| The trap | What the page does | blood-browser 0.1.12 | emet-browser |
| --- | --- | --- | --- |
| Dead button | `onclick` does nothing | `isError: false` | **`no_effect`** |
| Rejected form | Shows "Error: invalid email address" | `isError: false` | **`page_reported_error`** |
| Fake save | Shows "Saved!" while the backend returns HTTP 500 | `isError: false` | **`request_failed`** |

The script tests emet-browser and exits 0 when all three are caught. The traps are plain HTML in the same file, so point your current browser at them and compare. Add `--engine light` or `--engine chromium` to pick an engine.

## Automatic save verification

A page can show “Saved” and return HTTP 200 while keeping the old value. For actions such as form submissions, Save or Apply clicks and settings changes, emet checks what a fresh visit shows when it can do so safely. It leaves the working tab in place and never repeats the write to verify it.

Version 1.0.3 also checks a full-page POST that brings back the same editor, an addition that appears in a list or table and a write that targets a different record. It checks the original record even when the app reads and writes through different endpoints. A normal match needs one fresh visit. Only a credible mismatch triggers retries within the five-second automatic budget.

A confirmed mismatch fails the original action. MCP returns `isError: true` with these fields in the compact step.

```json
{ "status": "failed", "code": "write_not_persisted", "persisted": false }
```

If a fresh visit is unsafe or the result is ambiguous, look for `persisted: null` and `persistence_note`. If a read missed the change and time ran out before confirmation, the step also has `suspected_loss: true` and `verified: false`. Check the record or receipt before considering a retry. Full results use `step.persistence.persisted`, `step.persistence.note` and `step.persistence.suspected_loss`. A disabled check adds no persistence fields. A successful check describes what the reader saw at that moment. Emet does not monitor for a later reversal.

| Scope | Opt out |
| --- | --- |
| CLI | Add `--no-persist-check` to `emet run`, `emet workflow run`, `emet serve` or `emet mcp`. |
| Scenario or saved workflow | Set `"persist_check": false` in `options`. |
| Session | Pass `"persist_check": false` to MCP `open` or to `emet serve` in `open` or `set`. |
| One action | Add `"persist": false` to the step or MCP action arguments. |
| Node.js | Pass `{ persist: false }` or `{ persist_check: false }` in the options for `runScenario`, `workflows.run` or `new Session`. |

`--persist-check` still enables checks explicitly. A scenario step can override the run setting with `persist: true` or specify the evidence to require. See [persistence checks and their limits](docs/SESSION-FEATURES.md#checking-persistence).

## Silent-Failure Benchmark: 20 traps we built

We built 20 local pages where a browser action quietly fails: a dead button, a form rejected by validation, a save that shows "Saved!" while the server returns HTTP 500, a checkbox that flips back, and more. Each tool drives the page through its own MCP server, and we score only the reply to the action itself. Under this strict scoring, a trap counts as caught only when that reply reports the failure. We also ran 5 control pages where the action succeeds, to count false alarms.

Measured on 30 December 2026 with emet-browser 1.0.3 in its default MCP mode.

| Tool | Version | Traps caught (strict) | False alarms on controls |
| --- | :---: | :---: | :---: |
| **emet-browser** | 1.0.3 | **20/20** | 0/5 |
| blood-browser | 0.1.12 | 1/20 | 0/5 |
| Playwright MCP | 0.0.88 | 1/20 | 0/5 |

Playwright MCP often puts the page snapshot in a linked file instead of the reply. If the agent takes the extra step of opening that file, the failure text is visible in 10 of the 20 traps. Counting only what appears in the reply itself, it is 3 of 20.

These traps are ours, not an independent benchmark, so we publish all of them with the runner and the scoring rules. Reproduce them from a clean clone:

```sh
git clone https://github.com/kobima6813/emet-browser.git && cd emet-browser && npm ci
cd bench/silent-failures && npm ci --prefix tools
node run.mjs
```

Details, per-trap descriptions and known limitations are in [bench/silent-failures](bench/silent-failures/README.md).

## MiniWoB++ Benchmark

Measured on 30 December 2026 with emet-browser 1.0.3. A deterministic scripted agent ran 60 episodes across 20 tasks and 3 seeds, with no LLM in the loop. All three browsers ran on the same machine in the same session. The warm median for emet-browser and Playwright is the median of three runs; blood-browser was run once. Tokens are estimated as one token per four characters.

| Browser | Passed | Warm median | Tokens per page |
| --- | :---: | :---: | :---: |
| **emet-browser 1.0.3** (`auto`, default) | **60/60 (100%)** | **192 ms** | **~60** |
| Playwright 1.66.1 | 60/60 (58/60 default clicks) | 203 ms | ~61 ARIA / ~881 HTML |
| blood-browser 0.1.12 | 58/60 | 25 ms | ~240 |

- **Perfect score.** 60/60 out of the box. Playwright reaches 60/60 with adapted clicks and 58/60 with default clicks.
- **4x fewer tokens than blood-browser.** About the same as Playwright's ARIA snapshot, and far below raw HTML.
- **Credit where due:** blood-browser is the fastest of the three on raw speed.

## Why Developers Switch

- ✅ **Action verification, built in.** Each step comes back with a verdict like `ok`, `no_effect`, `page_reported_error` or `request_failed`.
- 🔁 **Automatic save verification.** A confirmed mismatch fails the step with `write_not_persisted`.
- 🔍 **`--diff`.** Shows exactly which controls and text an action changed.
- 🔌 **`--cdp`.** Attach to a Chrome you already have running: `emet run scenario.json --cdp 9222`.
- 📼 **`workflow` replay.** Record a run once with `emet workflow save my-job scenario.json --verify`, replay it with `emet workflow run my-job`.
- 🤖 **`emet mcp`.** A built-in MCP server for Claude Code, Codex, Cursor, Windsurf and any other MCP client.
- 🆓 **Yours to run.** Apache 2.0. Local browsing and verification need no account.

## emet-cloud (optional)

**Sending agents onto pages you don't trust?** emet-cloud is an optional hosted page-security check. You can send a page and the action your agent is about to take, and get back `ALLOW`, `REVIEW` or `BLOCK`. MCP can run that check automatically before the agent acts.

<a href="https://emetbrowser.com"><img src="https://img.shields.io/badge/Request%20early%20access-10b981?style=for-the-badge" alt="Request early access"></a>

[Request early access at emetbrowser.com](https://emetbrowser.com).

It's off by default. Nothing is sent unless you configure credentials. Manual checks still need an explicit `emet check`. MCP checks stay off until you opt in.

## Reference

Requires Node.js 22.22.2+ (22.x), 24.15+ (24.x) or 26+. Chrome or Chromium is optional for the light engine. Run `emet doctor` to check your machine, or `emet open https://example.org/ --interactive` to see your first page map. From a checkout, use `node bin/emet` in place of `emet`.

<details>
<summary><b>Reading results</b></summary>

The click in the [offline example](examples/draft.json) changes the text from "Draft" to "Saved". Its compact step includes these fields.

```sh
node bin/emet run examples/draft.json --engine light --diff
```

```json
{
  "action": "click",
  "status": "ok",
  "verified": true,
  "diff": { "added": ["Saved"], "removed": ["Draft"] }
}
```

Read both **status** and **verified**. A failed action can be verified when the page shows a rejection or reverses a change. If the outcome is uncertain, look for a receipt before retrying a write. A successful click can still fall short of the user's goal. Add an `expect` step for the exact result you need. See [scenarios and results](docs/SCENARIO.md).

</details>

<details>
<summary><b>Agent setup and MCP tools</b></summary>

Preview the configuration with `emet setup all`. To register the local stdio server in one command, close the client, run the matching command below and restart it.

| Client | Install |
| --- | --- |
| Claude Code | `emet setup claude --write` |
| Claude Desktop | `emet setup claude-desktop --write` |
| Codex | `emet setup codex --write` |
| Cursor | `emet setup cursor --write` |
| Windsurf | `emet setup windsurf --write` |

Omit `--write` for a preview. Setup uses absolute paths, backs up a changed file and stops on a conflicting entry. Use `--config FILE` to select a single client's custom path. For another client, `emet setup generic` prints a JSON entry. The underlying command is `emet mcp`.

Each MCP process owns one session. Use `open` and `observe` to get a page map, then `click`, `fill`, `select` or `press` with the latest reference. Use `extract` for visible data, `diff` to review the last action and `close` to release the browser. See [SKILL.md](SKILL.md) for agent instructions.

</details>

<details>
<summary><b>Engines and safety</b></summary>

| Mode | When to use it |
| --- | --- |
| `light` | Trusted HTTP and HTML pages. Runs JavaScript in Node with jsdom, handles redirects and maintains a cookie jar. |
| `chromium` | Sites that need browser layout, workers or full browser behavior. Select the executable with `EMET_CHROME` or `--chrome`. |
| `auto` | Default for scenarios. Typically starts light, consults Chromium for layout and can switch engines. An observed write prevents automatic replay. |

The light engine shares the Node process with your application. For unfamiliar pages, use Chromium and an isolated environment. Avoid exposing credentials to page scripts. See [browser and data boundaries](docs/SECURITY.md).

</details>

<details>
<summary><b>Sessions, diffs and workflows</b></summary>

- `emet serve` keeps a session open for JSON-lines commands on stdin and stdout. The session retains cookies across steps. See [session commands](docs/SESSION.md).
- `emet run scenario.json --diff` reports changed controls, text and any save verification result.
- `emet run scenario.json --cdp 9222` opens a tab in an existing debugging session. Supply `--cdp-tab ID` to use a specific tab.
- `emet workflow save my-job scenario.json --verify` records a successful run. Replay it with `emet workflow run my-job`. Inspect saved workflows before sharing. See [recording and replay](docs/SESSION-FEATURES.md).

</details>

<details>
<summary><b>Node.js API</b></summary>

Install the dependency with `npm install emet-browser`. Run Node with `--experimental-vm-modules` for pages that use JavaScript modules.

```js
const { runScenario } = require("emet-browser");

async function readTitle() {
  const result = await runScenario({
    url: "https://example.org/",
    extract: { title: "h1" },
    expect: { title: { not_empty: true } }
  }, { engine: "auto" });
  if (!result.success) throw new Error(result.failure?.message || "No heading");
  return result.result.title;
}
readTitle().then(console.log).catch(console.error);
```

For a long-lived tab, create a `Session` with `LightEngine` or `ChromiumEngine`. The library also exports `compactStep`, `compactResult`, `workflows`, `estimateTokens` and `createCloudClient`.

</details>

<details>
<summary><b>emet-cloud client details</b></summary>

To use a hosted check once you have access, set `EMET_CLOUD_URL` to the service origin and supply `EMET_CLOUD_API_KEY` through your environment, or run `emet cloud enable --url URL` and paste the key on stdin. HTTPS is required outside loopback. An explicit check sends the supplied URL, HTML and optional context. Redact secrets before sending anything.

MCP checks are a separate opt-in. After the four clients already run `emet mcp`, enable checks once for the user account. On a terminal the key is hidden and accepted with Enter. Piped stdin also works.

```sh
npx emet-browser cloud enable --url https://your-emet-cloud-origin
```

```powershell
npx emet-browser cloud enable --url https://your-emet-cloud-origin
```

That writes `~/.emet/cloud.json` with owner-only permissions. Restart Claude Code, Codex, Cursor or Windsurf afterwards. The key is not written into those clients' MCP config. `EMET_CLOUD_MCP=1` plus credentials also enables MCP checks. With no credentials, MCP behavior stays the same as a local-only install.

To skip remote checks for a host you already trust:

```sh
npx emet-browser cloud trust add example.com
```

Adding a host requires an interactive confirmation. Trusting a host skips **all** checks on that host. The allowlist lives in a user-only file beside the credentials. An agent with shell access could still edit that file. A skipped check is reported as `cloud.trusted: true`; REVIEW is never treated as ALLOW.

Pin the user's instruction for MCP checks with `npx emet-browser cloud task "Read the catalog"`. A pinned task wins over `open.task`. If the agent supplies `task`, the first value is locked for the whole MCP session.

```sh
emet check https://example.org/catalog --html catalog.html --task "Read the catalog"
```

Use `--html -` for stdin. If either setting is absent, the client is disabled and a check returns `null`. A CLI exit code of 0 means ALLOW or disabled. REVIEW and BLOCK return 1, invalid usage returns 2 and service failures return 3. Check the decision itself when approval is required.

```js
const { createCloudClient } = require("emet-browser");
const client = createCloudClient(); // or pass { url, apiKey, timeoutMs }
async function mayProceed() {
  const result = await client.check({
    url: "https://example.org/catalog",
    html: "<button>Details</button>",
    task: "Read the catalog",
    action: { type: "click", name: "Details", ref: "@1" }
  });
  return result?.decision === "ALLOW";
}
```

The client sends a JSON `POST /v1/check` with a bearer token. The request is limited to 1 MiB. Only the fields illustrated above are sent. The optional action describes a proposed interaction. Include the control name because references are local to the browser session. A successful response has a `decision` of `ALLOW`, `REVIEW` or `BLOCK`, a summary and an array of reason objects.

```json
{
  "decision": "REVIEW",
  "summary": "Review the action before proceeding.",
  "reasons": [{ "code": "review_requested", "message": "Confirm the selected control." }]
}
```

The default timeout is ten seconds. Redirects, non-200 status codes and invalid responses reject the promise. The application decides how to act on a result.

When MCP checks are enabled, `open` sends `action.type` `open`. `observe` and `extract` omit `action` and reuse a page-level verdict only while the content returned to the agent was covered by the checked snapshot. Clocks and simple counters are ignored as trivial churn. `click`, `fill` and `select` send a supported control action. Select names follow the page map and do not include option text. If two controls share a label, the snapshot for that check keeps the target's real name and form context and disambiguates the other duplicates. `press` maps Enter or Space to `click` or `submit`.

The snapshot drops script and style bodies, stylesheet links and comments, and keeps `data-*` attributes, inline styles and classes. SVG geometry is dropped, but SVG text, titles, descriptions, aria labels and foreignObject text stay in the snapshot. Noscript, template, iframe `srcdoc`, object and canvas fallback, meta content and option values are also kept when the agent can read them. Larger pages are split on element boundaries with about 32 KB of overlap and checked one chunk at a time, up to six chunks. Checking stops at the first result that is not ALLOW. Unchanged chunks are reused on a later check. If content still remains, the tool fails closed.

Expected credits on an ordinary page: `open` usually costs 1, `observe` and `extract` cost 0 when the returned content was already covered, and a click, fill, select or activating press usually costs 1. A post-action re-check runs only when the result exposes new content. A large article can cost one credit per chunk.

Risky actions always get a control check. If a control still cannot be checked, MCP fails closed for form submission, cross-site targets, sensitive wording and unknown targets. A page-level fallback is used only for a clearly low-risk same-site navigation link, and the result is marked `cloud.action_verified: false`. Some ordinary controls may still be stopped. A pinned task can also stop a page whose content conflicts with that instruction.

Only `ALLOW` lets the tool continue. `BLOCK` stops it and returns the summary and reasons. Other `REVIEW` results also stop it. Missing credentials, HTTP 401, 402, 413, 429, 5xx, timeouts and invalid responses fail closed the same way. A 429 reply includes `Retry-After` when the service sends it. The default service limit is 60 checks per minute per key. Each completed check costs one credit. A stopped page stays loaded until the next `open` or `close`.

</details>

<details>
<summary><b>Development</b></summary>

```sh
npm ci
npm test
npm run test:all
npm run check:public
```

Set `EMET_CHROME` to a Chromium executable to include both engines in the save verification fixtures during `npm run test:all`. The extended suite runs local fixtures and a mock Chrome DevTools transport, then checks the release inventory and the output of `npm pack --dry-run`. The check requires an exact match for the approved paths and SHA-256 hashes in `scripts/release.sha256`. After reviewing an intentional change, update the corresponding entry with its new digest and its `npm` or `repo` destination. Keep generated files outside the checkout.

</details>

## License

[Apache License 2.0](LICENSE) · [NOTICE](NOTICE) · Copyright 2026 Yackov Mozgori (K2N Labs).

<div align="center">
<br>
<b>If your agent has ever "successfully" done nothing, give emet-browser a ⭐</b>
</div>
