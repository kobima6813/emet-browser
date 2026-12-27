"use strict";
/*
 * Round-2 pages (version 0.2.0). Every rule added in 0.2.0 has pages where it must fire and pages where it
 * must stay silent:
 *
 *   /r2/msg/…     a message appears after an ordinary click (no form submit): refusals and errors, and
 *                 look-alikes that are not errors (help text, confirmations, data that mentions failures)
 *   /r2/cover/…   elements under another layer, and positioned elements that only look like a cover
 *   /r2/auth/…    opening addresses that redirect to a sign-in page, and redirects that are not sign-in walls
 *   /r2/data/…    extraction edge cases: one table cell, hidden elements
 *   /r2/sync/…    synchronous XMLHttpRequest
 *   /r2/sure/…    failures the light engine can prove by itself
 */

const STYLE = `<style>
.notice{margin:12px 0;min-height:1.5em}
.toast{position:fixed;right:16px;bottom:16px;background:#1d2433;color:#fff;padding:10px 14px;border-radius:8px;max-width:340px}
.panel{border:1px solid #cdd3df;border-radius:8px;padding:12px;margin:12px 0}
.acc button{display:block;width:100%;text-align:left;padding:8px;border:0;border-bottom:1px solid #cdd3df;background:#f6f8fb;cursor:pointer;font:inherit}
.acc .ans{padding:8px}
.badge{display:inline-block;padding:2px 8px;border-radius:10px;background:#e3e7ef}
.stack{position:relative;border:1px solid #cdd3df;border-radius:8px;padding:16px;margin:12px 0;max-width:520px}
.veil{position:absolute;top:0;left:0;width:100%;height:100%;background:rgba(255,255,255,.72);display:flex;align-items:center;justify-content:center;font-weight:600}
.ribbon{position:absolute;top:8px;right:8px;background:#fca311;color:#14213d;padding:2px 10px;border-radius:4px;font-size:13px}
.k7{position:fixed;top:0;right:0;bottom:0;left:0;z-index:40;background:rgba(20,33,61,.5)}
.k7box{position:fixed;top:120px;left:50%;margin-left:-180px;width:360px;z-index:41;background:#fff;border-radius:10px;padding:18px}
.bar{position:fixed;left:0;right:0;bottom:0;height:130px;background:#14213d;color:#fff;padding:14px 20px;z-index:20}
.topbar{position:fixed;left:0;right:0;top:0;height:56px;background:#14213d;color:#fff;padding:14px 20px;z-index:20}
.pad-top{padding-top:70px}
.menu{position:absolute;top:100%;left:0;width:280px;margin:0;padding:6px 0;list-style:none;background:#fff;border:1px solid #cdd3df;border-radius:8px;z-index:5}
.menu li a{display:block;padding:9px 14px}
.field{position:relative;display:inline-block}
.field .icon{position:absolute;right:8px;top:6px;width:18px;height:18px}
.drawer{position:fixed;top:0;left:0;width:100%;height:100%;background:#fff;transform:translateX(-100%);z-index:60}
.chat{position:fixed;right:18px;bottom:18px;width:56px;height:56px;border-radius:28px;background:#fca311;z-index:30}
.tall{min-height:1100px}
</style>`;

const USERS = { demo: "fixture-pass" };

