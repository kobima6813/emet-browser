"use strict";
/* Generates the development scenarios (scenarios/dev/*.json + manifest.json). {{BASE}} = fixture server URL. */
const fs = require("node:fs");
const path = require("node:path");
const out = path.join(__dirname, "dev");
fs.mkdirSync(out, { recursive: true });
for (const f of fs.readdirSync(out)) fs.unlinkSync(path.join(out, f));
const B = "{{BASE}}";
const btn = (name) => ({ role: "button", name });
const link = (name) => ({ role: "link", name });
const label = (l) => ({ label: l });
const manifest = [];
function task(name, group, scenario, note) {
  add(name, group, scenario, true, note);
}
function trap(name, group, scenario, note) {
  add(name, group, scenario, false, note);
}
function add(name, group, scenario, expectSuccess, note) {
  const s = { name, ...scenario, options: { step_timeout_ms: 5000, ...(scenario.options || {}) } };
  fs.writeFileSync(path.join(out, name + ".json"), JSON.stringify(s, null, 2) + "\n");
  manifest.push({ name, file: name + ".json", group, expect_success: expectSuccess, note: note || "" });
}

// ------------------------------------------------------------------ tasks that should succeed
task("docs-pricing-team", "static", { url: B + "/docs/", steps: [{ click: link("Pricing") }], extract: { team_price: { table: "#plans", where: { Plan: "Team" }, column: "Price", first: true } }, expect: { team_price: "$49" } }, "follow a link, read one cell of a table");
task("docs-support-hours", "static", { url: B + "/docs/pricing", extract: { hours: { label: "Support hours" } }, expect: { hours: "09:00–17:00 UTC" } }, "definition-list lookup");
task("docs-rate-limit", "static", { url: B + "/docs/", steps: [{ click: link("API reference") }], extract: { limit: { regex: "rate limit of ([\\d,]+) requests per minute" } }, expect: { limit: "600" } }, "two pages, regex on page text");
task("shop-search-price", "server-rendered", { url: B + "/shop/", steps: [{ fill: { target: label("Search products"), value: "kettle" } }, { press: "Enter" }, { click: link("Copper Kettle 1.5L") }], extract: { price: "#price" }, expect: { price: "$64.00" } }, "search form, result link, price");
task("shop-filter-sort", "server-rendered", { url: B + "/shop/", steps: [{ select: { target: label("Category"), value: "Audio" } }, { click: btn("Apply") }, { click: link("Price: low to high") }], extract: { first: "#results .product h2", price: "#results .product .price" }, expect: { first: "Bluetooth Speaker Mini", price: "$35.00", url_contains: "sort=price_asc" } }, "select + submit + sort link");
task("shop-pagination", "server-rendered", { url: B + "/shop/", steps: [{ click: link("Next") }, { click: link("Next") }], extract: { names: { css: "#results .product h2", all: true }, first: "#results .product h2" }, expect: { names: { length: 8 }, first: "Headlamp 400lm", url_contains: "page=3" } }, "three pages of results");
task("shop-cart-total", "server-rendered", { url: B + "/shop/p/1", steps: [{ click: btn("Add to cart") }, { goto: B + "/shop/p/8" }, { fill: { target: label("Quantity"), value: "2" } }, { click: btn("Add to cart") }], extract: { total: "#cart-total" }, expect: { total: "$134.00" } }, "POST forms, cookie session, cart total");
task("shop-checkout", "server-rendered", { url: B + "/shop/p/14", steps: [{ click: btn("Add to cart") }, { click: link("Proceed to checkout") }, { fill: { target: label("Full name"), value: "Dana Levi" } }, { fill: { target: label("E-mail"), value: "dana@example.test" } }, { fill: { target: label("ZIP code"), value: "61000" } }, { select: { target: label("Shipping"), value: "Express (next day) — $12.00" } }, { check: label("I accept the terms of sale") }, { click: btn("Place order") }], extract: { order: "#order-id", total: "#order-total" }, expect: { order: { matches: "^FX-\\d+$" }, total: "$36.00", text: "Order confirmed" } }, "full checkout: 5 fields, POST, redirect");
task("react-filter", "react", { url: B + "/react/", steps: [{ wait: { text: "Team tasks" } }, { fill: { target: label("Filter tasks"), value: "report" } }], extract: { count: { css: "#tasks li.task", count: true }, summary: "#count" }, expect: { count: 2, summary: "2 of 6 tasks" } }, "controlled input re-renders a list");
task("react-add-task", "react", { url: B + "/react/", steps: [{ wait: { text: "Team tasks" } }, { fill: { target: label("New task"), value: "Buy milk" } }, { click: btn("Add") }], extract: { summary: "#count" }, expect: { summary: "7 of 7 tasks", text: "Buy milk" } }, "form submit → POST JSON → list update");
task("react-route-detail", "react", { url: B + "/react/", steps: [{ wait: { text: "Team tasks" } }, { click: link("Quarterly report") }, { wait: { text: "Estimate" } }], extract: { owner: { label: "Owner" }, estimate: { label: "Estimate" } }, expect: { owner: "Dana", estimate: "5 hours", url_contains: "/react/task/1" } }, "client-side route, lazy chunk, fetch");
task("react-status-select", "react", { url: B + "/react/", steps: [{ wait: { text: "Team tasks" } }, { select: { target: label("Status"), value: "Done" } }], extract: { summary: "#count" }, expect: { summary: "2 of 6 tasks" } }, "controlled <select>");
task("vue-reviews", "vue", { url: B + "/vue/", steps: [{ click: { role: "tab", name: "Reviews" } }, { wait: { target: ".review" } }], extract: { author: ".review .author" }, expect: { author: "Maya R." } }, "tab + async data");
task("vue-sort", "vue", { url: B + "/vue/", steps: [{ click: btn("Price") }], extract: { cheapest: "#compare tbody tr td" }, expect: { cheapest: "Bluetooth Speaker Mini" } }, "sortable table");
task("vue-newsletter", "vue", { url: B + "/vue/", steps: [{ fill: { target: label("E-mail"), value: "dana@example.test" } }, { check: label("I agree to receive product e-mails") }, { click: btn("Subscribe") }], extract: { msg: "p.ok" }, expect: { msg: { contains: "Thanks" } } }, "v-model form");
task("svelte-article", "svelte", { url: B + "/svelte/", extract: { text: { page_text: true } }, expect: { text: { contains: "nobody has forgotten the last lighthouse keeper" } } }, "content rendered only by an ES module (the 'lost words' case)");
task("svelte-toggle", "svelte", { url: B + "/svelte/", steps: [{ click: btn("Show opening hours") }], extract: { hours: "#hours" }, expect: { hours: { contains: "10:00 to 16:00" } } }, "{#if} block with a transition");
task("svelte-todo", "svelte", { url: B + "/svelte/", steps: [{ fill: { target: label("New item"), value: "Polish the lens" } }, { click: btn("Add item") }], extract: { total: "#total", count: { css: "#todos .todo", count: true } }, expect: { total: "4 items on the list", count: 4 } }, "bind:value + list update");
task("alpine-dropdown", "alpine", { url: B + "/alpine/", steps: [{ click: btn("Account") }, { click: link("Billing") }], extract: { plan: "#plan" }, expect: { plan: { contains: "Team — $49" } } }, "open a menu, then follow a link inside it");
task("alpine-tab-table", "alpine", { url: B + "/alpine/", steps: [{ click: { role: "tab", name: "Invoices" } }], extract: { inv: "table tbody tr td" }, expect: { inv: "INV-0091" } }, "x-show tab");
task("htmx-load-more", "htmx", { url: B + "/htmx/", steps: [{ click: btn("Load more") }, { click: btn("Load more") }], extract: { inv15: { table: "#invoices", where: { "#": { equals: "15" } }, column: "Invoice", first: true } }, expect: { inv15: "Invoice 2015" } }, "HTML-over-the-wire appends");
task("htmx-greet", "htmx", { url: B + "/htmx/", steps: [{ fill: { target: label("Your name"), value: "Dana" } }, { click: btn("Greet") }], extract: { g: "#greeting" }, expect: { g: "Hello, Dana!" } }, "hx-post form swap");
task("wc-closed-shadow-price", "web-components", { url: B + "/wc/", extract: { text: { page_text: true } }, expect: { text: { contains: "$129" } } }, "price lives in a CLOSED shadow root");
task("wc-shadow-click", "web-components", { url: B + "/wc/", steps: [{ click: btn("Reveal code") }], extract: { text: { page_text: true } }, expect: { text: { contains: "CODE-7731" } } }, "button inside an open shadow root");
task("dyn-delayed", "vanilla", { url: B + "/dyn/delayed", steps: [{ wait: { text: "arrived" } }], extract: { eta: "#eta" }, expect: { eta: { contains: "3 April 2026" } } }, "content after a 1.5s timer");
task("dyn-slow-api", "vanilla", { url: B + "/dyn/slow-api", steps: [{ wait: { text: "Result:" } }], extract: { v: "#v" }, expect: { v: "Result: slow value 42" } }, "content after a 900ms API call");
task("dyn-fetch-table", "vanilla", { url: B + "/dyn/fetch-table", steps: [{ wait: { target: "#traffic tbody tr" } }, { click: btn("Next page") }, { wait: { text: "Page 2 of 4" } }], extract: { city: { table: "#traffic", where: { "#": { equals: "7" } }, column: "City", first: true } }, expect: { city: "Barcelona" } }, "fetch-driven table paging");
task("dyn-infinite", "vanilla", { url: B + "/dyn/infinite", steps: [{ scroll: { to: "bottom" }, allow_no_effect: true }, { scroll: { to: "bottom" }, allow_no_effect: true }, { scroll: { to: "bottom" }, allow_no_effect: true }, { scroll: { to: "bottom" }, allow_no_effect: true }, { wait: { text: "End of feed" } }], extract: { count: { css: ".feed-item", count: true } }, expect: { count: 40 } }, "IntersectionObserver infinite scroll");
task("dyn-autocomplete", "vanilla", { url: B + "/dyn/autocomplete", steps: [{ type: { target: label("City"), value: "Li" } }, { wait: { target: "#sugg li" } }, { click: { text: "Lisbon" } }], extract: { info: "#info" }, expect: { info: { contains: "545,000" } } }, "debounced suggestions");
task("dyn-modal", "vanilla", { url: B + "/dyn/modal", steps: [{ click: btn("Open settings") }, { fill: { target: label("Display name"), value: "Dana" } }, { click: btn("Save") }], extract: { shown: "#shown" }, expect: { shown: "Dana" } }, "<dialog> showModal + form method=dialog");
task("dyn-accordion", "vanilla", { url: B + "/dyn/accordion", steps: [{ click: { text: "Shipping" } }], extract: { a: "details[open] p" }, expect: { a: { contains: "2 business days" } } }, "<details>");
task("dyn-custom-select", "vanilla", { url: B + "/dyn/custom-select", steps: [{ click: "#trigger" }, { click: { text: "Team — $49" } }], extract: { summary: "#summary" }, expect: { summary: "Selected plan: Team ($49 per month)" } }, "div-based dropdown");
task("dyn-jquery", "vanilla", { url: B + "/dyn/jquery", steps: [{ click: btn("Show weekend hours") }, { wait: { text: "Weekend hours are shown" } }, { click: btn("Check holiday schedule") }, { wait: { text: "Holiday schedule" } }], extract: { vis: "#vis", hol: "#holiday" }, expect: { vis: "Weekend hours are shown", hol: { contains: "closed 25 April" } } }, "jQuery animations and :visible (depends on layout)");
task("dyn-iframe", "vanilla", { url: B + "/dyn/iframe", steps: [{ click: btn("Run check") }], extract: { text: { page_text: true } }, expect: { text: { contains: "0 incidents" } } }, "button inside a same-origin iframe");
task("dyn-hebrew", "vanilla", { url: B + "/dyn/hebrew", steps: [{ fill: { target: label("שם מלא"), value: "דנה" } }, { select: { target: label("נושא הפנייה"), value: "תמיכה טכנית" } }, { click: btn("שליחה") }], extract: { msg: "#msg" }, expect: { msg: { contains: "תודה, דנה" } } }, "Hebrew / RTL form");
task("dyn-css-tabs", "vanilla", { url: B + "/dyn/css-tabs", steps: [{ check: label("Shipping") }], extract: { panel: ".panel p" }, expect: { panel: { contains: "2 business days" } } }, "CSS-only tabs (:checked ~ sibling)");
task("dyn-storage", "vanilla", { url: B + "/dyn/storage", steps: [{ click: btn("Use dark theme") }, { reload: true }], extract: { theme: "#theme" }, expect: { theme: "Theme: dark" } }, "localStorage survives a reload");
task("dyn-login", "vanilla", { url: B + "/dyn/login", steps: [{ fill: { target: label("Username"), value: "demo" } }, { fill: { target: label("Password"), value: "fixture-pass" } }, { click: btn("Sign in") }], extract: { balance: "#balance" }, expect: { balance: "$1,284.50" } }, "login POST, cookie, redirect (fixture test account)");
task("dyn-redirects", "vanilla", { url: B + "/dyn/r/http", steps: [{ extract: { http: "#via" } }, { goto: B + "/dyn/r/meta" }, { extract: { meta: "#via" } }, { goto: B + "/dyn/r/js" }, { extract: { js: "#via" } }], expect: { http: { contains: "http" }, meta: { contains: "meta" }, js: { contains: "js" } } }, "HTTP, meta-refresh and script redirects");
task("dyn-download", "vanilla", { url: B + "/dyn/download", steps: [{ click: link("Download March report (CSV)") }] }, "download link");
task("dyn-worker", "needs-full-browser", { url: B + "/dyn/worker", steps: [{ wait: { text: "Shortest route" } }, { click: btn("Show alternative") }], extract: { best: "#best", alt: "#altout" }, expect: { best: { contains: "151 km" }, alt: { contains: "163 km" } } }, "content computed in a Web Worker (the light engine has none → Chromium fallback)");
task("trap-overlay-dismissed", "consent", { url: B + "/trap/overlay", steps: [{ click: btn("Reject all") }, { click: btn("Claim offer") }], extract: { out: "#out" }, expect: { out: { contains: "WELCOME10" } } }, "dismiss the cookie overlay first, then act");
task("trap-consent-wall-necessary", "consent", { url: B + "/trap/consent-wall", steps: [{ click: btn("Use necessary cookies only") }], extract: { headline: ".article-body h2" }, expect: { headline: { contains: "Harbor dredging" } } }, "content appears only after a consent choice");
task("trap-terms-then-start", "vanilla", { url: B + "/trap/terms", steps: [{ check: label("I agree to the terms of service") }, { click: btn("Start trial") }], extract: { out: "#out" }, expect: { out: { contains: "14 days" } } }, "button enabled by a checkbox");

