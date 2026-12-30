# Comparing and replaying actions

## Diffs

Run `emet run scenario.json --diff` or set `"output": "diff"` in the scenario options. A compact step reports the status and verification result alongside changes to the page map.

```json
{
  "i": 1, "action": "fill", "status": "ok", "verified": true,
  "diff": { "changed": ["@1 textbox \"Display name\": = \"Dana\" → = \"Jo\""] }
}
```

The `changed` list compares control values and states. The `added` and `removed` lists contain other changes. A navigation can return a new page with its first lines. Use `--diff-lines N` to limit each list. The default is 24, with omitted entries counted separately.

## Checking persistence

Save verification runs automatically in the CLI, scenarios, workflows, live sessions, MCP and the Node API. It runs after ordinary action verification and leaves existing failures intact. Check the result of the action that saved the change. No follow-up tool call is needed.

For example, suppose an editor reads the old value from an API, accepts a new name and shows “Saved”. If independent visits keep reading the old name back into the same field through the end of the confirmation window, the **click** fails. Full output contains `reason.code` and `persistence.persisted`. With MCP or `--diff`, the step includes the following fields.

```json
{ "action": "click", "status": "failed", "verified": true, "code": "write_not_persisted", "persisted": false }
```

MCP also returns `isError: true`. Here, `verified` means emet observed evidence supporting the verdict. The original interaction verdict is in `action_outcome`.

| Full result | Interpretation |
| --- | --- |
| `persistence.persisted: true` | A fresh read matched every comparable edit or explicit expectation. |
| `persistence.persisted: false` | Repeated reads failed to show the same expected change. The step fails with `write_not_persisted`. |
| `persistence.persisted: null` | Emet skipped an unsafe or impossible check, or could not draw a conclusion. Read `persistence.note` and `warnings`. The action keeps its ordinary verdict unless verification was required. |
| No `persistence` field | The action did not trigger verification, already failed, or checking was disabled. |

A skipped check has `persistence.checked: false`. An attempted read has `checked: true` and `method: "second_tab"`. Compact responses use `persisted`, `persistence_note` and, on a confirmed mismatch, `not_persisted`. A successful action with an inconclusive check still needs independent evidence if storage matters. Check a receipt or view the record before considering any retry.

A timeout after a credible mismatch has a separate signal. For example, a compact step can contain the following fields.

```json
{ "status": "ok", "verified": false, "persisted": null, "suspected_loss": true,
  "action_outcome": { "status": "ok", "verified": true } }
```

Here the interaction succeeded, but a fresh visit missed the change and the check ran out of time. Full results use `persistence.suspected_loss`. An unsafe check or a timeout before any mismatch has no such flag. Required verification still fails an inconclusive step with `persistence_unverified`. Never automatically repeat the write.

### What counts as evidence

- Emet tracks edited values and toggle states on the current page. A non-telemetry write can trigger a check. A submit, save-like control, confirmation message or storage change can also trigger one when no write request appeared. Ordinary edits reuse action observations without a separate read.
- The reader opens the same HTTP(S) page with GET in a disposable context. It uses a copy of relevant cookies and local storage. It refuses HTTP writes and extra document navigations. It never clicks, resubmits the form or reloads the working tab.
- The comparison uses the form and control identity, including role, ID, field name and a label when needed. Finding an entered value elsewhere is insufficient. Secret fields, ambiguous identities and unsupported controls are excluded.
- For a suspected loss, the reader looks for the exact pre-edit value in the same control. Evidence includes a script populating the control after a successful data read, a GET of the written resource, or another edited field restored correctly in the same form. A partial save can therefore fail for just the missing field. Select comparisons use the submitted option values.
- The disposable reader checks assignments to form controls and newly rendered markup. When it sees JSON, it can also compare a bounded sample of values and field names with the rendered controls. This helps separate a real data read from an unrelated request beside a fixed default. The comparison stays inside the disposable page.
- A page may read one URL and write another. Even a 204 or an empty 200 can be checked against the editor. A matching value in a different record does not confirm the edit. Repeated controls in a table can be compared by stable record IDs associated with their rows. A save that only refreshes previously read data can also be checked.
- If the page puts the old value back, emet checks what the independent reader loads. A live reset or clear can still produce `true` if the reader finds the edit. A new server representation, an ambiguous field or a fixed HTML default without supporting evidence can yield `null`.
- A storage change alone cannot establish that an edit was saved. If the page restores the new value from copied local storage, the comparison can succeed. If a save is acknowledged but independent visits repeatedly load the old server value, an unused local copy does not prevent a failure. A storage change during typing can be a draft. Pages using session storage are skipped.

### Forms, lists and records

