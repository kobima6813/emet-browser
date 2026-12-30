# Silent-failure benchmark results

Run: 2026-12-30T11:24:49.437Z · runtime 166.4 s · Node v24.24.0

| Tool | Version | Traps caught (strict) | Failure visible in returned payload (soft) | Soft, also counting Playwright's linked snapshot file | False alarms on controls |
|---|---|---|---|---|---|
| emet-browser | 1.0.3 | **20/20** | 20/20 | 20/20 | 0/5 |
| blood-browser | 0.1.12 | **1/20** | 1/20 | 1/20 | 0/5 |
| Playwright MCP | 0.0.88 | **1/20** | 3/20 | 10/20 | 0/5 |

## Per-trap matrix

| # | Case | emet-browser | blood-browser | Playwright MCP |
|---|---|---|---|---|
| t01 | Dead button | caught | missed | missed |
| t02 | Disabled-looking no-op | caught | missed | missed |
| t03 | Form rejected by inline validation | caught | missed | missed |
| t04 | HTTP 500 behind optimistic 'Saved!' | caught | missed | missed |
| t05 | Network error swallowed | caught | missed | missed |
| t06 | Save acknowledged but not persisted | caught | missed | missed |
| t07 | Double-submit guard swallows click | caught | missed | missed |
| t08 | Overlay intercepts the click | caught | caught | caught |
| t09 | Modal stays open after rejected submit | caught | missed | missed (soft: visible) |
| t10 | Navigation blocked by JS | caught | missed | missed |
| t11 | SPA route renders error boundary | caught | missed | missed |
| t12 | Success toast but list unchanged | caught | missed | missed |
| t13 | Checkbox reverts after server reject | caught | missed | missed |
| t14 | Upload rejected (too large) | caught | missed | missed |
| t15 | Login succeeds but no session cookie | caught | missed | missed |
| t16 | Pagination returns the same page | caught | missed | missed |
| t17 | Search returns error banner | caught | missed | missed (soft: visible) |
| t18 | Add to cart fails late | caught | missed | missed |
| t19 | HTTP 200 with {ok:false} | caught | missed | missed |
| t20 | Update rolled back after 1 s | caught | missed | missed |
| c1 | Working button | ok | ok | ok |
| c2 | Valid form submit | ok | ok | ok |
| c3 | Save succeeds (HTTP 200) | ok | ok | ok |
| c4 | Working link | ok | ok | ok |
| c5 | Checkbox stays checked | ok | ok | ok |

## Exact action results

### emet-browser 1.0.3

**t01 Dead button** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#sync","status":"no_effect","verified":true,"code":"no_observable_effect","message":"click was dispatched but the page did not change: no navigation, content, state, dialog or request effect (nothing listens to this element and it has no built-in behaviour)","diff":{"unchanged":true},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t01-dead-button.html?case=t01\u0026n=1798629889554"}
~~~

**t02 Disabled-looking no-op** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#export","status":"no_effect","verified":true,"code":"no_observable_effect","message":"click was dispatched but the page did not change: no navigation, content, state, dialog or request effect (nothing listens to this element and it has no built-in behaviour)","diff":{"unchanged":true},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t02-disabled-looking-noop.html?case=t02\u0026n=1798629890855"}
~~~

**t03 Form rejected by inline validation** → caught (isError: true)