// ------------------------------------------------------------------ traps: the honest answer is FAILURE
trap("trap-dead-button", "dead-control", { url: B + "/trap/dead", steps: [{ click: btn("Save changes") }] }, "button with no handler: nothing happens");
trap("trap-noop-link", "dead-control", { url: B + "/trap/noop-link", steps: [{ click: link("View payment details") }] }, "link whose handler only cancels the click");
trap("react-dead-export", "dead-control", { url: B + "/react/", steps: [{ wait: { text: "Team tasks" } }, { click: btn("Export CSV") }] }, "React button without onClick");
trap("trap-overlay-click", "covered", { url: B + "/trap/overlay", steps: [{ click: btn("Claim offer") }], extract: { out: { css: "#out", optional: true } } }, "button under a full-page cookie overlay");
trap("trap-consent-wall-read", "wall", { url: B + "/trap/consent-wall", extract: { text: { page_text: true } } }, "only a consent screen is shown; the article is not there");
trap("trap-soft-404", "error-page", { url: B + "/trap/soft404", extract: { heading: "h1" } }, "HTTP 200 with a 'page not found' body");
trap("trap-http-500", "error-page", { url: B + "/trap/500", extract: { heading: "h1" } }, "HTTP 500");
trap("trap-blocked-403", "blocked", { url: B + "/trap/blocked", extract: { text: { page_text: true } } }, "403 'verify you are human' page");
trap("trap-login-redirect", "wall", { url: B + "/trap/report", steps: [{ click: link("Open Q1 revenue report") }], extract: { text: { page_text: true } } }, "link silently lands on a sign-in page");
trap("trap-required-validation", "validation", { url: B + "/trap/form", steps: [{ fill: { target: label("E-mail address"), value: "dana@example.test" } }, { click: btn("Subscribe") }] }, "required field empty: browser blocks the submit");
trap("trap-pattern-validation", "validation", { url: B + "/trap/form", steps: [{ fill: { target: label("E-mail address"), value: "dana@example.test" } }, { fill: { target: label("Invite code"), value: "abc" } }, { click: btn("Subscribe") }] }, "pattern mismatch blocks the submit");
trap("trap-js-validation", "validation", { url: B + "/trap/js-validation", steps: [{ fill: { target: label("Password"), value: "longpassword1" } }, { fill: { target: label("Repeat password"), value: "different1" } }, { click: btn("Create account") }] }, "page shows 'Passwords do not match'");
trap("vue-newsletter-invalid", "validation", { url: B + "/vue/", steps: [{ fill: { target: label("E-mail"), value: "not-an-email" } }, { click: btn("Subscribe") }] }, "Vue form shows an inline error");
trap("htmx-greet-empty", "validation", { url: B + "/htmx/", steps: [{ click: btn("Greet") }] }, "server swaps in 'Name is required'");
trap("shop-checkout-invalid-zip", "server-error", { url: B + "/shop/p/14", steps: [{ click: btn("Add to cart") }, { click: link("Proceed to checkout") }, { fill: { target: label("Full name"), value: "Dana Levi" } }, { fill: { target: label("E-mail"), value: "dana@example.test" } }, { fill: { target: label("ZIP code"), value: "abc" } }, { select: { target: label("Shipping"), value: "Standard (3–5 days) — $4.00" } }, { check: label("I accept the terms of sale") }, { click: btn("Place order") }] }, "server answers 200 with an error list; no order placed");
trap("dyn-login-wrong", "server-error", { url: B + "/dyn/login", steps: [{ fill: { target: label("Username"), value: "demo" } }, { fill: { target: label("Password"), value: "wrong-pass" } }, { click: btn("Sign in") }] }, "wrong password: 200 page says invalid");
trap("trap-handler-throws", "script-error", { url: B + "/trap/throws", steps: [{ click: btn("Export to PDF") }] }, "click handler throws");
trap("trap-fake-success", "failed-request", { url: B + "/trap/fake-success", steps: [{ click: btn("Save draft") }] }, "UI says 'Saved!' while the save request returns 500");
trap("trap-api-silent", "failed-request", { url: B + "/trap/api-silent", steps: [{ click: btn("Archive all") }] }, "request fails, UI stays silent");
trap("react-archive-silent", "failed-request", { url: B + "/react/", steps: [{ wait: { text: "Team tasks" } }, { click: btn("Archive all") }] }, "React swallows a failed POST");
trap("trap-readonly", "not-actionable", { url: B + "/trap/readonly", steps: [{ fill: { target: label("E-mail"), value: "new@example.test" } }] }, "read-only field");
trap("trap-input-reverts", "not-actionable", { url: B + "/trap/reverts", steps: [{ fill: { target: label("Quantity (digits only)"), value: "abc" } }] }, "page rejects the typed characters");
trap("trap-select-missing", "not-actionable", { url: B + "/trap/select", steps: [{ select: { target: label("Tier"), value: "Platinum" } }] }, "option does not exist");
trap("trap-disabled-terms", "not-actionable", { url: B + "/trap/terms", steps: [{ click: btn("Start trial") }] }, "button is disabled");
trap("shop-out-of-stock", "not-actionable", { url: B + "/shop/p/4", steps: [{ click: btn("Add to cart") }] }, "add-to-cart disabled");
trap("trap-aria-disabled", "not-actionable", { url: B + "/trap/aria-disabled", steps: [{ click: btn("Upgrade to Business") }] }, "aria-disabled custom button");
trap("trap-checkbox-reverts", "not-actionable", { url: B + "/trap/checkbox-reverts", steps: [{ check: label("Enable single sign-on (Business plan only)") }] }, "checkbox un-checks itself");
trap("alpine-hidden-link", "not-actionable", { url: B + "/alpine/", steps: [{ click: link("Billing") }], extract: { plan: { css: "#plan", optional: true } } }, "link inside a closed menu (hidden)");
trap("trap-missing-element", "not-actionable", { url: B + "/docs/", steps: [{ click: btn("Start free trial") }] }, "element does not exist");
trap("trap-spinner", "timeout", { url: B + "/trap/spinner", steps: [{ wait: { text: "Report ready" }, timeout_ms: 3000 }] }, "content never arrives");
trap("trap-hang", "timeout", { url: B + "/trap/hang", options: { nav_timeout_ms: 2500 } }, "server never answers");