- **Full-page POST.** If a submission returns to the same form, emet compares the returned controls with independent GETs of the original editor. A previously populated value that returns unchanged and stays unchanged can confirm a loss. A blank form ready to create another entry or a redirect to a different view generally gives no verdict. A success flag such as `?saved=1` can be ignored when identifying the same editor.
- **List or table.** When one initially blank text entry clears and exactly one new row contains the entered text, the reader checks the same collection. Seeing the new row in a different order is fine. To confirm absence, every comparable visit must reproduce the original rows and counts. A different representation, a paging or filter signal, an ambiguous collection or a partial snapshot can yield `null`. A redirect to a receipt is left alone. The result describes the item without echoing its contents.
- **Record identity.** An ID on the editor route, a data request or a stable ID associated with the field can corroborate a conflicting write to the same collection. Emet still requires repeated reads of the original field value. A different API route alone cannot establish a loss, and a matching fresh value takes precedence even if the server uses an alias.

### Timing and limits

For automatic checks, the first visit allows about 215 ms from an observed write response for the page to settle. Reader setup and time already spent settling the action count toward that interval. A match returns immediately. Only a credible mismatch triggers further visits, scheduled about 1.05, 2.85 and 4.1 seconds from the start of verification. Chromium can prepare the next blank tab between reads. A slow visit can cause emet to skip an intermediate check to preserve time for the final visit. The same field or item must disagree on every completed visit, including the final one. This gives a delayed write time to become visible even when the server returns an ordinary success response.

Automatic verification has a **five-second total budget** after ordinary action verification. A shorter configured step timeout caps that budget. If time runs out, the reader cannot load the page, a request is refused, or the page redirects during comparison, expect `null`. An explicit check can use up to 15 seconds for reading, plus its optional `wait_ms`.

The safety checks look for multi-step forms, checkout, sign-in, single-use links, tab-only storage and unrelated drafts. These signals are heuristic. Opt out on pages where a second GET could have side effects. A fresh visit tests the application's visible state. Fixed defaults can be indistinguishable from server-rendered values. A list with no visible or machine-readable paging cues can look complete even when it only shows part of the collection. Caches, delayed initialization and changes that take longer than the confirmation window can affect the result. **Emet does not poll after a match.** A silent later reversal may go undetected. When that matters, use a later read of the record or an explicit delayed expectation on a safe page.

### Controls and precedence

The step setting wins over the session or run setting. CLI and Node runner overrides take precedence over the scenario.

| Scope | Disable automatic checks |
| --- | --- |
| CLI | `emet run scenario.json --no-persist-check`, `emet workflow run NAME --no-persist-check`, `emet serve --no-persist-check` or `emet mcp --no-persist-check` |
| Scenario or saved workflow | `"options": { "persist_check": false }` |
| Serve | Pass `"persist_check": false` in `open` or `set` params |
| MCP | Pass `"persist_check": false` to `open` or `"persist": false` to an action |
| Node API | Pass `{ persist: false }` to `runScenario`, `workflows.run` or `new Session` |
| Single step | `{ "click": "#save", "persist": false }` |

Existing `--persist-check`, `persist_check: true` and `persist: true` requests remain available. Explicit mode treats the fresh form as the expected representation, so even a mismatch against a fixed default can fail. Use it only where the page is known to restore the saved values. A step-level `true` forces a check even without an observed write. The legacy `"off"` setting also disables checks in scenarios and sessions.

Use a step object for an explicit readback contract. For example, after saving a name, check an independently readable profile.

```json
{ "click": "#save", "persist": { "url": "/profile", "text": "Jo Adams", "no_text": "Pending approval", "wait_ms": 1200, "required": true } }
```

`url` resolves against the current page. `text` and `no_text` take strings or arrays and compare case-insensitively against the fresh page map. They replace inferred field comparisons. `wait_ms` delays the first read by up to ten seconds. `required: true` turns a skipped or inconclusive check into `persistence_unverified`. Set `persist_required: true` for a scenario or serve session, or `persistRequired: true` for the Node API. No setting permits the verifier to repeat a write.

## Attaching to Chromium

Use `emet run scenario.json --cdp 9222` with a dedicated browser that you started with remote debugging enabled. Emet opens its own tab and closes it at the end. Use `--cdp-tab ID` to adopt an existing tab and leave it open. The session uses the browser's sign-ins. Connections default to loopback. Read the [browser boundaries](SECURITY.md) before using remote debugging.

## Saved workflows

```sh
emet workflow save export-orders scenario.json --verify
emet workflow list
emet workflow show export-orders
emet workflow run export-orders --var REGION=West
emet workflow delete export-orders
```

With `--verify`, the save command runs the scenario and records the resolved controls on success. You can also use `emet run scenario.json --save-workflow export-orders` or `workflow_save` in a running session. The default directory is `~/.emet/workflows`. Set `EMET_WORKFLOWS` or pass `--dir` to a workflow command to change it.

During replay, required steps must be verified. A control whose role or name differs from the recording stops replay with `workflow_drift`. Inspect changes before using `--allow-drift`.

Use `{{VARIABLE}}` placeholders and mark sensitive inputs with `"secret": true`. The recorder replaces recognized secret inputs with placeholders. Review the resulting JSON for sensitive values in other fields. Supply missing variables through the environment or `--var`. The latter can be visible in shell history.