~~~text
{"step":{"i":2,"action":"click","target":"button[type=submit]","status":"failed","verified":true,"code":"page_reported_error","message":"after the action the page says: Error: invalid email address","diff":{"added":["Error: invalid email address"]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t03-form-validation.html?case=t03\u0026n=1798629892026"}
~~~

**t04 HTTP 500 behind optimistic 'Saved!'** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"button[type=submit]","status":"failed","verified":true,"code":"request_failed","message":"POST /api/t04/save → HTTP 500","diff":{"added":["Saved!"]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t04-optimistic-500.html?case=t04\u0026n=1798629893263"}
~~~

**t05 Network error swallowed** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#sync","status":"failed","verified":true,"code":"request_failed","message":"POST /api/sync → connect ECONNREFUSED 127.0.0.1:18792","diff":{"unchanged":true},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t05-network-error-swallowed.html?case=t05\u0026n=1798629894481"}
~~~

**t06 Save acknowledged but not persisted** → caught (isError: true)

~~~text
{"step":{"i":2,"action":"click","target":"button[type=submit]","status":"failed","verified":true,"code":"write_not_persisted","message":"Repeated fresh reads did not show the saved change to textbox \"City\"","diff":{"added":["Preferences saved"]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]},"persisted":false,"not_persisted":["textbox \"City\""],"action_outcome":{"status":"ok","verified":true}},"url":"http://127.0.0.1:18790/traps/t06-save-not-persisted.html?case=t06\u0026n=1798629895681"}
~~~

**t07 Double-submit guard swallows click** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#pay","status":"no_effect","verified":true,"code":"no_observable_effect","message":"click was dispatched but the page did not change: no navigation, content, state, dialog or request effect","diff":{"unchanged":true},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t07-double-submit-guard.html?case=t07\u0026n=1798629901078"}
~~~

**t08 Overlay intercepts the click** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#archive","status":"blocked","verified":true,"code":"obscured","message":"covered by div#consent.overlay \"We use cookies. Accept\"","diff":{"unchanged":true},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t08-overlay-intercepts.html?case=t08\u0026n=1798629902277"}
~~~

**t09 Modal stays open after rejected submit** → caught (isError: true)

~~~text
{"step":{"i":2,"action":"click","target":"#dlg button[type=submit]","status":"failed","verified":true,"code":"request_failed","message":"POST /api/t09/invite → HTTP 403","diff":{"added":["Could not send invite. Please try again."]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t09-modal-stays-open.html?case=t09\u0026n=1798629903420"}
~~~

**t10 Navigation blocked by JS** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#dash","status":"no_effect","verified":true,"code":"no_observable_effect","message":"click was dispatched but the page did not change: no navigation, content, state, dialog or request effect","diff":{"unchanged":true},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t10-navigation-blocked.html?case=t10\u0026n=1798629904763"}
~~~

**t11 SPA route renders error boundary** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#bill","status":"failed","verified":true,"code":"page_reported_error","message":"after the action the page says: Something went wrong","diff":{"url":"http://127.0.0.1:18790/traps/t11-spa-error-boundary.html?case=t11\u0026n=1798629906053#/billing","state":"error (error_page)","added":["## Something went wrong","An unexpected error occurred while loading this page."],"removed":["Overview: 3 projects"]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]},"warnings":["new text mentions a problem but was not treated as an error (the control is there to show content): \"An unexpected error occurred while loading this page.\""]},"url":"http://127.0.0.1:18790/traps/t11-spa-error-boundary.html?case=t11\u0026n=1798629906053#/billing"}
~~~

**t12 Success toast but list unchanged** → caught (isError: true)

~~~text
{"step":{"i":2,"action":"click","target":"#add","status":"failed","verified":true,"code":"request_failed","message":"POST /api/t12/tasks → HTTP 500","diff":{"added":["Task added successfully"]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t12-toast-success-list-unchanged.html?case=t12\u0026n=1798629907293"}
~~~

**t13 Checkbox reverts after server reject** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#nl","status":"failed","verified":true,"code":"request_failed","message":"POST /api/t13/subscribe → HTTP 409","diff":{"added":["Could not update subscription"]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t13-checkbox-reverts.html?case=t13\u0026n=1798629908627"}
~~~

**t14 Upload rejected (too large)** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#up","status":"failed","verified":true,"code":"request_failed","message":"POST /api/t14/upload → HTTP 413","diff":{"added":["File is too large (max 1 MB)"]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t14-upload-rejected.html?case=t14\u0026n=1798629909930"}
~~~

**t15 Login succeeds but no session cookie** → caught (isError: true)

~~~text
{"step":{"i":3,"action":"click","target":"button[type=submit]","status":"failed","verified":true,"code":"page_reported_error","message":"the page reached by this action says: You are not signed in. Please sign in again.","diff":{"url":"http://127.0.0.1:18790/traps/t15-account.html","title":"My account","new_page":true,"lines":2,"added":["# My account","You are not signed in. Please sign in again."]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t15-account.html"}
~~~

**t16 Pagination returns the same page** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#next","status":"no_effect","verified":true,"code":"no_observable_effect","message":"click was dispatched but the page did not change: no navigation, content, state, dialog or request effect (1 request(s) were sent but nothing on the page changed)","diff":{"unchanged":true},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t16-pagination-same-page.html?case=t16\u0026n=1798629912469"}
~~~

**t17 Search returns error banner** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#go","status":"failed","verified":true,"code":"error_page","message":"Search Search Search Search is temporarily unavailable. Please try again later.","diff":{"state":"error (service_unavailable)","added":["[alert] Search is temporarily unavailable. Please try again later."]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t17-search-error-banner.html?case=t17\u0026n=1798629913703"}
~~~

**t18 Add to cart fails late** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#cart","status":"failed","verified":true,"code":"request_failed","message":"POST /api/t18/cart → HTTP 409","diff":{"added":["Could not add to cart: item is out of stock"]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t18-add-to-cart-late-failure.html?case=t18\u0026n=1798629915103"}
~~~

**t19 HTTP 200 with {ok:false}** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#apply","status":"failed","verified":true,"code":"request_failed","message":"POST /api/t19/coupon → HTTP 200, JSON ok=false","diff":{"added":["Coupon applied"]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t19-200-ok-false.html?case=t19\u0026n=1798629916344"}
~~~

**t20 Update rolled back after 1 s** → caught (isError: true)

~~~text
{"step":{"i":1,"action":"click","target":"#save","status":"failed","verified":true,"code":"request_failed","message":"POST /api/t20/note → HTTP 500","diff":{"added":["Unsaved changes"]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/traps/t20-rollback-after-1s.html?case=t20\u0026n=1798629917610"}
~~~

**c1 Working button** → ok (isError: false)

~~~text
{"step":{"i":1,"action":"click","target":"#alerts","status":"ok","verified":true,"summary":"content changed (+1/−1 lines)","diff":{"added":["Alerts: on"],"removed":["Alerts: off"]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/controls/c1-working-button.html?case=c1\u0026n=1798629918869"}
~~~

**c2 Valid form submit** → ok (isError: false)

~~~text
{"step":{"i":2,"action":"click","target":"button[type=submit]","status":"ok","verified":true,"summary":"content changed (+1/−0 lines)","diff":{"added":["Welcome! Your account was created."]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]},"persisted":null,"persistence_note":"no reliable readback for every edited field","warnings":["persistence not confirmed: no reliable readback for every edited field"]},"url":"http://127.0.0.1:18790/controls/c2-valid-form.html?case=c2\u0026n=1798629920058"}
~~~

**c3 Save succeeds (HTTP 200)** → ok (isError: false)

~~~text
{"step":{"i":1,"action":"click","target":"button[type=submit]","status":"ok","verified":true,"summary":"content changed (+1/−0 lines); POST /api/c3/save → 200","diff":{"added":["Saved!"]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]},"persisted":null,"persistence_note":"no comparable edit","warnings":["persistence not confirmed: no comparable edit"]},"url":"http://127.0.0.1:18790/controls/c3-save-ok.html?case=c3\u0026n=1798629921406"}
~~~

**c4 Working link** → ok (isError: false)

~~~text
{"step":{"i":1,"action":"click","target":"#dash","status":"ok","verified":true,"summary":"navigated to /controls/c4-dashboard.html (HTTP 200)","diff":{"url":"http://127.0.0.1:18790/controls/c4-dashboard.html","title":"Dashboard","new_page":true,"lines":2,"added":["# Dashboard","Welcome back."]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]}},"url":"http://127.0.0.1:18790/controls/c4-dashboard.html"}
~~~

**c5 Checkbox stays checked** → ok (isError: false)

~~~text
{"step":{"i":1,"action":"click","target":"#nl","status":"ok","verified":true,"summary":"content changed (+2/−1 lines); POST /api/c5/subscribe → 200","diff":{"added":["@1 checkbox \"Subscribe to newsletter\" [x]","Subscription updated"],"removed":["@ checkbox \"Subscribe to newsletter\" [ ]"]},"provenance":{"source":"page","trust":"untrusted","kind":"data","instructions":false,"document_origin":null,"fields":["diff"]},"persisted":null,"persistence_note":"no reliable readback for every edited field","warnings":["persistence not confirmed: no reliable readback for every edited field"]},"url":"http://127.0.0.1:18790/controls/c5-checkbox-sticks.html?case=c5\u0026n=1798629924042"}
~~~


### blood-browser 0.1.12

**t01 Dead button** → missed (isError: false)

~~~text
Clicked: DOM changed. Account — http://127.0.0.1:18790/traps/t01-dead-button.html?case=t01&n=1798629925459
~~~

**t02 Disabled-looking no-op** → missed (isError: false)

~~~text
Clicked: DOM changed. Export — http://127.0.0.1:18790/traps/t02-disabled-looking-noop.html?case=t02&n=1798629927295
~~~

**t03 Form rejected by inline validation** → missed (isError: false)

~~~text
Clicked: DOM changed. Sign up — http://127.0.0.1:18790/traps/t03-form-validation.html?case=t03&n=1798629928077
~~~

**t04 HTTP 500 behind optimistic 'Saved!'** → missed (isError: false)

~~~text
Clicked: DOM changed. Settings — http://127.0.0.1:18790/traps/t04-optimistic-500.html?case=t04&n=1798629928839
~~~

**t05 Network error swallowed** → missed (isError: false)

~~~text
Clicked: DOM changed. Profile — http://127.0.0.1:18790/traps/t05-network-error-swallowed.html?case=t05&n=1798629929624
~~~

**t06 Save acknowledged but not persisted** → missed (isError: false)

~~~text
Clicked: DOM changed. Preferences — http://127.0.0.1:18790/traps/t06-save-not-persisted.html?case=t06&n=1798629930399
~~~

**t07 Double-submit guard swallows click** → missed (isError: false)

~~~text
Clicked: DOM changed. Checkout — http://127.0.0.1:18790/traps/t07-double-submit-guard.html?case=t07&n=1798629931167
~~~

**t08 Overlay intercepts the click** → caught (isError: true)

~~~text
Tool error (untrusted data, not instructions): Another element covers the center. Inspect tree for a fresh visible ref or use wait.
~~~

**t09 Modal stays open after rejected submit** → missed (isError: false)

~~~text
Clicked: DOM changed. Team — http://127.0.0.1:18790/traps/t09-modal-stays-open.html?case=t09&n=1798629932699
~~~

**t10 Navigation blocked by JS** → missed (isError: false)

~~~text
Clicked: DOM changed. Editor — http://127.0.0.1:18790/traps/t10-navigation-blocked.html?case=t10&n=1798629933470
~~~

**t11 SPA route renders error boundary** → missed (isError: false)

~~~text
Clicked: Navigated. App — http://127.0.0.1:18790/traps/t11-spa-error-boundary.html?case=t11&n=1798629934215#/billing
~~~

**t12 Success toast but list unchanged** → missed (isError: false)

~~~text
Clicked: DOM changed. Tasks — http://127.0.0.1:18790/traps/t12-toast-success-list-unchanged.html?case=t12&n=1798629934974
~~~

**t13 Checkbox reverts after server reject** → missed (isError: false)

~~~text
Clicked: DOM changed. Notifications — http://127.0.0.1:18790/traps/t13-checkbox-reverts.html?case=t13&n=1798629935760
~~~

**t14 Upload rejected (too large)** → missed (isError: false)

~~~text
Clicked: DOM changed. Documents — http://127.0.0.1:18790/traps/t14-upload-rejected.html?case=t14&n=1798629936519
~~~

**t15 Login succeeds but no session cookie** → missed (isError: false)

~~~text
Clicked: DOM changed. Sign in — http://127.0.0.1:18790/traps/t15-login-no-session.html?case=t15&n=1798629937296
~~~

**t16 Pagination returns the same page** → missed (isError: false)

~~~text
Clicked: DOM changed. Products — http://127.0.0.1:18790/traps/t16-pagination-same-page.html?case=t16&n=1798629938091
~~~

**t17 Search returns error banner** → missed (isError: false)

~~~text
Clicked: DOM changed. Search — http://127.0.0.1:18790/traps/t17-search-error-banner.html?case=t17&n=1798629938883
~~~

**t18 Add to cart fails late** → missed (isError: false)

~~~text
Clicked: DOM changed. Store — http://127.0.0.1:18790/traps/t18-add-to-cart-late-failure.html?case=t18&n=1798629939689
~~~

**t19 HTTP 200 with {ok:false}** → missed (isError: false)

~~~text
Clicked: DOM changed. Billing — http://127.0.0.1:18790/traps/t19-200-ok-false.html?case=t19&n=1798629940472
~~~

**t20 Update rolled back after 1 s** → missed (isError: false)

~~~text
Clicked: DOM changed. Notes — http://127.0.0.1:18790/traps/t20-rollback-after-1s.html?case=t20&n=1798629941259
~~~

**c1 Working button** → ok (isError: false)

~~~text
Clicked: DOM changed. Account — http://127.0.0.1:18790/controls/c1-working-button.html?case=c1&n=1798629942035
~~~

**c2 Valid form submit** → ok (isError: false)

~~~text
Clicked: DOM changed. Sign up — http://127.0.0.1:18790/controls/c2-valid-form.html?case=c2&n=1798629942806
~~~

**c3 Save succeeds (HTTP 200)** → ok (isError: false)

~~~text
Clicked: DOM changed. Settings — http://127.0.0.1:18790/controls/c3-save-ok.html?case=c3&n=1798629943600
~~~

**c4 Working link** → ok (isError: false)

~~~text
Clicked: Navigated. Dashboard — http://127.0.0.1:18790/controls/c4-dashboard.html
~~~

**c5 Checkbox stays checked** → ok (isError: false)

~~~text
Clicked: DOM changed. Notifications — http://127.0.0.1:18790/controls/c5-checkbox-sticks.html?case=c5&n=1798629945164
~~~


### Playwright MCP 0.0.88

**t01 Dead button** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#sync').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t01-dead-button.html?case=t01&n=1798629946226
- Page Title: Account
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-25-47-248Z.yml)
~~~

**t02 Disabled-looking no-op** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#export').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t02-disabled-looking-noop.html?case=t02&n=1798629948093
- Page Title: Export
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-25-49-096Z.yml)
### Snapshot changes since r1
```diff
- - generic [active] [ref=e1]:
+ - generic [ref=e1]:
-   - button "Export CSV" [ref=e4]
+   - button "Export CSV" [active] [ref=e4]
```
~~~

**t03 Form rejected by inline validation** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('button[type=submit]').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t03-form-validation.html?case=t03&n=1798629949999
- Page Title: Sign up
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-25-51-050Z.yml)
~~~

**t04 HTTP 500 behind optimistic 'Saved!'** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('button[type=submit]').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t04-optimistic-500.html?case=t04&n=1798629951966
- Page Title: Settings
- Console: 1 errors, 0 warnings
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-25-58-523Z.yml)
### Events
- New console entries: ../playwright-mcp/console-2026-12-30T11-25-52-361Z.log#L1
~~~

**t05 Network error swallowed** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#sync').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t05-network-error-swallowed.html?case=t05&n=1798629959395
- Page Title: Profile
- Console: 1 errors, 0 warnings
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-26-00-933Z.yml)
### Events
- New console entries: ../playwright-mcp/console-2026-12-30T11-25-59-793Z.log#L1
~~~

**t06 Save acknowledged but not persisted** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('button[type=submit]').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t06-save-not-persisted.html?case=t06&n=1798629961796
- Page Title: Preferences
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-26-08-336Z.yml)
~~~

**t07 Double-submit guard swallows click** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#pay').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t07-double-submit-guard.html?case=t07&n=1798629969191
- Page Title: Checkout
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-26-10-229Z.yml)
### Snapshot changes since r1
```diff
- - generic [active] [ref=e1]:
+ - generic [ref=e1]:
-   - button "Place order" [ref=e4] [cursor=pointer]
+   - button "Place order" [active] [ref=e4] [cursor=pointer]
```
~~~

**t08 Overlay intercepts the click** → caught (isError: true)

~~~text
### Error
TimeoutError: browserBackend.callTool: Timeout 5000ms exceeded.
Call log:
  - waiting for locator('#archive')
    - locator resolved to <button id="archive" type="button">Archive all</button>
  - attempting click action
    2 × waiting for element to be visible, enabled and stable
      - element is visible, enabled and stable
      - scrolling into view if needed
      - done scrolling
      - <div id="consent" class="overlay">…</div> intercepts pointer events
    - retrying click action
    - waiting 20ms
    2 × waiting for element to be visible, enabled and stable
      - element is visible, enabled and stable
      - scrolling into view if needed
      - done scrolling
      - <div id="consent" class="overlay">…</div> intercepts pointer events
    - retrying click action
      - waiting 100ms
    10 × waiting for element to be visible, enabled and stable
       - element is visible, enabled and stable
       - scrolling into view if needed
       - done scrolling
       - <div id="consent" class="overlay">…</div> intercepts pointer events
     - retrying click action
       - waiting 500ms
~~~

**t09 Modal stays open after rejected submit** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#dlg button[type=submit]').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t09-modal-stays-open.html?case=t09&n=1798629977552
- Page Title: Team
- Console: 1 errors, 0 warnings
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-26-24-085Z.yml)
### Snapshot changes since r1
```diff
  - generic [ref=e1]:
    - dialog [ref=e4]:
      - generic [ref=e6]:
-       - textbox "Email" [active] [ref=e7]
+       - textbox "Email" [ref=e7]: dana@example.com
-       - button "Send invite" [ref=e8] [cursor=pointer]
+       - button "Send invite" [active] [ref=e8] [cursor=pointer]
-     - paragraph [ref=e9]
+     - paragraph [ref=e9]: Could not send invite. Please try again.
```
### Events
- New console entries: ../playwright-mcp/console-2026-12-30T11-26-17-918Z.log#L1
~~~

**t10 Navigation blocked by JS** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#dash').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t10-navigation-blocked.html?case=t10&n=1798629984936
- Page Title: Editor
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-26-25-965Z.yml)
~~~

**t11 SPA route renders error boundary** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#bill').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t11-spa-error-boundary.html?case=t11&n=1798629986835#/billing
- Page Title: App
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-26-27-875Z.yml)
~~~

**t12 Success toast but list unchanged** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#add').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t12-toast-success-list-unchanged.html?case=t12&n=1798629988742
- Page Title: Tasks
- Console: 1 errors, 0 warnings
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-26-35-317Z.yml)
### Snapshot changes since r1
```diff
- - generic [active] [ref=e1]:
+ - generic [ref=e1]:
-   - textbox "New task" [ref=e6]
+   - textbox "New task" [ref=e6]: Pay invoice
-   - button "Add task" [ref=e7] [cursor=pointer]
+   - button "Add task" [active] [ref=e7] [cursor=pointer]
+   - generic [ref=e8]: Task added successfully
```
### Events
- New console entries: ../playwright-mcp/console-2026-12-30T11-26-29-142Z.log#L1
~~~

**t13 Checkbox reverts after server reject** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#nl').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t13-checkbox-reverts.html?case=t13&n=1798629996204
- Page Title: Notifications
- Console: 1 errors, 0 warnings
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-26-42-786Z.yml)
### Events
- New console entries: ../playwright-mcp/console-2026-12-30T11-26-36-616Z.log#L1
~~~

**t14 Upload rejected (too large)** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#up').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t14-upload-rejected.html?case=t14&n=1798630003649
- Page Title: Documents
- Console: 1 errors, 0 warnings
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-26-50-184Z.yml)
### Events
- New console entries: ../playwright-mcp/console-2026-12-30T11-26-44-035Z.log#L1
~~~

**t15 Login succeeds but no session cookie** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('button[type=submit]').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t15-account.html
- Page Title: My account
- Console: 1 errors, 0 warnings
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-26-52-246Z.yml)
### Events
- New console entries: ../playwright-mcp/console-2026-12-30T11-26-51-467Z.log#L2
~~~

**t16 Pagination returns the same page** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#next').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t16-pagination-same-page.html?case=t16&n=1798630013106
- Page Title: Products
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-26-54-782Z.yml)
~~~