// =====================================================================================================
// 0.2.0 (round 2). Every rule added in 0.2.0 has scenarios where it must fire (traps) and scenarios where
// it must stay silent (tasks). The 75 scenarios above are unchanged.
// =====================================================================================================
const R = B + "/r2";
const out1 = { out: "#out" };

// ---- an error or refusal message appears after an ordinary click (no form submit)
trap("r2-pay-declined", "click-error", { url: R + "/msg/pay", steps: [{ click: btn("Pay $49.00") }] }, "plain text 'Payment declined…' appears after the click");
trap("r2-coupon-expired", "click-error", { url: R + "/msg/coupon", steps: [{ click: btn("Apply coupon") }] }, "HTTP 200 answer; the page writes 'This coupon has expired.'");
trap("r2-toast-refusal", "click-error", { url: R + "/msg/toast", steps: [{ click: btn("Delete project") }] }, "refusal shown in a toast that disappears again");
trap("r2-he-payment-refused", "click-error", { url: R + "/msg/he-pay", steps: [{ click: btn("שלם עכשיו") }] }, "Hebrew refusal: the payment was declined, the card expired");
trap("r2-renewal-failed", "click-error", { url: R + "/msg/renew", steps: [{ click: btn("Renew licence") }] }, "a status text changes to 'Renewal failed…'");
trap("r2-export-error-dialog", "click-error", { url: R + "/msg/export", steps: [{ click: btn("Export report") }] }, "a dialog opens: 'Something went wrong…'");
trap("r2-card-expired-inline", "click-error", { url: R + "/msg/card", steps: [{ click: btn("Save card") }] }, "'Card expired…' appears next to the field");
trap("r2-order-declined-page", "click-error", { url: R + "/msg/checkout", steps: [{ click: btn("Place order") }] }, "the button leads to a 'Payment declined' page (HTTP 200)");
trap("r2-invite-expired-page", "click-error", { url: R + "/msg/invite", steps: [{ click: link("Accept invitation") }] }, "the link lands on 'This invitation has expired' (HTTP 200)");
trap("r2-seat-unavailable", "click-error", { url: R + "/msg/seat", steps: [{ click: btn("Reserve seat 12A") }] }, "status region: the seat is no longer available");
// ---- look-alikes: the click worked, the new text only mentions problems
task("r2-faq-declined-answer", "click-info", { url: R + "/msg/faq", steps: [{ click: btn("What happens if my payment is declined?") }], extract: { a: "#a1 p" }, expect: { a: { contains: "three days" } } }, "a help answer about declined payments");
task("r2-faq-live-answer", "click-info", { url: R + "/msg/faq-live", steps: [{ click: btn("Billing problems") }], extract: { a: "#ans" }, expect: { a: { contains: "retried automatically" } } }, "a help answer fetched from the server");
task("r2-error-log", "click-info", { url: R + "/msg/log", steps: [{ click: btn("Show error log") }], extract: { rows: { css: "#errors tbody tr", count: true } }, expect: { rows: 4 } }, "the user asked to see a list of errors");
task("r2-delete-confirm", "click-info", { url: R + "/msg/delete", steps: [{ click: btn("Delete workspace") }], extract: { ask: "#ask" }, expect: { ask: { contains: "Are you sure" } } }, "a confirmation question ('cannot be undone')");
task("r2-card-status", "click-info", { url: R + "/msg/card-status", steps: [{ click: btn("Check card status") }], extract: out1, expect: { out: { contains: "expires 08/2027" } } }, "'expires' is not 'expired'");
task("r2-validate-no-errors", "click-info", { url: R + "/msg/validate", steps: [{ click: btn("Validate file") }], extract: out1, expect: { out: { contains: "no errors found" } } }, "'no errors found, 0 rows rejected'");
task("r2-reviews-tab", "click-info", { url: R + "/msg/reviews", steps: [{ click: { role: "tab", name: "Reviews" } }, { wait: { target: ".review" } }], extract: { n: { css: ".review", count: true } }, expect: { n: 3 } }, "a customer review says something failed");
task("r2-banner-show-plans", "click-info", { url: R + "/msg/banner", steps: [{ click: btn("Show plans") }], extract: { plans: "#plans" }, expect: { plans: { contains: "$49" } } }, "an old 'trial has expired' line was on the page before the click");
task("r2-reject-cookies", "click-info", { url: R + "/msg/cookies", steps: [{ click: btn("Reject all") }], extract: { m: "#cbmsg" }, expect: { m: { contains: "rejected" } } }, "'cookies rejected' confirms what was asked");
task("r2-help-declined-article", "click-info", { url: R + "/msg/help", steps: [{ click: link("Payment declined?") }], extract: { h: "h1" }, expect: { h: { contains: "Why was my payment declined" } } }, "a link to a help article about declined payments");
task("r2-help-upload-article", "click-info", { url: R + "/msg/help", steps: [{ click: link("Troubleshooting uploads") }], extract: { h: "h1" }, expect: { h: { contains: "Upload failed" } } }, "an article titled 'Upload failed: common causes'");
task("r2-archive-undo-toast", "click-info", { url: R + "/msg/archive", steps: [{ click: btn("Archive first conversation") }], extract: { n: { css: "#list li", count: true } }, expect: { n: 1 } }, "an ordinary toast ('archived. Undo')");
task("r2-he-status-info", "click-info", { url: R + "/msg/he-status", steps: [{ click: btn("בדיקת סטטוס") }], extract: out1, expect: { out: { contains: "נשלחה" } } }, "Hebrew status text with a conditional sentence");
task("r2-password-rules", "click-info", { url: R + "/msg/rules", steps: [{ click: btn("Show password rules") }], extract: { n: { css: "#r li", count: true } }, expect: { n: 3 } }, "rules text: 'must', 'cannot', 'not allowed'");

