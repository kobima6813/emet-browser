# Scenario files and the result JSON

`emet run <scenario.json>` reads one scenario and prints one JSON object.
Exit code: `0` success, `1` the scenario failed (honestly reported), `2` bad usage, `3` internal error.

```
emet run scenario.json [--engine auto|light|chromium] [--out FILE] [--compact]
                       [--var NAME=VALUE]... [--no-map] [--keep-html] [--confirm-failures never|auto|always]
                       [--no-persist-check | --persist-check]
emet run -             # scenario on stdin
```

`{{NAME}}` in a scenario is replaced from `--var NAME=VALUE`, then from the environment.

## 1. Scenario

```json
{
  "name": "shop-search-price",
  "url": "https://shop.example.org/",
  "options": { "step_timeout_ms": 5000 },
  "steps": [
    { "fill": { "target": { "label": "Search products" }, "value": "kettle" } },
    { "press": "Enter" },
    { "click": { "role": "link", "name": "Copper Kettle 1.5L" } }
  ],
  "extract": { "price": "#price" },
  "expect": { "price": "$64.00" }
}
```

Every part except one of `url` / `steps` is optional. A scenario may be only a URL plus `extract`.

### Initial engine selection

When the first interaction is a click on a search launcher identified by its accessible name, text or label,
`auto` can start in Chromium before visiting the page. This applies across sites. Prior reads such as
`snapshot` are allowed. A search submitted after typing follows the usual engine-selection rules.
The result includes `engine.selection_reason` when Chromium was selected up front. A failure after startup
is final for that engine. Only a failed browser startup permits a fresh light run on this path.

Explicit engine choices, JavaScript-disabled scenarios, `confirm_failures: "never"`, the restricted light
stage of `emet-safe`, and interactive sessions keep their normal behavior. In light mode an older
timer chain cannot by itself delay a stable new control. Action timers and actual pending writes remain
part of verification.

### Steps

Long form `{"action": "click", "target": ...}` or shorthand `{"click": ...}`.

| action | fields | counts as done when |
|---|---|---|
| `goto` | `url` | a page loaded and it is a real page (not an error page, block page, login redirect) |
| `click`, `dblclick`, `rightclick` | `target` | something observable changed: navigation, content, a control's state, a dialog, a request the page sent, a download |
| `fill` | `target`, `value` | the field holds the value afterwards |
| `type` | `target`, `value` | same, typed key by key |
| `clear` | `target` | the field is empty |
| `select` | `target`, `value` (option text or value) | that option is selected afterwards |
| `check`, `uncheck` | `target` | the box is in that state afterwards |
| `press` | `key` (`Enter`, `Escape`, `Tab`, `ArrowDown`, …), optional `target` | something observable changed |
| `hover` | `target` | performed (hover has no CSS `:hover` effect in the light engine) |
| `focus` | `target` | the target took focus, even if its handler immediately moved focus away |
| `scroll` | `to`: `"bottom"` / `"top"`, or `target` | performed |
| `submit` | `target` (a form or a field in it) | the form was submitted and the answer is not an error |
| `wait` | `{"text": "…"}`, `{"target": …}`, `{"gone": "…"}`, `{"url_contains": "…"}`, `{"url_matches": "regex"}`, or `{"ms": 500}` | the condition became true before the timeout |
| `back`, `forward`, `reload` | | a page loaded |
| `dismiss_consent` | optional `allow_accept: true` | the consent layer is gone. Chooses "reject" / "only necessary"; accepts only if you allow it |
| `extract` | `query` (see below) | every non-optional field was found |
| `expect` | `that` (same keys as the top-level `expect`) | all conditions hold |
| `snapshot` | | always (records the page map at that point) |

Step modifiers: `optional: true` (a failure does not stop the scenario), `allow_no_effect: true`
(a click that changes nothing is accepted), `timeout_ms`, `strict: true` (fail when the target matches more than
one element), `force: true` (act on a hidden element).

Options on a single step:

| Option | Default | Meaning |
|---|---|---|
| `allow_page_errors` | false | do not fail the step when the page answers with an error message (see "What the page says" below) |
| `allow_login_redirect` | false | accept an expected sign-in destination on `goto` or an element action |
| `effect_timeout_ms` | 2300 | Chromium observation window for scheduled action effects, including reversals. It can finish early when no relevant work is scheduled |
| `settle_timeout_ms` | 8000 | Real-time cap on a single wait for the action to become quiet |
| `busy_timeout_ms` | 6000 | how long to wait for the outcome while the page shows that it is working ("Processing…", a spinner) and has work scheduled. Virtual time in the light engine |
| `persist` | inherit | `false` skips save verification for this step. Use `true` to request a check or an object to specify evidence. |

### Save verification

Both engines automatically check save-like actions, including form submissions, settings changes and Save, Apply or Update buttons. Emet can check a POST that returns to the editor, a new list or table row, or a field on the original record. It reads the page independently without reloading the working tab or repeating the write. A mismatch must persist through the confirmation window before it fails the step. Automatic verification has a five-second budget. A shorter step timeout can leave the result inconclusive.

To opt out, set `"options": {"persist_check": false}` in the scenario or pass `--no-persist-check` to `emet run` or `emet workflow run`. The CLI setting overrides the scenario. `--persist-check` still enables checks explicitly. A step's `persist` takes precedence over both.

For example, this step asks emet to find specific text on a fresh visit and treats an inconclusive read as a failure.

```json
{ "click": "#apply", "persist": { "text": "Weekly digest", "required": true } }
```