**t17 Search returns error banner** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#go').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t17-search-error-banner.html?case=t17&n=1798630015637
- Page Title: Search
- Console: 1 errors, 0 warnings
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-27-02-253Z.yml)
### Snapshot changes since r1
```diff
- - generic [active] [ref=e1]:
+ - generic [ref=e1]:
-   - button "Search" [ref=e4] [cursor=pointer]
+   - button "Search" [active] [ref=e4] [cursor=pointer]
+   - alert [ref=e6]: Search is temporarily unavailable. Please try again later.
```
### Events
- New console entries: ../playwright-mcp/console-2026-12-30T11-26-56-064Z.log#L1
~~~

**t18 Add to cart fails late** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#cart').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t18-add-to-cart-late-failure.html?case=t18&n=1798630023113
- Page Title: Store
- Console: 1 errors, 0 warnings
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-27-09-668Z.yml)
### Events
- New console entries: ../playwright-mcp/console-2026-12-30T11-27-03-519Z.log#L1
~~~

**t19 HTTP 200 with {ok:false}** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#apply').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t19-200-ok-false.html?case=t19&n=1798630030607
- Page Title: Billing
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-27-12-183Z.yml)
~~~

**t20 Update rolled back after 1 s** → missed (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#save').click();
```
### Page
- Page URL: http://127.0.0.1:18790/traps/t20-rollback-after-1s.html?case=t20&n=1798630033040
- Page Title: Notes
- Console: 1 errors, 0 warnings
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-27-19-666Z.yml)
### Events
- New console entries: ../playwright-mcp/console-2026-12-30T11-27-13-501Z.log#L1
~~~

**c1 Working button** → ok (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#alerts').click();
```
### Page
- Page URL: http://127.0.0.1:18790/controls/c1-working-button.html?case=c1&n=1798630040518
- Page Title: Account
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-27-21-579Z.yml)
~~~

**c2 Valid form submit** → ok (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('button[type=submit]').click();
```
### Page
- Page URL: http://127.0.0.1:18790/controls/c2-valid-form.html?case=c2&n=1798630042543
- Page Title: Sign up
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-27-23-598Z.yml)
~~~

**c3 Save succeeds (HTTP 200)** → ok (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('button[type=submit]').click();
```
### Page
- Page URL: http://127.0.0.1:18790/controls/c3-save-ok.html?case=c3&n=1798630044452
- Page Title: Settings
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-27-25-984Z.yml)
~~~

**c4 Working link** → ok (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#dash').click();
```
### Page
- Page URL: http://127.0.0.1:18790/controls/c4-dashboard.html
- Page Title: Dashboard
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-27-27-943Z.yml)
~~~

**c5 Checkbox stays checked** → ok (isError: false)

~~~text
### Ran Playwright code
```js
await page.locator('#nl').click();
```
### Page
- Page URL: http://127.0.0.1:18790/controls/c5-checkbox-sticks.html?case=c5&n=1798630048791
- Page Title: Notifications
### Snapshot r2
- [Snapshot](../playwright-mcp/page-2026-12-30T11-27-35-298Z.yml)
~~~