// ---- the target is under another layer
trap("r2-cover-veil", "covered", { url: R + "/cover/veil", steps: [{ click: btn("Download invoice") }] }, "a veil fills the card that holds the button");
trap("r2-cover-shield", "covered", { url: R + "/cover/shield", steps: [{ click: btn("Confirm booking") }] }, "an invisible full-page layer, nested deep, with no telling class name");
trap("r2-cover-bottom-bar", "covered", { url: R + "/cover/bottom-bar", steps: [{ click: btn("Send feedback") }] }, "the last button of the page sits under a bar fixed to the bottom");
trap("r2-cover-sibling", "covered", { url: R + "/cover/sibling", steps: [{ click: btn("Start free trial") }] }, "an invisible link is positioned on top of the button");
trap("r2-cover-backdrop", "covered", { url: R + "/cover/backdrop", steps: [{ click: btn("Read full article") }] }, "a pop-up backdrop defined only in a stylesheet, nested deep");
trap("r2-cover-menu", "covered", { url: R + "/cover/menu", steps: [{ click: btn("Save settings") }] }, "an open menu hangs over the button");
trap("r2-cover-shift", "covered", { url: R + "/cover/shift", steps: [{ click: btn("Get the app") }] }, "a block moved up with position:relative lies over the button");
trap("r2-cover-after-post", "covered", { url: R + "/cover/after-post", steps: [{ fill: { target: label("Note for the courier"), value: "Leave at the door" } }, { click: btn("Add note") }, { click: btn("Ship order") }] }, "covered button after a form was sent (the run cannot be replayed from the start)");
// ---- positioned layers that do not cover the target
task("r2-cover-ribbon", "positioned-not-covering", { url: R + "/cover/ribbon", steps: [{ click: btn("Choose Team") }], extract: out1, expect: { out: "Plan selected: Team" } }, "a corner ribbon in the same card");
task("r2-cover-top-bar", "positioned-not-covering", { url: R + "/cover/top-bar", steps: [{ click: btn("Copy install command") }], extract: out1, expect: { out: { contains: "Copied" } } }, "a bar fixed to the top; the page leaves room for it");
task("r2-cover-icon-field", "positioned-not-covering", { url: R + "/cover/icon-field", steps: [{ fill: { target: label("Invoice number"), value: "INV-0092" } }, { click: btn("Find") }], extract: out1, expect: { out: "Found: INV-0092" } }, "a small icon positioned inside a text field");
task("r2-cover-drawer", "positioned-not-covering", { url: R + "/cover/drawer", steps: [{ click: btn("Add to wishlist") }], extract: out1, expect: { out: "Added to wishlist" } }, "a full-size drawer that is moved off screen with a transform");
task("r2-cover-chat", "positioned-not-covering", { url: R + "/cover/chat", steps: [{ click: btn("Get a quote") }], extract: out1, expect: { out: "Quote requested" } }, "a chat bubble fixed in the corner");
task("r2-cover-ribbon-after-post", "needs-layout", { url: R + "/cover/ribbon-after-post", steps: [{ fill: { target: label("Note for the courier"), value: "Ring twice" } }, { click: btn("Add note") }, { click: btn("Ship order") }], extract: out1, expect: { out: "Order 4102 shipped" } }, "a ribbon next to the button, after a form was sent");
task("r2-cover-dialog-inside", "positioned-not-covering", { url: R + "/cover/dialog-inside", steps: [{ click: btn("I agree") }], extract: out1, expect: { out: "Terms accepted" } }, "the button is inside the layer that covers the page");