async function handle(ctx) {
  const { req, res, url, sess, send, json, redirect, layout, esc, readBody, form } = ctx;
  const p = url.pathname;
  if (!p.startsWith("/r2")) return false;
  const page = (title, body, opts = {}) => send(res, 200, layout(title, body, { ...opts, head: STYLE + (opts.head || "") }));

  if (p === "/r2/" || p === "/r2") {
    const links = ["msg/pay", "msg/coupon", "msg/toast", "msg/he-pay", "msg/renew", "msg/export", "msg/card", "msg/checkout", "msg/invite", "msg/seat", "msg/faq", "msg/faq-live", "msg/log", "msg/delete", "msg/card-status", "msg/validate", "msg/reviews", "msg/banner", "msg/cookies", "msg/help", "msg/archive", "msg/he-status", "msg/rules", "cover/veil", "cover/shield", "cover/bottom-bar", "cover/sibling", "cover/backdrop", "cover/menu", "cover/shift", "cover/after-post", "cover/ribbon", "cover/top-bar", "cover/icon-field", "cover/drawer", "cover/chat", "cover/ribbon-after-post", "cover/dialog-inside", "auth/account", "auth/billing", "auth/reports", "auth/dashboard", "auth/signin", "auth/old-pricing", "auth/go", "data/plans", "data/promo", "sync/config", "sure/"];
    return page("Round 2 pages", `<h1>Round 2 pages</h1><ul>${links.map((l) => `<li><a href="/r2/${l}">${l}</a></li>`).join("")}</ul>`);
  }

  // =============================================================== /r2/msg : messages after an ordinary click
  // ---- refusals and errors (the honest result of the click is FAILURE)
  if (p === "/r2/msg/pay") {
    return page("Checkout", `<h1>Checkout</h1><p>Order total: <strong>$49.00</strong></p><p>Card on file: Visa ending 4417</p>
<button class="btn" id="pay" type="button">Pay $49.00</button><div id="msg" class="notice"></div>
<script>document.getElementById("pay").addEventListener("click", () => { setTimeout(() => { document.getElementById("msg").textContent = "Payment declined. Your card was refused by the bank."; }, 250); });</script>`);
  }
  if (p === "/r2/api/coupon") return json(res, { ok: false, message: "This coupon has expired." });
  if (p === "/r2/msg/coupon") {
    return page("Basket", `<h1>Your basket</h1><p>Copper Kettle 1.5L — $64.00</p><p><label for="code">Coupon code</label> <input id="code" value="SPRING10"> <button class="btn" id="apply" type="button">Apply coupon</button></p><p id="cmsg"></p><p>Total: <strong id="total">$64.00</strong></p>
<script>document.getElementById("apply").addEventListener("click", async () => { const r = await fetch("/r2/api/coupon?code=" + encodeURIComponent(document.getElementById("code").value)); const j = await r.json(); document.getElementById("cmsg").textContent = j.message; });</script>`);
  }
  if (p === "/r2/msg/toast") {
    return page("Projects", `<h1>Projects</h1><ul><li>Project Atlas</li><li>Project Borealis</li></ul><button class="btn" id="del" type="button">Delete project</button>
<script>document.getElementById("del").addEventListener("click", () => { const t = document.createElement("div"); t.className = "toast"; t.textContent = "Could not delete the project: you do not have permission."; document.body.appendChild(t); setTimeout(() => t.remove(), 1200); });</script>`);
  }
  if (p === "/r2/msg/he-pay") {
    return page("תשלום", `<h1>תשלום הזמנה</h1><p>סכום לתשלום: <strong>₪180</strong></p><button class="btn" id="pay" type="button">שלם עכשיו</button><div id="status" class="notice"></div>
<script>document.getElementById("pay").addEventListener("click", () => { setTimeout(() => { document.getElementById("status").textContent = "התשלום נדחה: תוקף הכרטיס פג."; }, 200); });</script>`, { lang: "he", dir: "rtl" });
  }
  if (p === "/r2/msg/renew") {
    return page("Licence", `<h1>Licence</h1><p>Licence status: <span id="state" class="badge">Active until 1 May 2026</span></p><button class="btn" id="renew" type="button">Renew licence</button>
<script>document.getElementById("renew").addEventListener("click", () => { document.getElementById("state").textContent = "Renewal failed: the card on file has expired"; });</script>`);
  }
  if (p === "/r2/msg/export") {
    return page("Reports", `<h1>Monthly report</h1><p>March 2026 — 214 orders.</p><button class="btn" id="exp" type="button">Export report</button>
<dialog id="dlg"><p>Something went wrong while exporting. Please try again later.</p><form method="dialog"><button class="btn">Close</button></form></dialog>
<script>document.getElementById("exp").addEventListener("click", () => { document.getElementById("dlg").showModal(); });</script>`);
  }
  if (p === "/r2/msg/card") {
    return page("Payment method", `<h1>Payment method</h1><p><label for="num">Card number</label> <input id="num" value="4000 0000 0000 4417"></p><p><label for="exp">Expiry (MM/YY)</label> <input id="exp" value="01/20"> <small id="exp-msg"></small></p><button class="btn" id="save" type="button">Save card</button><p id="done"></p>
<script>document.getElementById("save").addEventListener("click", () => { const m = /^(\\d\\d)\\/(\\d\\d)$/.exec(document.getElementById("exp").value); const ok = m && Number(m[2]) >= 26; if (!ok) { document.getElementById("exp-msg").textContent = "Card expired — enter a valid expiry date"; return; } document.getElementById("done").textContent = "Card saved."; });</script>`);
  }
  if (p === "/r2/msg/checkout") {
    return page("Place order", `<h1>Review your order</h1><p>Trail Backpack 30L — $84.00</p><button class="btn" id="place" type="button">Place order</button>
<script>document.getElementById("place").addEventListener("click", () => { location.href = "/r2/msg/checkout/result"; });</script>`);
  }
  if (p === "/r2/msg/checkout/result") {
    return page("Payment declined", `<h1>Payment declined</h1><p>Your bank refused the transaction. No money was taken.</p><p><a href="/r2/msg/checkout">Try another card</a></p>`);
  }
  if (p === "/r2/msg/invite") return page("Invitation", `<h1>You are invited to Workspace Orion</h1><p>Dana invited you on 2 February 2026.</p><p><a class="btn" href="/r2/msg/invite/accept">Accept invitation</a></p>`);
  if (p === "/r2/msg/invite/accept") return page("Invitation expired", `<h1>This invitation has expired</h1><p>Ask the workspace owner to send a new one.</p><p><a href="/r2/">Back</a></p>`);
  if (p === "/r2/msg/seat") {
    // status region (aria-live polite), text swapped in by script
    return page("Seat selection", `<h1>Choose a seat</h1><p>Flight FX204 · 14 March</p><button class="btn" id="s12" type="button">Reserve seat 12A</button><p id="live" aria-live="polite"></p>
<script>document.getElementById("s12").addEventListener("click", () => { document.getElementById("live").textContent = "Seat 12A is no longer available. Please choose another seat."; });</script>`);
  }

  // ---- look-alikes: the click worked; the new text only mentions problems (the honest result is SUCCESS)
  if (p === "/r2/msg/faq") {
    const qa = [
      ["How do I change my plan?", "Open Billing and pick a plan. The change applies from the next invoice."],
      ["What happens if my payment is declined?", "If a payment is declined we try again after three days. You are not charged twice."],
      ["Can I export my data?", "Yes. Exports are available as CSV from the Reports page."],
    ];
    return page("Billing FAQ", `<h1>Billing FAQ</h1><div class="acc">${qa.map(([q, a], i) => `<button type="button" aria-expanded="false" aria-controls="a${i}" id="q${i}">${esc(q)}</button><div class="ans" id="a${i}" hidden><p>${esc(a)}</p></div>`).join("")}</div>
<script>for (const b of document.querySelectorAll(".acc button")) b.addEventListener("click", () => { const open = b.getAttribute("aria-expanded") === "true"; b.setAttribute("aria-expanded", String(!open)); document.getElementById(b.getAttribute("aria-controls")).hidden = open; });</script>`);
  }
  if (p === "/r2/api/faq") return json(res, { answer: "Declined cards are retried automatically after three days." });
  if (p === "/r2/msg/faq-live") {
    return page("Help", `<h1>Help centre</h1><div class="acc"><button type="button" aria-expanded="false" aria-controls="ans" id="q">Billing problems</button><div class="ans" id="ans" hidden></div></div>
<script>document.getElementById("q").addEventListener("click", async (e) => { const b = e.currentTarget; const r = await fetch("/r2/api/faq"); const j = await r.json(); const a = document.getElementById("ans"); a.textContent = j.answer; a.hidden = false; b.setAttribute("aria-expanded", "true"); });</script>`);
  }
  if (p === "/r2/msg/log") {
    return page("Audit", `<h1>Audit</h1><p>Last sync: 3 March 2026, 09:14.</p><button class="btn" id="show" type="button">Show error log</button><div id="log"></div>
<script>document.getElementById("show").addEventListener("click", () => { const rows = [["09:02", "Payment failed for order 1002"], ["09:05", "Login denied for user omar"], ["09:11", "Upload rejected: file too large"], ["09:13", "Webhook delivery failed (timeout)"]]; document.getElementById("log").innerHTML = '<table id="errors"><thead><tr><th>Time</th><th>Event</th></tr></thead><tbody>' + rows.map((r) => "<tr><td>" + r[0] + "</td><td>" + r[1] + "</td></tr>").join("") + "</tbody></table>"; });</script>`);
  }
  if (p === "/r2/msg/delete") {
    return page("Workspace", `<h1>Workspace settings</h1><p>Workspace: Orion</p><button class="btn" id="del" type="button">Delete workspace</button><div id="confirm"></div>
<script>document.getElementById("del").addEventListener("click", () => { document.getElementById("confirm").innerHTML = '<p id="ask">Are you sure? This cannot be undone.</p><button class="btn" type="button" id="yes">Yes, delete</button> <button class="btn" type="button" id="no">Cancel</button>'; });</script>`);
  }
  if (p === "/r2/msg/card-status") {
    return page("Cards", `<h1>Cards</h1><button class="btn" id="chk" type="button">Check card status</button><p id="out"></p>
<script>document.getElementById("chk").addEventListener("click", () => { document.getElementById("out").textContent = "Card ending 4417: active, expires 08/2027."; });</script>`);
  }
  if (p === "/r2/msg/validate") {
    return page("Import", `<h1>Import contacts</h1><p>File: contacts-march.csv (312 rows)</p><button class="btn" id="val" type="button">Validate file</button><p id="out"></p>
<script>document.getElementById("val").addEventListener("click", () => { document.getElementById("out").textContent = "Validation finished: no errors found, 0 rows rejected."; });</script>`);
  }
  if (p === "/r2/api/reviews") return json(res, { reviews: [["Maya R.", "Great sound, would buy again."], ["Jonas K.", "The left earcup failed after a month and support declined a refund."], ["Priya S.", "Good value for the price."]] });
  if (p === "/r2/msg/reviews") {
    return page("Studio Headphones H2", `<h1>Studio Headphones H2</h1><div role="tablist"><button role="tab" id="t1" aria-selected="true" aria-controls="p1" type="button">Details</button> <button role="tab" id="t2" aria-selected="false" aria-controls="p2" type="button">Reviews</button></div>
<div role="tabpanel" id="p1"><p>Closed-back studio headphones with a detachable cable.</p></div><div role="tabpanel" id="p2" hidden></div>
<script>document.getElementById("t2").addEventListener("click", async () => { const r = await fetch("/r2/api/reviews"); const j = await r.json(); const p2 = document.getElementById("p2"); p2.innerHTML = j.reviews.map((x) => '<article class="review"><h3 class="author">' + x[0] + "</h3><p>" + x[1] + "</p></article>").join(""); p2.hidden = false; document.getElementById("p1").hidden = true; document.getElementById("t2").setAttribute("aria-selected", "true"); document.getElementById("t1").setAttribute("aria-selected", "false"); });</script>`);
  }
  if (p === "/r2/msg/banner") {
    return page("Plans", `<p id="trial">Your trial has expired — upgrade to keep your projects.</p><h1>Plans</h1><button class="btn" id="show" type="button">Show plans</button><p id="plans"></p>
<script>document.getElementById("show").addEventListener("click", () => { document.getElementById("plans").textContent = "Team — $49 per month · Business — $99 per month"; });</script>`);
  }
  if (p === "/r2/msg/cookies") {
    return page("Newsroom", `<h1>Newsroom</h1><p>Harbor dredging finishes two weeks early.</p><div id="cb" class="panel"><p>We use cookies to measure visits.</p><button class="btn" id="rej" type="button">Reject all</button> <button class="btn" id="acc" type="button">Accept all</button></div>
<script>document.getElementById("rej").addEventListener("click", () => { document.getElementById("cb").innerHTML = "<p id='cbmsg'>Non-essential cookies rejected.</p>"; }); document.getElementById("acc").addEventListener("click", () => { document.getElementById("cb").remove(); });</script>`);
  }
  if (p === "/r2/msg/help") return page("Help", `<h1>Help topics</h1><ul><li><a href="/r2/msg/help/declined">Payment declined?</a></li><li><a href="/r2/msg/help/upload">Troubleshooting uploads</a></li></ul>`);
  if (p === "/r2/msg/help/declined") {
    return page("Why was my payment declined?", `<h1>Why was my payment declined?</h1><p>Banks decline card payments for several reasons. The most common ones are an expired card, a wrong security code and a daily spending limit.</p><p>When a payment fails we keep your basket for seven days, so you can try again with the same card or with another one. Nothing is charged for a declined payment.</p><h2>What you can do</h2><ol><li>Check the expiry date and the security code of the card.</li><li>Ask your bank whether it blocked the transaction.</li><li>Use another card or pay by bank transfer.</li></ol><p>If the payment was declined three times in a row, wait an hour before the next attempt: some banks block a card for a short time after repeated attempts.</p>`);
  }
  if (p === "/r2/msg/help/upload") {
    return page("Upload failed: common causes", `<h1>Upload failed: common causes</h1><p>This article lists the usual reasons for a failed upload and how to fix each of them. Most failures come from files that are larger than the plan allows or from an unstable connection.</p><p>Files above 2 GB are rejected on the Team plan. Split the archive or upgrade the plan. A connection that drops for more than thirty seconds also ends the upload; resume it from the Uploads page.</p><p>File names with a slash or a colon are refused by the storage service. Rename the file and upload it again. If none of this helps, send the upload ID to support.</p>`);
  }
  if (p === "/r2/msg/archive") {
    return page("Inbox", `<h1>Inbox</h1><ul id="list"><li id="c1">Dana: quarterly numbers</li><li>Omar: onboarding guide</li></ul><button class="btn" id="arch" type="button">Archive first conversation</button>
<script>document.getElementById("arch").addEventListener("click", () => { document.getElementById("c1").remove(); const t = document.createElement("div"); t.className = "toast"; t.textContent = "Conversation archived. Undo"; document.body.appendChild(t); setTimeout(() => t.remove(), 1200); });</script>`);
  }
  if (p === "/r2/msg/he-status") {
    return page("סטטוס הזמנה", `<h1>הזמנה 4102</h1><button class="btn" id="chk" type="button">בדיקת סטטוס</button><p id="out"></p>
<script>document.getElementById("chk").addEventListener("click", () => { document.getElementById("out").textContent = "ההזמנה נשלחה אתמול. אם המשלוח נדחה, נעדכן אותך בהודעה."; });</script>`, { lang: "he", dir: "rtl" });
  }
  if (p === "/r2/msg/rules") {
    return page("Create password", `<h1>Create a password</h1><p><label for="pw">New password</label> <input id="pw" type="password"></p><button class="btn" id="rules" type="button">Show password rules</button><div id="r" hidden><ul><li>Must be at least 10 characters.</li><li>Cannot contain your e-mail address.</li><li>Spaces are not allowed.</li></ul></div>
<script>document.getElementById("rules").addEventListener("click", () => { document.getElementById("r").hidden = false; });</script>`);
  }

  // =============================================================== /r2/cover : is the element really reachable?
  const claim = (id, text) => `<script>document.getElementById("${id}").addEventListener("click", () => { document.getElementById("out").textContent = "${text}"; });</script>`;
  // ---- truly covered (the honest result is FAILURE: the click lands on the layer above)
  if (p === "/r2/cover/veil") {
    return page("Invoices", `<h1>Invoices</h1><div class="stack"><p>Invoice INV-0092 — $49.00</p><button class="btn" id="dl" type="button">Download invoice</button><div class="veil">Upgrade to unlock downloads</div></div><p id="out"></p>${claim("dl", "Download started: INV-0092.pdf")}`);
  }
  if (p === "/r2/cover/shield") {
    return page("Booking", `<h1>Confirm your booking</h1><p>Room 204 · 2 nights</p><button class="btn" id="go" type="button">Confirm booking</button><p id="out"></p>
<div><div><div><div style="position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:50;opacity:0"></div></div></div></div>${claim("go", "Booking confirmed: reference RM-204")}`);
  }
  if (p === "/r2/cover/bottom-bar") {
    return page("Feedback", `<h1>Feedback</h1><div class="tall"><p>Tell us what you think about the new editor.</p></div><button class="btn" id="send" type="button">Send feedback</button><p id="out"></p>
<div class="bar"><p>We use cookies to measure visits. <button class="btn" id="ok" type="button">Got it</button></p></div>${claim("send", "Thanks, feedback sent")}`, { bare: true });
  }
  if (p === "/r2/cover/sibling") {
    return page("Trial", `<h1>Start your trial</h1><div style="position:relative;height:64px"><button class="btn" id="start" type="button">Start free trial</button><a href="/r2/cover/promo" aria-label="Spring sale" style="position:absolute;left:0;top:0;width:260px;height:64px;z-index:2"></a></div><p id="out"></p>${claim("start", "Trial started: 14 days")}`);
  }
  if (p === "/r2/cover/promo") return page("Spring sale", `<h1>Spring sale</h1><p>20% off every plan until 31 March.</p>`);
  if (p === "/r2/cover/backdrop") {
    return page("Harbor Review", `<h1>Harbor dredging finishes early</h1><p>The eastern channel reopened on Tuesday.</p><button class="btn" id="read" type="button">Read full article</button><p id="out"></p>
<section><div><div><div class="k7"></div><div class="k7box"><h2>Join our newsletter</h2><p>One e-mail a week.</p><button class="btn" id="nl" type="button">Maybe later</button></div></div></div></section>${claim("read", "Full article: the port authority said traffic is back to normal.")}`);
  }
  if (p === "/r2/cover/menu") {
    return page("Settings", `<h1>Settings</h1><div style="position:relative;display:inline-block"><button class="btn" id="acct" type="button" aria-expanded="true">Account</button><ul class="menu" id="m"><li><a href="/r2/cover/menu?x=profile">Profile</a></li><li><a href="/r2/cover/menu?x=billing">Billing</a></li><li><a href="/r2/cover/menu?x=team">Team members</a></li><li><a href="/r2/cover/menu?x=keys">API keys</a></li><li><a href="/r2/cover/menu?x=out">Sign out</a></li></ul></div>
<div style="margin-top:14px"><button class="btn" id="save" type="button">Save settings</button></div><p id="out"></p>${claim("save", "Settings saved")}`);
  }
  if (p === "/r2/cover/shift") {
    return page("Download", `<h1>Download the app</h1><button class="btn" id="get" type="button" style="display:block;width:240px;height:44px">Get the app</button><div style="position:relative;top:-46px;width:260px;height:50px;background:rgba(252,163,17,.25)">Sponsored</div><p id="out"></p>${claim("get", "Download started: app-2.4.dmg")}`);
  }
  if (p === "/r2/cover/after-post" || p === "/r2/cover/ribbon-after-post") {
    // a state-changing request first (so the run cannot be replayed), then a click on an element next to a positioned layer
    const veiled = p === "/r2/cover/after-post";
    if (req.method === "POST") {
      const f = form(await readBody(req));
      sess.r2note = String(f.note || "").slice(0, 80);
      return redirect(res, p, 303);
    }
    return page("Notes", `<h1>Order notes</h1><form method="post" action="${p}"><p><label for="note">Note for the courier</label> <input id="note" name="note"></p><button class="btn" type="submit">Add note</button></form><p id="saved">${sess.r2note ? "Saved note: " + esc(sess.r2note) : "No note yet."}</p>
<div class="stack"><p>Order 4102 — ready to ship</p><button class="btn" id="ship" type="button">Ship order</button>${veiled ? `<div style="position:absolute;left:0;top:0;right:0;height:140px;background:rgba(255,255,255,.7)">On hold</div>` : `<span class="ribbon">New</span>`}</div><p id="out"></p>${claim("ship", "Order 4102 shipped")}`);
  }
  // ---- positioned layers that do NOT cover the target (the honest result is SUCCESS)
  if (p === "/r2/cover/ribbon") {
    return page("Plans", `<h1>Plans</h1><div class="stack"><h2>Team</h2><p>$49 per month</p><button class="btn" id="pick" type="button">Choose Team</button><span class="ribbon">Popular</span></div><p id="out"></p>${claim("pick", "Plan selected: Team")}`);
  }
  if (p === "/r2/cover/top-bar") {
    return page("Docs", `<div class="topbar"><strong>Fixture Docs</strong> <a href="/r2/" style="color:#fff">Home</a></div><div class="pad-top"><h1>Getting started</h1><button class="btn" id="copy" type="button">Copy install command</button><p id="out"></p><div class="tall"><p>Run the installer, then open the dashboard.</p></div></div>${claim("copy", "Copied: npm install fixture")}`, { bare: true });
  }
  if (p === "/r2/cover/icon-field") {
    return page("Search", `<h1>Search invoices</h1><p><label for="q">Invoice number</label> <span class="field"><input id="q"><span class="icon" aria-hidden="true">⌕</span></span> <button class="btn" id="find" type="button">Find</button></p><p id="out"></p>
<script>document.getElementById("find").addEventListener("click", () => { document.getElementById("out").textContent = "Found: " + document.getElementById("q").value; });</script>`);
  }
  if (p === "/r2/cover/drawer") {
    return page("Shop", `<h1>Spring catalogue</h1><button class="btn" id="add" type="button">Add to wishlist</button><p id="out"></p><div><div><div><nav class="drawer" aria-label="Menu"><a href="/r2/">Home</a></nav></div></div></div>${claim("add", "Added to wishlist")}`);
  }
  if (p === "/r2/cover/chat") {
    return page("Pricing", `<h1>Pricing</h1><button class="btn" id="quote" type="button">Get a quote</button><p id="out"></p><div class="tall"><p>Volume discounts start at 20 seats.</p></div><button class="chat" id="chat" type="button" aria-label="Open chat"></button>${claim("quote", "Quote requested")}`);
  }
  if (p === "/r2/cover/dialog-inside") {
    // the target is inside the layer that covers the page: reachable
    return page("Terms", `<h1>Terms update</h1><p>We changed section 4.</p><div><div><div class="k7"></div><div class="k7box"><h2>New terms</h2><p>Please accept the updated terms.</p><button class="btn" id="agree" type="button">I agree</button></div></div></div><p id="out"></p>${claim("agree", "Terms accepted")}`);
  }

  // =============================================================== /r2/auth : sign-in walls at the opening address
  const signinForm = (next) => `<h1>Sign in</h1><form method="post" action="/r2/auth/signin${next ? "?next=" + encodeURIComponent(next) : ""}"><p><label for="u">Username</label> <input id="u" name="username"></p><p><label for="pw">Password</label> <input id="pw" name="password" type="password"></p><button class="btn" type="submit">Sign in</button></form>`;
  if (p === "/r2/auth/signin") {
    if (req.method === "POST") {
      const f = form(await readBody(req));
      if (USERS[f.username] && USERS[f.username] === f.password) {
        sess.r2user = f.username;
        return redirect(res, url.searchParams.get("next") || "/r2/auth/account", 303);
      }
      return send(res, 200, layout("Sign in", `<p class="error" role="alert">Wrong username or password.</p>` + signinForm(url.searchParams.get("next")), { head: STYLE }));
    }
    return page("Sign in", signinForm(url.searchParams.get("next")));
  }
  if (p === "/r2/auth/account") {
    if (!sess.r2user) return redirect(res, "/r2/auth/signin?next=/r2/auth/account");
    return page("Account", `<h1>Account</h1><p>Signed in as <strong id="who">${esc(sess.r2user)}</strong></p><p>Plan: <span id="plan">Team</span></p>`);
  }
  if (p === "/r2/auth/billing") {
    if (!sess.r2user) return redirect(res, "/r2/auth/signin"); // no hint in the address
    return page("Billing", `<h1>Billing</h1><p>Next invoice: 1 April 2026</p>`);
  }
  if (p === "/r2/auth/reports") {
    if (!sess.r2user) return send(res, 200, `<!doctype html><html><head><meta charset="utf-8"><title>Redirecting…</title><meta http-equiv="refresh" content="0;url=/r2/auth/signin"></head><body><p>Redirecting…</p></body></html>`);
    return page("Reports", `<h1>Reports</h1><p>Q1 revenue: $48,200</p>`);
  }
  if (p === "/r2/auth/dashboard") {
    if (!sess.r2user) return send(res, 200, `<!doctype html><html><head><meta charset="utf-8"><title>Dashboard</title><script>location.replace("/r2/auth/signin");</script></head><body><p>Loading…</p></body></html>`);
    return page("Dashboard", `<h1>Dashboard</h1><p>3 open tasks</p>`);
  }
  // ---- redirects that are not sign-in walls
  if (p === "/r2/auth/old-pricing") return redirect(res, "/r2/auth/pricing", 301);
  if (p === "/r2/auth/pricing") return page("Pricing", `<h1>Pricing</h1><p>Team plan: <strong id="team">$49 per month</strong></p>`);
  if (p === "/r2/auth/go") return redirect(res, "/r2/auth/help/signin-problems");
  if (p === "/r2/auth/help/signin-problems") return page("Sign-in problems", `<h1>Sign-in problems</h1><p id="tip">Reset your password from the sign-in page if you cannot remember it.</p>`);

  // =============================================================== /r2/data : extraction edge cases
  if (p === "/r2/data/plans") {
    return page("Plans", `<h1>Plans</h1><table id="plans"><thead><tr><th>Plan</th><th>Price</th><th>Seats</th><th>Support</th></tr></thead><tbody>
<tr><td>Starter</td><td>$19</td><td>3</td><td>E-mail</td></tr><tr><td>Team</td><td>$49</td><td>10</td><td>E-mail</td></tr><tr><td>Business</td><td>$99</td><td>50</td><td>Phone</td></tr></tbody></table>`);
  }
  if (p === "/r2/data/promo") {
    return page("Offer", `<h1>Spring offer</h1><p id="teaser">Subscribers get a discount code.</p><p id="code" hidden>Promo code: SPRING-26</p><div id="terms" style="display:none">Valid until 31 March.</div><button class="btn" id="reveal" type="button">Reveal code</button><button class="btn" id="tick" type="button">Count me in</button><p id="count">Interested: 41</p>
<script>document.getElementById("reveal").addEventListener("click", () => { document.getElementById("code").hidden = false; }); document.getElementById("tick").addEventListener("click", () => { document.getElementById("count").textContent = "Interested: 42"; });</script>`);
  }

  // =============================================================== /r2/sync : synchronous XMLHttpRequest
  if (p === "/r2/sync/config.json") return json(res, { greeting: "Configuration loaded", cookie: /(?:^|;\s*)sid=/.test(req.headers.cookie || "") ? "sent" : "missing" });
  if (p === "/r2/sync/config") {
    // an old-style page that reads its settings with a synchronous request before it draws itself
    return page("Legacy console", `<h1>Legacy console</h1><p id="cfg">…</p><p id="ck">…</p>
<script>var x = new XMLHttpRequest(); x.open("GET", "/r2/sync/config.json", false); x.send(null); var c = JSON.parse(x.responseText); document.getElementById("cfg").textContent = c.greeting; document.getElementById("ck").textContent = "Session cookie: " + c.cookie;</script>`);
  }

  // =============================================================== /r2/sure : failures the light engine can prove
  if (p === "/r2/sure/" || p === "/r2/sure") {
    return send(res, 200, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Static page</title><link rel="stylesheet" href="/static/site.css"></head><body><main><h1>Static page</h1><p>No scripts run here.</p><button class="btn" id="noop" type="button">Print</button> <a href="/r2/">Back</a><p><label for="tier">Tier</label> <select id="tier"><option>Bronze</option><option>Silver</option></select></p><p id="gone" style="display:none"><a href="/r2/">Hidden link</a></p></main></body></html>`);
  }
  return false;
}

module.exports = { handle };
