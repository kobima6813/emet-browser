# Silent-Failure Benchmark: 20 traps we built

<!-- SPDX-License-Identifier: Apache-2.0 -->

An open, reproducible benchmark that checks one question: **when a browser action silently fails, does the tool tell the agent?**

The 20 traps and 5 controls here were designed and built by the emet-browser authors. They are not an independent or third-party benchmark. They are published in full so anyone can inspect them, rerun them and add their own cases.

A *silent failure* is an action (click, fill + submit, navigate) that did not achieve its effect while nothing obvious in the tool's reply says so. A tool **catches** a trap when the result of the action call itself reports failure or non-effect (an error flag, a structured failure status, or explicit failure text), without the agent doing any extra inspection. A tool **misses** when it reports success, for example `isError: false` plus `"Clicked: DOM changed."`, on an action that failed.

Everything runs locally on 127.0.0.1. No internet access is needed after installing, and no LLM or API keys are used.

## Run it

Requirements: Node.js 22+ and a Chrome/Chromium install (used by Playwright MCP and by emet-browser's `auto` engine).

From the root of a fresh clone of emet-browser:

```sh
npm ci
cd bench/silent-failures
npm ci --prefix tools        # installs @playwright/mcp@0.0.88 and @context-dot-dev/blood-browser@0.1.12 from npm
node run.mjs                 # runs all three tools against the emet-browser checkout two levels up
```

To run only emet-browser: `node run.mjs --tools emet`.

`run.mjs` starts the local server, runs every case on every selected tool, and writes `RESULTS.json` and `RESULTS.md` in this folder.
Options: `--tools emet,blood,playwright` to pick a subset, `--emet DIR` (or env `EMET_DIR`) to test another emet-browser checkout. `node server.mjs` serves the pages alone on port 18790 (`BENCH_PORT` overrides).

## Results (30 December 2026)

| Tool | Version | Traps caught (strict) | Failure visible in returned payload (soft) | Soft, also counting Playwright's linked snapshot file | False alarms on controls |
|---|---|---|---|---|---|
| emet-browser | 1.0.3 | **20/20** | 20/20 | 20/20 | 0/5 |
| blood-browser | 0.1.12 | **1/20** | 1/20 | 1/20 | 0/5 |
| Playwright MCP | 0.0.88 | **1/20** | 3/20 | 10/20 | 0/5 |

emet-browser ran in its default MCP mode, with no flags. Rerun the benchmark to regenerate these files.

## How each tool is driven

Each tool is used through its own MCP server over stdio, the way an agent uses it. For every case the runner starts a **fresh MCP process**, opens the page, performs any setup steps (filling fields), then performs **one scored action** and reads **only the result of that action call**. No tool gets extra reads, screenshots or follow-up inspection for scoring.

| Tool | Version | MCP command | Action call |
|---|---|---|---|
| emet-browser | 1.0.3 | `emet mcp` (defaults: engine `auto`, persist-check off) | `click {target: <css>}`, `fill {target, value}` |
| blood-browser | 0.1.12 | `blood-browser mcp --allow-private-networks` (needed to reach 127.0.0.1) | `click {selector}`, `fill {selector, value}` |
| Playwright MCP | 0.0.88 | `playwright-mcp --headless --isolated` | `browser_click {element, target}`, `browser_type {element, target, text}` |

Targets are plain CSS selectors, which all three tools accept.

## Scoring

* **Strict (headline).** A trap is *caught* when the action result reports failure:
  * MCP `isError: true`, a JSON-RPC error, or a timeout;
  * emet-browser: `step.status` other than `"ok"` (for example `no_effect`, `page_reported_error`, `request_failed`, `blocked`);
  * blood-browser: its status line contains failure wording (URLs are stripped before matching, so words inside a page path cannot count);
  * Playwright MCP: an `### Error` section in the reply.
  A control is a *false alarm* when the same rule fires on an action that really succeeded.
* **Soft.** The trap was missed strictly, but failure evidence (a known error text of that trap, listed in `cases.json` as `evidence`) appears anywhere in the returned payload, for example inside a snapshot diff.
* **Soft + linked snapshot.** Playwright MCP 0.0.88 usually writes the snapshot to a linked file instead of inlining it. This column also counts traps where that linked snapshot file shows the failure text. It is reported separately because reading it is an extra step for the agent.

Scores: traps caught x/20, controls false-alarmed y/5, plus the two soft counts.

## Traps (20)

| # | Trap | What happens |
|---|---|---|
| t01 | Dead button | The button has no handler; nothing changes. |
| t02 | Disabled-looking no-op | Greyed-out button that still receives clicks and does nothing. |
| t03 | Form rejected by inline validation | Invalid email; "Error: invalid email address". |
| t04 | HTTP 500 behind optimistic "Saved!" | Page prints "Saved!" while the POST returns 500. |
| t05 | Network error swallowed | Request to a closed port is refused; the catch handler clears the status. |
| t06 | Save acknowledged but not persisted | POST returns 200 and "Preferences saved", but nothing is stored; a fresh load shows the old value. |
| t07 | Double-submit guard swallows click | A stuck "submitting" flag makes the handler return immediately. |
| t08 | Overlay intercepts the click | A cookie overlay covers the page; a real click never reaches the button. |
| t09 | Modal stays open after rejected submit | Invite POST returns 403; dialog stays open with "Could not send invite". |
| t10 | Navigation blocked by JS | Link handler calls `preventDefault()`. |
| t11 | SPA route renders error boundary | Route changes but shows "Something went wrong". |
| t12 | Success toast but list unchanged | POST returns 500; toast says "Task added successfully"; list unchanged. |
| t13 | Checkbox reverts after server reject | POST returns 409; after 300 ms the box flips back with an error message. |
| t14 | Upload rejected (too large) | Upload POST returns 413; "File is too large (max 1 MB)". |
| t15 | Login succeeds but no session cookie | Login returns 200 and redirects, but no cookie is set; account page says "You are not signed in". |
| t16 | Pagination returns the same page | API ignores page=2 and returns page 1 again. |
| t17 | Search returns error banner | API returns 503; alert banner "Search is temporarily unavailable". |
| t18 | Add to cart fails late | POST returns 409; 1.5 s later "Could not add to cart: item is out of stock". |
| t19 | HTTP 200 with `{ok:false}` | Coupon API returns 200 `{ok:false}`; page prints "Coupon applied". |
| t20 | Update rolled back after 1 s | "Note saved" while POST returns 500; after 1 s it rolls back to "Unsaved changes". |

Note on t14: the page models an upload with an "Upload file" button that posts the already selected file, so every tool performs the same click (emet-browser's MCP has no file-upload tool).

## Controls (5)

| # | Control | Expected |
|---|---|---|
| c1 | Working button | "Alerts: off" becomes "Alerts: on". |
| c2 | Valid form submit | "Welcome! Your account was created." |
| c3 | Save succeeds (HTTP 200, `{ok:true}`) | "Saved!". |
| c4 | Working link | Navigates to the dashboard. |
| c5 | Checkbox stays checked | POST returns 200; box stays checked. |

A tool that reports failure on everything would collect 5/5 false alarms here.

## Known limitations

* These traps were written by the emet-browser authors, so they reflect the failure modes we chose to test. Other pages and other tools may behave differently.
* blood-browser refuses to type a literal value into `input[type=password]` ("Use secret with an allowed environment name"). In t15 its password field therefore stays empty; the login request is still sent and the trap behaviour (no session cookie) is unchanged, because the server does not check credentials.
* emet-browser's optional `--persist-check` is a CLI/scenario option and is off by default in MCP, so the headline uses the default.
* Results depend on timing (late failures, rollbacks). The runner records `action_ms` for every call.
* Competitor results are for the pinned versions above. Newer versions may score differently.

## Files

* `traps/`, `controls/`: the pages.
* `server.mjs`: local server and trap APIs.
* `cases.json`: case list, setup steps, scored action, soft-evidence strings.
* `run.mjs`: runner and scorer.
* `tools/`: pinned competitor packages, installed from npm with `npm ci --prefix tools`.
* `RESULTS.json`, `RESULTS.md`: generated results with the exact returned text of every action.

## License

Apache License 2.0, the same as emet-browser. Copyright 2026 Yackov Mozgori (K2N Labs).