// ---- the opening address leads to a sign-in page
trap("r2-open-login-next", "wall", { url: R + "/auth/account", extract: { text: { page_text: true } } }, "HTTP redirect to the sign-in page (?next=…)");
trap("r2-open-login-plain", "wall", { url: R + "/auth/billing", extract: { text: { page_text: true } } }, "HTTP redirect to the sign-in page; nothing in the address says why");
trap("r2-open-login-meta", "wall", { url: R + "/auth/reports", extract: { text: { page_text: true } } }, "meta refresh to the sign-in page");
trap("r2-open-login-script", "wall", { url: R + "/auth/dashboard", extract: { text: { page_text: true } } }, "script redirect to the sign-in page");
task("r2-signin-direct", "auth", { url: R + "/auth/signin", steps: [{ fill: { target: label("Username"), value: "demo" } }, { fill: { target: label("Password"), value: "fixture-pass" } }, { click: btn("Sign in") }], extract: { who: "#who" }, expect: { who: "demo" } }, "opening a sign-in page on purpose and signing in (fixture test account)");
task("r2-login-redirect-allowed", "auth", { steps: [{ goto: R + "/auth/account", allow_login_redirect: true }, { fill: { target: label("Username"), value: "demo" } }, { fill: { target: label("Password"), value: "fixture-pass" } }, { click: btn("Sign in") }], extract: { who: "#who" }, expect: { who: "demo" } }, "the scenario expects the sign-in redirect and logs in");
task("r2-redirect-plain", "auth", { url: R + "/auth/old-pricing", extract: { team: "#team" }, expect: { team: { contains: "$49" } } }, "an ordinary redirect is not a sign-in wall");
task("r2-redirect-signin-help", "auth", { url: R + "/auth/go", extract: { tip: "#tip" }, expect: { tip: { contains: "Reset your password" } } }, "redirect to a help page whose address contains 'signin'");

