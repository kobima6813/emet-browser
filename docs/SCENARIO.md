# Scenario files and the result JSON

`emet run <scenario.json>` reads one scenario and prints one JSON object.
Exit code: `0` success, `1` the scenario failed (honestly reported), `2` bad usage, `3` internal error.

```
emet run scenario.json [--engine auto|light|chromium] [--out FILE] [--compact]
                       [--var NAME=VALUE]... [--no-map] [--keep-html] [--confirm-failures never|auto|always]
emet run -             # scenario on stdin
```

`{{NAME}}` in a scenario is replaced from `--var NAME=VALUE`, then from the environment.

## 1. Scenario

```json
{
  "name": "shop-search-price",
  "url": "http://127.0.0.1:8765/shop/",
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
| `hover`, `focus` | `target` | performed (hover has no CSS `:hover` effect in the light engine) |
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
| `effect_timeout_ms` | 1500 | browser engine: how long to wait for a timer the page has pending before a click counts as dead |
| `busy_timeout_ms` | 6000 | how long to wait for the outcome while the page shows that it is working ("Processing…", a spinner) and has work scheduled. Virtual time in the light engine |

### Action outcomes in 0.4.0

* A page reporting active maintenance or a service outage can fail with `error_page` even on
  HTTP 200. The page state has `kind: "error"` and `reason: "service_unavailable"`. This can also
  happen when a script replaces the current view. Upcoming maintenance, explanatory articles and
  confirmations mentioning a secondary outage have separate checks.
* A button, link, key press or form that unexpectedly takes the user to sign-in fails with
  `login_required`. This includes a script going straight to the sign-in URL and a login screen
  rendered in place. Opening a login form deliberately and signing out remain possible.
  Use `allow_login_redirect: true` on a step that should open a login page. This does not suppress
  a separate error such as an incorrect password.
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
  disabled and read-only controls. Cross-origin frames remain opaque.
* `safe_to_replay` tracks writes made while loading or waiting as well as writes during actions.
  A write prevents automatic replay, even when `confirm_failures` is `always`. As in previous
  versions, the replay policy assumes GET, HEAD and OPTIONS are safe on the site.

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
are particularly difficult. Use `expect` to verify a specific receipt. See [local checks](../ROUND4.he.md).

### Covered elements (0.2.0)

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

### Engine modes

* `light`: the built-in engine (Node + jsdom). Fast and small. No layout, no Web Workers, no canvas drawing.
* `chromium`: a local Chrome / Chromium driven over its debugging pipe. Full browser.
* `auto` (default): light first. The scenario is run again in Chromium when
  * the light engine reports that it could not render the page faithfully, or
  * the light run failed in a way that could be the engine's fault (element not found, click without effect, wait
    that never ended, value not accepted, …).
  A failure the server or the page spelled out (HTTP error, block page, login redirect, validation message,
  disabled control) is the same in any engine and is not run twice.
  The second run happens **only if the first one sent no state-changing request** (anything other than GET /
  HEAD / OPTIONS), so a form is never submitted twice. When it is skipped for that reason the result says so in
  `warnings`.

## 2. Result

```jsonc
{
  "tool": "emet", "version": "0.4.0", "scenario": "shop-search-price",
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
  "safe_to_replay": true           // false once a state-changing request was sent
}
```

`map_tokens_est` / `html_tokens_est` are estimates (see `src/tokens.js`; measured error in
`bench/results/token-estimate.json`). Memory is what the process itself reports; the benchmark harness measures
memory from outside instead.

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
  `option_not_found`, `ambiguous_target`, `stale_reference`, `frame_input_unsupported`, …
* `failed`: performed, and the page or server answered with a failure. Codes: `http_error`, `error_page`,
  `blocked_page`, `login_required`, `workflow_regressed`, `consent_wall`, `validation_blocked`, `page_reported_error`,
  `request_failed`, `handler_error`, `value_rejected`, `state_not_changed`, `timeout`, `expectation_failed`,
  `empty_page`, `blocked_navigation`, …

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
* hidden content is left out; content in shadow roots (open and closed) and same-origin frames is included
