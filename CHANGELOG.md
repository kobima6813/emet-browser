# Changelog

## Unreleased

- Add opt-in MCP cloud checks. `emet cloud enable` stores credentials in a user-only file so Claude Code, Codex, Cursor and Windsurf can keep using `emet mcp` without writing the key into shared config.
- Check the current page before MCP tools act or return page data. ALLOW proceeds. BLOCK, REVIEW and service failures stop the tool and are not treated as ALLOW.
- Redact password, hidden and similar field values, avoid re-checking an unchanged snapshot, and truncate pages that would exceed 1 MiB.
- Keep the API key out of page processes, child browsers, logs, tool output and scenario interpolation.
- Match the live check contract: page-only reads, supported control actions, unique snapshot names, press mapped to click or submit, and a page-level fallback when a control cannot be resolved.
- Cache page-level verdicts per navigation, keep snapshots near 400 KB, accept a session task on `open`, and add a user-only trusted-sites allowlist.
- Fail closed when a consequential control cannot be checked, disambiguate duplicate labels in the control snapshot, and compute select names the same way as the page map.
- Recheck when returned content was not covered by the last snapshot, ignore only clock and counter churn, and check large pages in capped chunks.
- Pin the MCP task from the CLI, lock the first agent task for the whole session, and require interactive confirmation before trusting a host.
- Split large snapshots on element boundaries with overlap, compact non-semantic markup, check chunks in parallel, and reuse unchanged chunks.
- Resolve more benign controls with a focused snapshot, including duplicate menu buttons, summaries, symbol controls and GET search fields.

## 1.0.3

- Check native POSTs that return to the same editor by revisiting its original GET address. Leave receipts and unrelated destinations alone.
- Verify optimistic additions against the original list or table. Treat paging, filters and ambiguous changes conservatively.
- Use conflicting record IDs to corroborate a lost edit. A different endpoint alone does not imply failure.
- Prepare Chromium readers earlier during retries and add an intermediate read for delayed successes. Retain the five-second automatic budget and single-visit fast path.
- Flag timeouts after a mismatch with `suspected_loss: true`, `verified: false` and `persisted: null`. Preserve the original interaction verdict, existing failure codes, opt-outs and CLI, serve and MCP inputs.
- Add paired loopback cases on both engines, including slow reader setup and delayed valid writes.

## 1.0.2

- Give a suspicious read up to two follow-up visits within one five-second automatic verification budget. Accept delayed saves even without a queue signal. Return an inconclusive verdict when a shorter timeout prevents confirmation.
- Check the same field across separate read and write endpoints, missing requests, unused local storage, partial commits and live reversions. Keep the original action and existing result codes.
- Track controls populated after successful reads, including defaults, selected options and rendered templates. Compare select values and allow empty successful responses. Keep the working document and all opt-outs intact.
- Skip full page maps for field comparisons and let Chromium prepare an empty private reader while a write settles.
- Expand loopback tests on both engines for lost saves and their valid counterparts, including delayed writes, autosave, form resets and client storage.

## 1.0.1

- Verify saves by default on both engines across scenarios, CLI, workflows, serve, MCP and Node. A confirmed loss fails the original action with `write_not_persisted`.
- Match edits to their original form and field, allow delayed writes to become visible and report unsafe or inconclusive reads separately. Preserve existing action failures.
- Keep the working tab open and isolate the reader’s browser state. Refuse writes during the check and prevent automatic replay after a save.
- Add `--no-persist-check`, session and scenario `persist_check: false` and step-level `persist: false`. Retain explicit checks, expected text and required verification.
- Add local regression fixtures for partial saves, wrong records, short reversions, delayed storage, toggles, redirects, form resets and unsafe pages.

## 0.14.1

- Decode gzip, deflate and Brotli responses in the light engine on HTTP errors as well as successful requests. Preserve the HTTP status for verification.
- Retry block pages and browser challenges in Chromium when `auto` can safely repeat the read. Previous writes still prevent replay.
- Distinguish ordinary exercise labels from validation errors, verify focus even when a handler immediately blurs the field, and ignore unrelated clock ticks when checking action effects.
- Target nested tree disclosures directly and allow clicks beside separate panels while preserving modal and banner checks.
- Report DNS failures and Chromium navigation errors with their cause and attempted URL.
- Reduce idle waits and repeated page scans. Release old page observers, timers, requests and layout browsers across navigations, and keep session results independent of closed windows.

## 0.14.0

- Browse with the light HTTP and DOM engine, Chromium, or automatic engine selection.
- Read compact page maps, target controls by reference and verify actions against page and network changes.
- Save and replay workflows with control matching, per-step diffs and optional persistence checks.
- Connect local agents through the built-in stdio MCP server and client setup commands.
- Request a hosted check explicitly from JavaScript or the CLI. Local browsing works without an account.
- Distributed under Apache License 2.0.