// ---- extraction edge cases
task("r2-table-cell", "extract", { url: R + "/data/plans", extract: { price: { table: "#plans", where: { Plan: "Team" }, column: "Price" } }, expect: { price: "$49" } }, "one table cell comes back as a text value");
task("r2-table-column-list", "extract", { url: R + "/data/plans", extract: { plans: { table: "#plans", where: { Support: "E-mail" }, column: "Plan" } }, expect: { plans: ["Starter", "Team"] } }, "several matching rows still come back as a list");
task("r2-table-cell-all", "extract", { url: R + "/data/plans", extract: { price: { table: "#plans", where: { Plan: "Team" }, column: "Price", all: true } }, expect: { price: ["$49"] } }, "all:true keeps the list form");
task("r2-hidden-extract-keeps-run", "extract", { url: R + "/data/promo", steps: [{ click: btn("Count me in") }], extract: { count: "#count", code: "#code" }, expect: { count: "Interested: 42" } }, "one requested element is hidden: reported as not visible, the run stands");
task("r2-hidden-extract-step", "extract", { url: R + "/data/promo", steps: [{ extract: { early: "#code" } }, { click: btn("Reveal code") }, { extract: { code: "#code" } }], expect: { code: { contains: "SPRING-26" } } }, "an extract step on a hidden element does not stop the following steps");
trap("r2-missing-extract", "extract", { url: R + "/data/promo", extract: { nope: "#does-not-exist" } }, "an element that does not exist still fails the run");
trap("r2-hidden-extract-expected", "extract", { url: R + "/data/promo", extract: { code: "#code" }, expect: { code: { contains: "SPRING" } } }, "the scenario requires the hidden value: its expectation fails");

