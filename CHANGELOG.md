# Changelog

## 0.4.0

The CLI, scenario format, result fields, library entry points and runtime dependencies are unchanged.

* An active maintenance or service outage page can fail the action with `error_page` on HTTP 200.
  The same check covers a script that replaces the view in place.
* A table cell or numeric row can use error colours and negative CSS classes for data.
  Explicit validation, alerts and actual refusal text keep their meaning.
* The action checker compares short responses after navigation with the previous page, even across a
  POST to the same URL. New English and Hebrew rules cover unmet conditions, quantity shortfalls,
  time windows and reversals. The six historical misses now have mandatory regression checks.
* Three suites extend `npm test`. The existing test part numbers are stable. In `npm run test:all`,
  parts 22–24 cover these cases locally and parts 25–27 exercise Chromium.

## 0.3.0

The existing CLI, JSON scenarios and library entry points are unchanged. No runtime dependencies were added.

* Unexpected sign-in after an action, including redirects from forms and in-place login screens,
  fails with `login_required`. Explicit sign-in, sign-out and `allow_login_redirect` are supported.
* `workflow_regressed` identifies backward progress and previously seen panels after forward actions.
  The session keeps up to 16 panel fingerprints without typed values.
* Both engines follow a compatible replacement search editor during typing and check its final value.
  A blocked or ambiguous transfer cannot pass as a partial transformation.
* The light network stack lets jsdom apply cookies before a redirected request, even when the redirect
  body is still streaming. The same ordering applies to synchronous XHR, including cookie removal.
* Auto mode can hand frame input to Chromium before dispatch. The replay guard now includes loading,
  waiting, interrupted actions and requests that have left the diagnostic log.
* Five new suites run with `npm test`. The original 12 part numbers of `npm run test:all` are unchanged.
  Parts 13–17 cover the new local checks, and 18–21 exercise the browser paths.

## 0.2.0

The run interface is the one of 0.1.0: the same commands, the same scenario files, the same result fields.
Everything below is added behaviour, new fields and new step options.

### Security

* **A page could read local files with a synchronous request.** In the light engine a synchronous
  `XMLHttpRequest` ran in a helper thread that knew none of emet's rules: `file:` addresses were answered, and
  the request was sent without the page's cookies, user agent, proxy or block list. Synchronous requests now run
  in emet's own helper under the same rules as every other request, are written to the request log, and wait a
  bounded time (10 s to start, 45 s in all). Only `http:`, `https:` and `data:` are answered.
* **A cross-site JSON `POST` was sent without asking the other site first** (synchronous and asynchronous
  `XMLHttpRequest`). A content type that is not a simple form type now gets the preflight a browser sends.
* In the restricted launcher (`emet-safe`) the light stage cannot start helper threads, so a page that needs a
  synchronous request is reported as not fit for the light engine and runs in the browser stage.
* `test/security.test.js` has 11 synchronous probes next to the asynchronous ones: 37 checks.

### Reports of success that were wrong

* **A click whose answer is an error or a refusal** ("Payment declined", "This coupon has expired") was
  reported as a success because the page changed. After every action emet now looks at what the page wrote or
  showed and fails the step with `page_reported_error` when it is an error:
  * marked by the page, whatever the words: red text or a red box, an error class or id, `role="alert"`,
    `aria-live="assertive"`, a sign such as ❌ or ⚠;
  * or worded as a failure or refusal (English and Hebrew), when nothing in the answer says that the action was
    done;
  * also when the text is delivered through a dialog, a toast that goes away again, the caption of the
    control, the value of a read-only field, an icon label, a frame or a shadow tree;
  * also when the page first shows that it is working ("Processing…", a spinner) and the outcome comes later:
    emet waits for work the action itself scheduled (up to 6 s, fast-forwarded in the light engine).
  Text that only mentions a problem word and is not treated as an error is listed in
  `signals.possible_page_errors`, with the reason. `allow_page_errors: true` on a step switches the check off.
* **A click on an element under another layer** was reported as a success by the light engine, which has no
  layout. The light engine now works out from the style sheets whether a layer can lie over the element.
  A certain cover fails the step (`obscured`). When only layout can tell, auto mode asks the browser for a
  layout check of the page as it is (no replay; `layout_check` in the step) and goes by its answer. Without a
  browser the step is not performed and is reported as `not_verifiable_without_layout`, `verified: false`.
* **A redirect to a sign-in page at the opening address** was only a warning in the light engine. Both
  engines now stop with `login_required` under the same rule (HTTP, `<meta refresh>` and script redirects).
  `allow_login_redirect: true` on a step accepts the redirect.

### Smaller things

* Extracting one table cell (`where` + `column`, one row) gives the text, not a list with one entry.
* Extracting an element that is in the page but hidden gives `{found:false, reason:"not_visible"}` and a
  warning. It does not fail the run or the steps that succeeded. `required: true` makes it a failure; an
  `expect` on it fails with a precise message.
* A failure of the light engine that is certain (a missing element on a page without scripts, a control that
  cannot react, a certain cover, a rejected value, a missing option) is not checked again in the browser:
  `failure.certain`, `engine.confirmation: "not_needed"`.
* A reordered list or table counts as a change (`effect.content.reordered`).
* The browser engine waits up to 1.5 s for a timer the page itself has pending before it calls a click dead,
  and for timers the action started before it judges the outcome.
* A page's late error (a request of a closed page that is refused) no longer ends a process that uses emet
  as a library.

### New in the result

`steps[].layout_check`, `steps[].waited_while_busy_ms`, `steps[].signals.page_messages`,
`signals.possible_page_errors`, `signals.still_busy`, `failure.certain`, `engine.confirmation`,
`engine.layout_checks`. New step options: `allow_page_errors`, `allow_login_redirect`, `effect_timeout_ms`,
`busy_timeout_ms`; `required` in an extraction.

### Tests

`npm test` runs five parts without a browser, `npm run test:all` twelve. New: `test/rules.test.js` (112 cases,
each checked against real layout in the browser engine), `test/reactions.test.js` (379 wordings, 31 page
structures, 23 markings). The scenario set has 134 scenarios (75 of 0.1.0 unchanged, 59 new).

### Known limits

See the section on limits in `RESULTS.md` (in Hebrew).