Read `step.persistence.persisted` for the result. A match gives `true`, a confirmed mismatch gives `false`, and an unsafe or inconclusive comparison gives `null` with an explanation in `step.persistence.note`. With `--diff`, use `step.persisted` and `step.persistence_note`. If the check times out after a mismatch, `step.verified` becomes false and `step.persistence.suspected_loss` is true (`step.suspected_loss` with `--diff`). A disabled check adds no persistence fields. See [save verification](SESSION-FEATURES.md#checking-persistence) for details and limits.

### Action outcomes

A clock that was already running can tick during a click. The map and extraction results show its current
reading, but a tick alone cannot confirm the click. The light engine advances virtual time for work scheduled
by the action. Use an explicit `wait` to follow a timer that was started earlier.

The usual `success`, `failure`, `steps` and `result` fields stay in place. A verified failure means emet saw evidence of rejection or reversal. For an unresolved action, the step has `status: "failed"`, `verified: false` and a reason. A required failed step makes `success` false. An explicit `optional` step keeps its usual semantics.

| Reason | Evidence |
|---|---|
| `request_failed` | A failed request or a 2xx write reply that reports failure in its JSON envelope. Inspect `signals.request_errors` and `effect.requests` when present. |
| `write_not_persisted` | The action appeared to succeed, but a fresh read confirmed the expected change was missing. |
| `persistence_unverified` | A required persistence check could not establish the outcome. |
| `optimistic_rollback` | A confirmation disappeared and the same region returned to an earlier state, an unsaved status reappeared, or a separate value changed during a write and reverted. `signals.rollback` gives the confirmation and the restored text or a description of the field reversal. |
| `page_reported_error` | The page explicitly refused the action. The message takes precedence over a generic timeout or unfinished request. Pending requests can still appear in `signals.pending_requests`. |
| `outcome_unverified` | An action timed out, a new busy indicator remained, an action request was unfinished or a declared JSON write reply could not be inspected. Look for `signals.still_busy`, `signals.pending_requests` or `signals.unchecked_responses`. Check for a receipt before retrying. |
| `frame_inaccessible` | The engine cannot reach the embedded control or the browser prevented the operation. The reason message gives the available detail. |

The JSON check covers writes through fetch, XHR and document submissions. It inspects up to 256 KiB of a response, including JSON returned as ordinary text when parseable. Top-level `ok: false`, `success: false`, a nonempty `error` and nonempty GraphQL `errors` arrays (including partial results) are negative evidence. Empty errors and nested data fields can be legitimate. The network evidence records the indicator without copying JSON values. An unreadable, malformed or oversized declared JSON body leaves verification incomplete. HTTP 204 and 205 need no body. When a successful response ends with zero bytes, emet can check persistence even if the response labels itself as JSON. The empty body by itself gives no persistence verdict.

Chromium can defer the completion event when a page leaves a `Cache-Control: no-store` fetch body unread. For eligible writes, emet reads a bounded copy so the browser can report completion. The page can still read its own response. HTTP 200 alone cannot confirm a partial or stalled transfer.

During the action observation window, emet checks whether a value changed and returned to its original state while a confirmation came and went. It samples up to 48 visible editors alongside DOM mutations, excluding passwords. It reports a field reversal without copying the intermediate value into the rollback evidence. A disappearing confirmation by itself does not establish a reversal.

A POST can be a read or filter. A negative `status` such as `"failed"` counts as a rejection when it stands alone or appears only with diagnostic fields such as a message, code or null result. With a record or collection, it can describe the returned data. For example, `{"status":"failed","jobs":[]}` is a valid filter response. Adding `"ok":false` still fails that request.

A top-level `"status":"error"` indicates a rejection even with partial values such as `{"status":"error","items":[1,2]}`. An explicit success flag or an identified domain record can disambiguate the status. A collection of identified records without a diagnostic message can also describe a valid filter result. Explicit error fields and false success flags still take priority.

For `open` or `goto`, emet checks that the destination loaded and inspects its content. A document with readable text or controls can open with a warning when background activity outlasts the idle wait. A loading-only screen, a stalled main navigation, an empty document or a block page still fails. Opening a page verifies access to it. It makes no claim about completion of incidental requests. Writes during load still prevent automatic replay, and explicit JSON rejections still count.

In Chromium, a first quiet interval can occur before a scheduled render. On a direct open, emet watches an initial loading screen or an empty scripted application for further DOM updates within the available navigation and settling budgets. This wait does not restart when the page changes. If a slow application provides its own readiness signal, use a `wait` or `expect` on that element.

A Chromium network failure such as a redirect loop, DNS failure or refused connection produces
`page.state.kind: "error"`. The state includes the cause. Browser-generated error documents have an empty map.

When the main document is complete and rendered but an asset delays the window's load event, Chromium can return the page with a warning after `settle_timeout_ms` from `DOMContentLoaded`. The remaining resources can continue loading in the background. The navigation deadline still applies.

Element actions, including those that navigate, retain strict verification. A request already in flight when the action starts is outside its observation window. An unfinished action request still prevents success, even after it ages out of the idle wait.

On a continuously changing page, a click can be verified before the whole document goes quiet. For a search button, emet looks for a newly visible search editor. For a launcher with `aria-controls`, it checks the named region for a newly visible interactive control. The same control must be usable on successive observations and in the final check. Hidden, disabled, inert or read-only fields do not qualify. The check does not click, type into or focus the new control.

For example, `{"click":{"role":"button","name":"חיפוש"}}` can yield `status: "ok"` and `verified: true` with `settle.settled: false` and a warning while a news ticker updates. If `effect.control_ref` is `67`, look for `@67` in the page map. The result verifies that the control opened. To check a later search result, use a separate expectation.

An in-page action can succeed with a warning when a recognized background request stalls or fails. Emet checks the request method, resource type and endpoint path along with the observed effect of the action.

* A click can reveal a field or open a dialog while an event collector awaits a reply. This includes visibility events, batch logs and trace uploads. A search field may replace its launcher without increasing the total control count. A logging request alone cannot verify the click.
* If a fetch or XHR POST to a recognized event collector or internal metrics route fails before receiving a response or answers HTTP 404, emet looks for independent evidence of the intended UI effect. A newly usable control, a dialog opening, a toggle changing state or the expected text in the live editor can qualify. A launcher must reveal its associated control. Text churn alone cannot confirm the action. Other HTTP errors, interrupted responses, explicit cancellations, redirected writes and form submissions do not qualify for this exception. Other failed action requests still fail the step.
* During `fill` and `type` in a search or autocomplete field, a suggestion GET such as `/search/title` can remain open. Emet reads the live editor after the page updates and checks the full expected value, including any prefix preserved by `type`. This verifies the text entry only. To require specific suggestions, add a `wait` or `expect` step for those results. A click, Enter key or GET redirected from a write does not qualify for this typing rule.

Chromium checks short timers scheduled on focus and first input before sending the next key. If the page replaces the search field, typing continues in a compatible editor. An ambiguous replacement or a missing part of the requested value can still produce `value_rejected`.

The step records requests in `effect.requests` and identifies pending or failed background calls in `signals.background_requests`. A warning preserves the transport error. Unknown pending action requests, an unfinished write response body or a new persistent spinner still prevent success. Any write, including telemetry, prevents automatic replay.

Busy checks compare visible indicators before and after an action. Existing spinners and old background requests alone do not count against a new click. A disappearing success toast alone does not establish rollback. The observation window is finite. Use a specific `expect` on a receipt or saved value when possible.

Chromium maps accessible frames, including nested cross-origin and sandboxed frames, with distinct `@N` references. Use normal targets and extraction queries. In `auto` mode a safe run can switch to Chromium to obtain the map or reach an embedded target. If a prior write prevents replay, start the workflow in Chromium. Frame restrictions on scripts and form submissions still apply.

### Existing action checks

* A page reporting active maintenance or a service outage can fail with `error_page` even on
  HTTP 200. The page state has `kind: "error"` and `reason: "service_unavailable"`. This can also
  happen when a script replaces the current view. Upcoming maintenance, explanatory articles and
  confirmations mentioning a secondary outage have separate checks.
* A button, link, key press or form that unexpectedly takes the user to sign-in fails with
  `login_required`. This includes a script going straight to the sign-in URL and a login screen
  rendered in place. Opening a login form deliberately and signing out remain possible.
  Use `allow_login_redirect: true` on a step that should open a login page. This does not suppress
  a separate error such as an incorrect password.
* The same holds for a write the page makes in the background. A fetch or XMLHttpRequest with a
  state-changing method that is redirected to a sign-in address, or answered with a sign-in form, a
  client-rendered sign-in page or a notice that the session has ended (HTTP 200, `text/html`), fails with
  `login_required`, whatever the page wrote into its own status line meanwhile; `signals.sign_in_response` names
  the request. A reply is a sign-in page when it has a password field or says it is one, *and* that is all it
  is: it calls itself a sign-in page, comes from a sign-in address, or says little besides the form. An empty
  answer, JSON, a fragment of HTML that confirms the write, and a redirect to a record or to an ordinary page are
  good answers. The step option above and controls that sign in or out on purpose are exempt, as before.
* A forward or submit action that sends a form to an earlier step fails with `workflow_regressed`.
  The check uses visible progress indicators and prior panels in the same origin. Intentional
  navigation back, editing and explicit resets are excluded. Use an `expect` for the actual
  receipt when the application has no visible step information.
* `fill` and `type` can follow a compatible replacement in the same document or shadow root.
  `effect.input_ref` holds the new numeric reference when the editor changes. A transfer must finish
  with the entire requested value. An ambiguous editor or an incomplete transfer fails with
  `value_rejected`. The original action is never restarted to repair a transfer.
* Native text input in a readable child frame returns `frame_input_unsupported` in light mode.
  Auto mode can switch to Chromium before sending input. The light engine still checks hidden,
  disabled and read-only controls. Cross-origin and sandboxed frames are opaque to the light engine.
* `safe_to_replay` tracks writes made while loading or waiting as well as writes during actions.
  A detected save can prevent automatic replay even when no network write was observed. A persistence failure is final even when `confirm_failures` is `always`. Automatic replay assumes GET, HEAD and OPTIONS are safe on the site.

### What the page says after an action

A step that changed the page is not yet a success. After every action emet looks at the text that was written
or shown and fails the step with `page_reported_error` when the page answers with an error or a refusal:

* the page uses an error signal such as red text or a red box, an error class or id
  (`error`, `danger`, `invalid`, `fail`, `warn`…), `role="alert"`, `aria-live="assertive"`, a sign such as ❌ or ⚠;
* or the words are those of a failure or refusal ("declined", "expired", "could not", "not available",
  "sold out", "נכשל", "פג תוקף"…) and nothing in the answer says that the action was done;
* a short reply to a submission or action can be in a new document, even at the same URL. The checker
  compares it with visible text on the previous page. It also checks for unmet prerequisites, time
  windows, depleted resources, insufficient quantities and explicit reversals in English and Hebrew.
  A numeric table entry such as `−7 pts` or `-2.4%` can carry negative styling without failing the step.
  Validation signals and actual error messages still count.
* the text can be new content, a dialog, a toast that goes away again, the caption of the control, the value
  of a read-only field, the label of an icon, content of a frame or of a shadow tree.

Not treated as an error: a control that is there to show content ("Show error log", "Order status", a tab, a
disclosure), an answer that says the action was done ("Message sent. It cannot be edited later."), a control
whose own verb sounds negative ("Decline invitation" → "Invitation declined"), one of several new entries in a
list, a larger block of new content, text the scenario typed itself. Those cases are listed in
`signals.possible_page_errors`, and the step carries a warning that says why.

The rules can miss unfamiliar wording. Long pages, ambiguous instructions and multiple outcomes
are particularly difficult. Use `expect` to verify a specific receipt.

### Covered elements

The browser engine asks the layout which element is under the click. The light engine has no layout. It works
out from the style sheets whether a positioned layer can lie over the element:

* certain (a layer over the whole window, an open modal dialog): the step fails with `obscured`;
* cannot be ruled out without layout: in `auto` mode the browser is asked for a layout check of the page as it
  is now. Nothing is replayed, no request of the page is sent again; the step records
  `layout_check: { verdict, by, ms }`. With `--engine light`, or when no browser is installed, the element is
  not clicked and the step is `blocked` with `not_verifiable_without_layout` and `verified: false`.

### Targets

| form | meaning |
|---|---|
| `{"role": "button", "name": "Save"}` | by role and accessible name (the form the page map shows) |
| `{"label": "Email"}` | form field by its label |
| `{"text": "Read more"}` | by visible text |
| `{"placeholder": "Search"}`, `{"testid": "x"}`, `{"id": "x"}` | by attribute |
| `{"css": "#main .btn"}` or a bare CSS string | CSS selector |
| `"xpath=//button[2]"` | XPath |
| `"@12"` or `{"ref": 12}` | a reference from the page map of the current page |
| `"text=Read more"`, `"label=Email"` | string shorthands |

Modifiers inside a target: `nth` (0-based), `within` (another target that must contain it), `exact: true`.

### Extraction queries

`extract` maps a result name to a query. A bare string is a CSS selector.

| query | returns |
|---|---|
| `{"css": ".price"}` | text of the first match. Add `"attr": "href"`, `"all": true`, `"count": true`, `"nth": 2`, or `"fields": {...}` for a list of objects |
| `{"xpath": "//h2"}` | text of the first match |
| `{"table": "Invoices", "where": {"Status": "Paid"}, "column": "Amount"}` | table cells by caption / heading and header names. `"first": true` for one row, `"columns": [...]` to pick columns |
| `{"label": "Order total"}` | the value shown next to a label (definition lists, table rows, "Label: value" text) |
| `{"field": {"label": "Email"}}` | current value of a form control |
| `{"regex": "Order #(\\d+)", "group": 1}` | a match in the page text. `"all": true` for every match |
| `{"links": true}`, `{"meta": "description"}`, `{"jsonld": true}` | links, meta tags, JSON-LD |
| `{"title": true}`, `{"url": true}`, `{"page_text": true}` | page title, URL, the page map as text |

Any query takes `"within": <target>` and `"optional": true`.

One table cell (`where` and `column` that select a single row) is returned as its text; with `"all": true`, or
when several rows match, as a list. An element that is in the page but hidden gives
`{"found": false, "reason": "not_visible", "hidden": N}`: the run goes on and the result carries a warning.
`"required": true` in the query makes that a failure; an `expect` on the value fails with a message that says so.

### Expectations

`expect` checks extracted values and the final page. A bare value means "equals".
Value conditions: `equals`, `contains`, `not_contains`, `matches` (regex), `not_empty`, `gt`, `gte`, `lt`, `lte`,
`length`, `min_length`, `max_length`, `one_of`.
Page conditions: `url_contains`, `url_matches`, `title_contains`, `text`, `no_text`, `target`, `no_target`.

### Options

| option | default | meaning |
|---|---|---|
| `engine` | `auto` | `light`, `chromium`, or `auto` (see below) |
| `confirm_failures` | `auto` | `never`, `auto`, `always`: double-check a failure of the light engine in Chromium |
| `step_timeout_ms` | 15000 | time limit for one step |
| `load_budget_ms` | 3000 in light, remaining settling time in Chromium | virtual timer budget during light loads, or maximum time to observe a delayed initial render in Chromium |
| `action_budget_ms` | 2300 | action timer window, virtual time in light and real time in Chromium |
| `settle_timeout_ms` | 8000 | real-time limit per settling pass |
| `busy_timeout_ms` | 6000 | extra wait for work associated with a new busy indicator |
| `long_request_ms` | 4000 | age after which a request may stop holding open the idle wait. Unfinished action requests still block success |
| `nav_timeout_ms` | 30000 | time limit for the answer to a navigation |
| `timeout_ms` | 120000 | time limit for the whole scenario |
| `map` | `full` | `full`, `interactive` (controls only), `none` |
| `max_map_chars` | no limit | cut the final page map (the result says `truncated: true`) |
| `javascript` | true | run page scripts |
| `dialogs` | `accept` | `accept` or `dismiss` for alert / confirm / prompt (each one is reported) |
| `block_trackers` | true | skip well-known analytics / ad hosts |
| `allow_consent_wall` | false | do not fail when the final page shows only a consent screen |
| `allow_file` | false | allow `file:` URLs in `goto` |
| `continue_on_failure` | false | run the remaining steps after a failed step |
| `user_agent`, `viewport`, `proxy` | | overrides |
| `output` | full | `diff`: every step with what changed on the page and the verdict on the action, no page map |
| `diff_lines` | 24 | lines per list in the diff output |
| `persist_check` | automatic | check saves when safe. Set to `false` to opt out |
| `persist_required` | false | fail the step with `persistence_unverified` if a persistence check is inconclusive |
| `require_verified` | false | stop at a step whose effect could not be verified (`step_not_verified`); a workflow replay sets it |
| `cdp`, `cdp_tab`, `cdp_allow_remote` | | work in a browser that is already running |

See [diffs, persistence, attached tabs and replay](SESSION-FEATURES.md).

### Engine modes

* `light`: the built-in engine (Node + jsdom). Fast and small. No layout, no Web Workers, no canvas drawing.
* `chromium`: a local Chrome / Chromium driven over its debugging pipe. Full browser.
* `auto` (default): light first. The scenario is run again in Chromium when
  * the light engine reports that it could not render the page faithfully,
  * the site returns a block page or browser challenge (`blocked_page`), or
  * the light run failed in a way that could be the engine's fault (element not found, click without effect, wait
    that never ended, value not accepted, …).

  Other HTTP errors, login redirects, validation messages and disabled controls normally keep their original verdict.
  Use `confirm_failures: "never"` to disable automatic replay.
  The second run happens **only if the first one sent no state-changing request** (anything other than GET /
  HEAD / OPTIONS), so a form is never submitted twice. When it is skipped for that reason the result says so in
  `warnings`.