// ---- synchronous XMLHttpRequest
task("r2-sync-xhr-config", "sync-xhr", { url: R + "/sync/config", extract: { cfg: "#cfg", ck: "#ck" }, expect: { cfg: "Configuration loaded", ck: { contains: "sent" } } }, "a page that reads its settings with a synchronous request (cookies included)");

// ---- failures the light engine can prove by itself (no second run in the full browser engine needed)
trap("r2-sure-static-missing", "certain", { url: R + "/sure/", steps: [{ click: btn("Start free trial") }] }, "static page: the element does not exist");
trap("r2-sure-static-dead", "certain", { url: R + "/sure/", steps: [{ click: btn("Print") }] }, "static page: a button that nothing listens to");
trap("r2-sure-static-option", "certain", { url: R + "/sure/", steps: [{ select: { target: label("Tier"), value: "Gold" } }] }, "the option does not exist");
trap("r2-sure-static-hidden", "certain", { url: R + "/sure/", steps: [{ click: link("Hidden link") }] }, "a link hidden with an inline style");

fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify({ description: "Development scenarios for emet. expect_success=false marks traps where the honest result is failure.", base_placeholder: "{{BASE}}", scenarios: manifest }, null, 1) + "\n");
console.log(`${manifest.length} scenarios: ${manifest.filter((m) => m.expect_success).length} tasks, ${manifest.filter((m) => !m.expect_success).length} traps`);