## 2. Result

```jsonc
{
  "tool": "emet", "version": "1.0.3", "scenario": "shop-search-price",
  "success": true,                 // every step done, extraction found, expectations hold, final page is a real page
  "failure": null,                 // or { "step": 2, "action": "click", "status": "no_effect", "code": "...", "message": "..." }
  "result": { "price": "$64.00" }, // extracted values by name
  "extraction": { "price": { "found": true, "value": "$64.00", "count": 1 } },
  "expectations": { "pass": true, "failures": [] },
  "steps": [ /* one record per step, see below */ ],
  "page": {
    "url": "…", "title": "…", "http_status": 200,
    "state": { "kind": "ok", "http_status": 200 },   // ok | blocked | error | consent_wall | login_page | empty
    "map": "…",                    // the page map for the agent (text)
    "interactive": 12,             // number of controls in the map
    "truncated": false,
    "size": { "map_bytes": 1345, "map_tokens_est": 395, "html_bytes": 4110, "html_tokens_est": 1040, "token_reduction_vs_html": 0.62 }
  },
  "engine": {
    "used": "light",               // the engine that produced this result
    "mode": "auto",
    "escalated": null,             // or { "from": "light", "reason": "...", "same_outcome": true, "light_failure": {...}, "light_ms": 480 }
    "fidelity": { "level": "ok", "issues": [] }   // light engine's own report: ok | suspect | broken
  },
  "timing": {
    "total_ms": 424,               // engine start to result, including a first light attempt
    "startup_ms": 22,              // from process start until the run began
    "steps_ms": 193,
    "process_ms": 446,             // everything since the process started
    "light_attempt_ms": 0          // present when the scenario was run again in Chromium
  },
  "memory": { "rss_mb": 118, "heap_used_mb": 49, "peak_rss_mb": 121 },   // with Chromium: browser_pss_mb, browser_peak_pss_mb, controller_rss_mb, processes
  "network": { "requests": 9, "bytes": 48211, "blocked": 0 },
  "warnings": [],
  "safe_to_replay": true           // false after a detected save or a state-changing request
}
```


Token counts are estimates. Memory values come from the running processes.

### Step records

```jsonc
{
  "index": 1, "action": "fill",
  "status": "ok",                  // ok | no_effect | blocked | failed
  "verified": true,                // the outcome was established by observing the page, not assumed
  "reason": null,                  // or { "code": "no_observable_effect", "message": "…" }
  "target": { "label": "Search products" },
  "resolved": { "ref": 1, "role": "searchbox", "name": "Search products", "matched": 1 },
  "effect": {
    "summary": "value is now \"kettle\"; content changed (+1/−1 lines)",
    "content": { "added_lines": 1, "removed_lines": 1, "added": ["…"], "removed": ["…"] },   // changed lines of the page map
    "target": { "changed": ["value"], "before": { "value": "" }, "after": { "value": "kettle" } },
    "value": "kettle",
    "navigation": null,            // or { "url": "…", "status": 200, "via": "link" | "form" | "script" | "goto" }
    "requests": [],                // requests the page sent because of this step: { "method", "url", "status" }
    "download": null               // or { "filename", "contentType", "bytes", "url" }
  },
  "settle": { "ms": 5, "settled": true },
  "page_state": { "kind": "ok", "http_status": 200 },   // after a navigation
  "ms": 55
}
```

Only the parts of `effect` that apply are present. Dialogs (alert / confirm / prompt) opened by a step are
listed in `effect.dialogs` with their text and the answer given.

Statuses:

* `ok`: the action was performed **and** its effect was observed.
* `no_effect`: performed, and nothing observable changed.
* `blocked`: could not be performed. Codes: `not_found`, `not_visible`, `disabled`, `obscured`, `read_only`,
  `option_not_found`, `ambiguous_target`, `stale_reference`, `frame_input_unsupported`, `frame_inaccessible`, …
* `failed`: the action failed or the outcome could not be verified. Codes: `http_error`, `error_page`,
  `blocked_page`, `login_required`, `workflow_regressed`, `consent_wall`, `validation_blocked`, `page_reported_error`,
  `request_failed`, `optimistic_rollback`, `outcome_unverified`, `handler_error`, `value_rejected`, `state_not_changed`, `timeout`, `expectation_failed`,
  `empty_page`, `blocked_navigation`, …; `write_not_persisted`, `persistence_unverified`, `workflow_drift`, `step_not_verified`,
  `browser_not_attached` (see [SESSION-FEATURES.md](SESSION-FEATURES.md)).

## 3. The page map

A compact text view of what a user could read and do. Every control has a reference `@N` that can be used as a
target in the next step.

```
[nav "Primary"]
[Docs](@2) [Shop](@3)
[main]
# Checkout
[form "Shipping"]
@7 textbox "Full name" = "" (required)
@8 combobox "Shipping" = "Standard" [Standard | Express (next day)]
@9 checkbox "I accept the terms of sale" [ ]
{@10 button "Place order" (disabled)}
[/form]
[table "Invoices" 3 rows]
| Number | Status | Amount |
| INV-0091 | Paid | $120.00 |
```

* links: `[text](@N → hint)`; controls: `@N role "name" = "value" (states)`; select options in `[A | B | C]`
* headings `#`, landmarks `[nav "x"]` `[main]`, dialogs `[dialog "x" modal] … [/dialog]`, frames `[frame "x"] … [/frame]`
* hidden content is left out; content in shadow roots (open and closed) and accessible frames is included
