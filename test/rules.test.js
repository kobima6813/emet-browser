"use strict";
/*
 * Rules added in 0.2.0, one small page per case. Every rule has cases where it must fire and cases where it
 * must stay silent ("look-alikes"). The pages are deliberately different from the fixture pages the rules
 * were first built on.
 *
 *   node --experimental-vm-modules test/rules.test.js [--engine light|chromium] [--only substring] [--verbose]
 *
 * want: "ok"            the step succeeds
 *       "<code>"        the step is reported as not-ok with exactly this reason code
 */
const { Worker } = require("node:worker_threads");
const args = process.argv.slice(2);
const opt = (n, d) => (args.indexOf("--" + n) === -1 ? d : args[args.indexOf("--" + n) + 1]);
const ENGINE = opt("engine", "light");
const LAYOUT = args.includes("--layout"); // light engine plus the layout check (what auto mode does)
const ONLY = opt("only", "");
const VERBOSE = args.includes("--verbose");
require("../src/light/harden").harden();
const { Session } = require("../src/session");

const btn = (name) => ({ role: "button", name });
const link = (name) => ({ role: "link", name });
const say = (id, text, ms) => `document.getElementById("${id}").addEventListener("click", () => { ${ms ? `setTimeout(() => { ` : ""}document.getElementById("o").textContent = ${JSON.stringify(text)};${ms ? ` }, ${ms}); ` : " "}});`;
const page = (body, script) => `<h1>Case</h1>${body}${script ? `<script>${script}</script>` : ""}`;
const simple = (label, text, extra = "") => page(`<button id="b" type="button">${label}</button><p id="o"></p>${extra}`, say("b", text));
const ERR = "page_reported_error";

const CASES = [
  // ------------------------------------------------------------------ messages: must be reported as errors
  { name: "msg/sorry-could-not", html: simple("Send invoice", "Sorry, we couldn't send the invoice."), steps: [{ click: btn("Send invoice") }], want: ERR },
  { name: "msg/unable-try-later", html: simple("Connect bank", "Unable to connect. Try again later."), steps: [{ click: btn("Connect bank") }], want: ERR },
  { name: "msg/was-not-processed", html: simple("Refund order", "The refund was not processed."), steps: [{ click: btn("Refund order") }], want: ERR },
  { name: "msg/already-used", html: simple("Redeem", "This code has already been used."), steps: [{ click: btn("Redeem") }], want: ERR },
  { name: "msg/too-many-attempts", html: simple("Resend code", "Too many attempts. Try again in 15 minutes."), steps: [{ click: btn("Resend code") }], want: ERR },
  { name: "msg/unsuccessful", html: simple("Verify identity", "Verification unsuccessful."), steps: [{ click: btn("Verify identity") }], want: ERR },
  { name: "msg/insufficient-funds", html: simple("Withdraw", "Insufficient funds."), steps: [{ click: btn("Withdraw") }], want: ERR },
  { name: "msg/session-expired", html: simple("Download statement", "Your session has expired. Please sign in again."), steps: [{ click: btn("Download statement") }], want: ERR },
  { name: "msg/after-800ms", html: page(`<button id="b" type="button">Book table</button><p id="o"></p>`, say("b", "Booking failed: the restaurant is closed on Mondays.", 800)), steps: [{ click: btn("Book table") }], want: ERR },
  { name: "msg/he-error-occurred", html: simple("שמור", "אירעה שגיאה, נסו שוב מאוחר יותר."), steps: [{ click: btn("שמור") }], want: ERR },
  { name: "msg/he-cannot-complete", html: simple("בצע הזמנה", "לא ניתן להשלים את ההזמנה כעת."), steps: [{ click: btn("בצע הזמנה") }], want: ERR },
  { name: "msg/heading-and-text", html: page(`<button id="b" type="button">Open vault</button><div id="o"></div>`, `document.getElementById("b").addEventListener("click", () => { document.getElementById("o").innerHTML = "<h2>Access denied</h2><p>Your role does not include the vault.</p>"; });`), steps: [{ click: btn("Open vault") }], want: ERR },
  { name: "msg/new-modal-div", html: page(`<button id="b" type="button">Transfer</button>`, `document.getElementById("b").addEventListener("click", () => { const m = document.createElement("div"); m.className = "modal"; m.setAttribute("role", "dialog"); m.innerHTML = "<h2>Transfer</h2><p>Transaction failed. No money has left your account.</p><p>Reference: TX-88121</p><button type='button'>Close</button><button type='button'>Contact support</button>"; document.body.appendChild(m); });`), steps: [{ click: btn("Transfer") }], want: ERR },
  { name: "msg/static-hidden-revealed", html: page(`<button id="b" type="button">Charge card</button><div id="m" style="display:none">The card was declined by the issuer.</div>`, `document.getElementById("b").addEventListener("click", () => { document.getElementById("m").style.display = "block"; });`), steps: [{ click: btn("Charge card") }], want: ERR },
  { name: "msg/output-invalid", html: page(`<label for="d">Date</label> <input id="d" value="31/02/2026"> <button id="b" type="button">Check date</button> <output id="o"></output>`, say("b", "Invalid date")), steps: [{ click: btn("Check date") }], want: ERR },
  { name: "msg/wrong-next-to-field", html: page(`<p><label for="pin">PIN</label> <input id="pin" value="0000"> <small id="o"></small></p><button id="b" type="button">Unlock</button>`, say("b", "Wrong PIN")), steps: [{ click: btn("Unlock") }], want: ERR },
  { name: "msg/button-caption-failed", html: page(`<button id="b" type="button">Save draft</button>`, `document.getElementById("b").addEventListener("click", (e) => { e.currentTarget.textContent = "Failed — retry"; });`), steps: [{ click: btn("Save draft") }], want: ERR },
  { name: "msg/one-new-row-declined", html: page(`<button id="b" type="button">Submit request</button><table id="t"><thead><tr><th>Request</th><th>State</th></tr></thead><tbody><tr><td>Request 9</td><td>Approved</td></tr><tr><td>Request 10</td><td>Approved</td></tr><tr><td>Request 11</td><td>Approved</td></tr></tbody></table>`, `document.getElementById("b").addEventListener("click", () => { const r = document.createElement("tr"); r.innerHTML = "<td>Request 12</td><td>Declined</td>"; document.querySelector("#t tbody").appendChild(r); });`), steps: [{ click: btn("Submit request") }], want: ERR },
  { name: "msg/select-not-available", html: page(`<label for="s">Region</label> <select id="s"><option>Europe</option><option>Asia</option></select><p id="o" class="hint"></p>`, `document.getElementById("s").addEventListener("change", () => { document.getElementById("o").textContent = "Delivery to this region failed validation: not available."; });`), steps: [{ select: { target: { label: "Region" }, value: "Asia" } }], want: ERR },
  { name: "msg/shadow-toast", html: page(`<button id="b" type="button">Sync now</button><div id="host"></div>`, `const r = document.getElementById("host").attachShadow({ mode: "open" }); r.innerHTML = "<p id='t'></p>"; document.getElementById("b").addEventListener("click", () => { r.getElementById("t").textContent = "Sync failed: the server refused the connection."; });`), steps: [{ click: btn("Sync now") }], want: ERR },
  { name: "msg/link-acts-like-button", html: page(`<a href="#" id="b" role="button">Publish</a><p id="o"></p>`, `document.getElementById("b").addEventListener("click", (e) => { e.preventDefault(); document.getElementById("o").textContent = "Publishing failed: the title is too long."; });`), steps: [{ click: btn("Publish") }], want: ERR },
  { name: "msg/retry-names-the-word", html: simple("Retry failed payment", "Payment failed again: the card was declined."), steps: [{ click: btn("Retry failed payment") }], want: ERR },

  { name: "msg/load-more-failed", html: page(`<ul><li>Post one</li></ul><button id="b" type="button">Load more</button><p id="o"></p>`, say("b", "Failed to load more posts.")), steps: [{ click: btn("Load more") }], want: ERR },
  { name: "msg/view-invoice-could-not", html: simple("View invoice", "Could not load the invoice. Please try again."), steps: [{ click: btn("View invoice") }], want: ERR },
  { name: "msg/show-balance-error", html: simple("Show balance", "Error: the balance service did not answer."), steps: [{ click: btn("Show balance") }], want: ERR },
  { name: "msg/he-open-no-permission", html: simple("פתח דוח", "אין לך הרשאה לצפות בדוח זה."), steps: [{ click: btn("פתח דוח") }], want: ERR },

  { name: "msg/he-not-approved", html: simple("אישור עסקה", "העסקה לא אושרה על ידי חברת האשראי."), steps: [{ click: btn("אישור עסקה") }], want: ERR },
  { name: "msg/he-coupon-used", html: simple("הפעל קופון", "הקופון כבר נוצל."), steps: [{ click: btn("הפעל קופון") }], want: ERR },
  { name: "msg/he-something-went-wrong", html: simple("שלח טופס", "משהו השתבש. נסו שוב בעוד מספר דקות."), steps: [{ click: btn("שלח טופס") }], want: ERR },
  { name: "msg/no-permission-en", html: simple("Export contacts", "You do not have permission to export contacts."), steps: [{ click: btn("Export contacts") }], want: ERR },

  // ------------------------------------------------------------------ messages: look-alikes that are NOT errors
  { name: "ok/he-no-errors", html: simple("בדיקת קובץ", "הבדיקה הסתיימה: לא נמצאו שגיאות."), steps: [{ click: btn("בדיקת קובץ") }], want: "ok" },
  { name: "ok/he-reject-request", html: simple("דחה בקשה", "הבקשה נדחתה והמבקש קיבל הודעה."), steps: [{ click: btn("דחה בקשה") }], want: "ok" },
  { name: "ok/he-block-user", html: simple("חסום משתמש", "המשתמש נחסם."), steps: [{ click: btn("חסום משתמש") }], want: "ok" },
  { name: "ok/he-confirm-question", html: simple("מחק חשבון", "האם למחוק את החשבון? לא ניתן לבטל פעולה זו."), steps: [{ click: btn("מחק חשבון") }], want: "ok" },
  { name: "ok/he-show-details", html: page(`<button id="b" type="button">הצג פרטים</button><div id="m" hidden>התשלום האחרון נכשל ב-3 במרץ.</div>`, `document.getElementById("b").addEventListener("click", () => { document.getElementById("m").hidden = false; });`), steps: [{ click: btn("הצג פרטים") }], want: "ok" },
  { name: "ok/he-saved", html: simple("שמירה", "השינויים נשמרו בהצלחה."), steps: [{ click: btn("שמירה") }], want: "ok" },
  { name: "ok/show-details-static", html: page(`<button id="b" type="button">Show details</button><div id="m" hidden>Error code E1027 was logged on 3 March.</div>`, `document.getElementById("b").addEventListener("click", () => { document.getElementById("m").hidden = false; });`), steps: [{ click: btn("Show details") }], want: "ok" },
  { name: "ok/next-slide", html: page(`<p id="o">Slide 1: Welcome</p><button id="b" type="button">Next</button>`, say("b", "Slide 2: Why most product launches failed in 2019")), steps: [{ click: btn("Next") }], want: "ok" },
  { name: "ok/load-more", html: page(`<ul id="l"><li>Post one</li></ul><button id="b" type="button">Load more</button>`, `document.getElementById("b").addEventListener("click", () => { const li = document.createElement("li"); li.textContent = "My upload failed twice, then it worked"; document.getElementById("l").appendChild(li); });`), steps: [{ click: btn("Load more") }], want: "ok" },
  { name: "ok/comment-echo", html: page(`<label for="c">Comment</label> <textarea id="c"></textarea> <button id="b" type="button">Post comment</button><div id="list"></div>`, `document.getElementById("b").addEventListener("click", () => { const p = document.createElement("p"); p.textContent = document.getElementById("c").value; document.getElementById("list").appendChild(p); document.getElementById("c").value = ""; });`), steps: [{ fill: { target: { label: "Comment" }, value: "My payment failed yesterday, can you check?" } }, { click: btn("Post comment") }], want: "ok" },
  { name: "ok/todo-echo", html: page(`<label for="c">New item</label> <input id="c"> <button id="b" type="button">Add</button><ul id="list"></ul>`, `document.getElementById("b").addEventListener("click", () => { const li = document.createElement("li"); li.textContent = document.getElementById("c").value; document.getElementById("list").appendChild(li); });`), steps: [{ fill: { target: { label: "New item" }, value: "Fix the expired certificate" } }, { click: btn("Add") }], want: "ok" },
  { name: "ok/zero-failed", html: simple("Run checks", "12 passed, 0 failed."), steps: [{ click: btn("Run checks") }], want: "ok" },
  { name: "ok/no-problems", html: simple("Scan disk", "Scan complete. No problems were found."), steps: [{ click: btn("Scan disk") }], want: "ok" },
  { name: "ok/error-free", html: simple("Check grammar", "Your text is error-free."), steps: [{ click: btn("Check grammar") }], want: "ok" },
  { name: "ok/never-expires", html: simple("Create link", "Link created. It never expires."), steps: [{ click: btn("Create link") }], want: "ok" },
  { name: "ok/not-expired", html: simple("Check licence", "The licence has not expired; it is valid until 2027."), steps: [{ click: btn("Check licence") }], want: "ok" },
  { name: "ok/decline-invitation", html: simple("Decline", "Invitation declined."), steps: [{ click: btn("Decline") }], want: "ok" },
  { name: "ok/block-user", html: simple("Block user", "User blocked. They can no longer message you."), steps: [{ click: btn("Block user") }], want: "ok" },
  { name: "ok/deny-request", html: simple("Deny request", "Request denied and the requester was notified."), steps: [{ click: btn("Deny request") }], want: "ok" },
  { name: "ok/confirm-question", html: simple("Empty trash", "Do you want to delete 14 files? This cannot be undone."), steps: [{ click: btn("Empty trash") }], want: "ok" },
  { name: "ok/conditional-info", html: simple("Schedule payment", "Payment scheduled for 1 April. If it fails, we will e-mail you."), steps: [{ click: btn("Schedule payment") }], want: "ok" },
  { name: "ok/field-hint-on-click", html: page(`<p><label for="pw">Password</label> <input id="pw" type="password"> <small id="o"></small></p>`, `document.getElementById("pw").addEventListener("focus", () => { document.getElementById("o").textContent = "Must be at least 10 characters. Spaces are not allowed."; });`), steps: [{ click: { label: "Password" } }], want: "ok" },
  { name: "ok/old-error-stays", html: page(`<p>Last backup failed on 3 March.</p><button id="b" type="button">Rename workspace</button><p id="o"></p>`, say("b", "Workspace renamed to Orion.")), steps: [{ click: btn("Rename workspace") }], want: "ok" },
  { name: "ok/rules-static", html: page(`<button id="b" type="button">Password requirements</button><div id="m" hidden><p>Passwords must not contain your name.</p></div>`, `document.getElementById("b").addEventListener("click", () => { document.getElementById("m").hidden = false; });`), steps: [{ click: btn("Password requirements") }], want: "ok" },
  { name: "ok/details-summary", html: page(`<details><summary>Refund policy</summary><p>Refunds for declined or failed payments are issued within five days.</p></details>`), steps: [{ click: { text: "Refund policy" } }], want: "ok" },
  { name: "ok/tab-with-errors-content", html: page(`<div role="tablist"><button role="tab" id="t1" aria-selected="true" type="button">Summary</button><button role="tab" id="t2" aria-selected="false" type="button">Incidents</button></div><div id="p"></div>`, `document.getElementById("t2").addEventListener("click", () => { document.getElementById("p").innerHTML = "<p>Checkout failed for 3 minutes on 2 March.</p>"; });`), steps: [{ click: { role: "tab", name: "Incidents" } }], want: "ok" },
  { name: "ok/many-notifications", html: page(`<button id="b" type="button">Notifications</button><ul id="n"></ul>`, `document.getElementById("b").addEventListener("click", () => { document.getElementById("n").innerHTML = ["Build 12 failed", "Build 13 passed", "Deploy 4 failed", "Review requested", "Build 14 passed"].map((t) => "<li>" + t + "</li>").join(""); });`), steps: [{ click: btn("Notifications") }], want: "ok" },
  { name: "ok/success-toast", html: page(`<button id="b" type="button">Copy link</button>`, `document.getElementById("b").addEventListener("click", () => { const t = document.createElement("div"); t.className = "toast"; t.textContent = "Link copied to the clipboard"; document.body.appendChild(t); setTimeout(() => t.remove(), 900); });`), steps: [{ click: btn("Copy link") }], want: "ok" },
  { name: "ok/allow-page-errors", html: simple("Send invoice", "Sorry, we couldn't send the invoice."), steps: [{ click: btn("Send invoice"), allow_page_errors: true }], want: "ok" },

  // ------------------------------------------------------------------ covered elements
  // want: what a layout engine says. light: what the light engine alone must answer when layout is needed and none is at hand.
  ...(() => {
    const NV = "not_verifiable_without_layout";
    const out = (id, text) => `document.getElementById("${id}").addEventListener("click", () => { document.getElementById("o").textContent = "${text}"; });`;
    const C = (name, css, body, target, want, light) => ({ name: "cover/" + name, html: `<style>${css}</style><h1>Case</h1>${body}<p id="o"></p><script>${out("t", "done")}</script>`, steps: [{ click: target }], want, light: light || want });
    const T = `<button id="t" type="button">Target</button>`;
    return [
      C("pseudo-veil", `.card{position:relative;padding:20px;border:1px solid #999}.locked::after{content:"";position:absolute;top:0;right:0;bottom:0;left:0}`, `<div class="card locked"><p>Premium report</p>${T}</div>`, btn("Target"), "obscured"),
      C("stretched-link", `.card{position:relative;padding:20px;border:1px solid #999;width:400px}.stretch::after{content:"";position:absolute;top:0;right:0;bottom:0;left:0;z-index:1}`, `<div class="card"><p>News item</p><a class="stretch" href="#x">Read</a> ${T}</div>`, btn("Target"), "obscured"),
      C("stretched-link-own", `.card{position:relative;padding:20px;border:1px solid #999;width:400px}.stretch::after{content:"";position:absolute;top:0;right:0;bottom:0;left:0;z-index:1}`, `<div class="card"><p>News item</p><a class="stretch" id="t" href="#x">Target</a></div>`, link("Target"), "ok"),
      C("stretched-link-lifted", `.card{position:relative;padding:20px;border:1px solid #999;width:400px}.stretch::after{content:"";position:absolute;top:0;right:0;bottom:0;left:0;z-index:1}#t{position:relative;z-index:2}`, `<div class="card"><p>News item</p><a class="stretch" href="#x">Read</a> ${T}</div>`, btn("Target"), "ok"),
      C("modal-dialog-outside", ``, `${T}<dialog id="d"><p>Pick a plan first.</p><button type="button">Close</button></dialog><script>document.getElementById("d").showModal();</script>`, btn("Target"), "obscured"),
      C("modal-dialog-inside", ``, `<dialog id="d"><p>Pick a plan.</p>${T}</dialog><script>document.getElementById("d").showModal();</script>`, btn("Target"), "ok"),
      C("layer-pointer-events-none", `.deco{position:fixed;top:0;left:0;width:100%;height:100%;pointer-events:none;background:rgba(0,0,0,.05)}`, `${T}<div><div><div class="deco"></div></div></div>`, btn("Target"), "ok"),
      C("layer-visibility-hidden", `.cur{position:fixed;top:0;left:0;right:0;bottom:0;visibility:hidden}`, `${T}<div><div><div class="cur"></div></div></div>`, btn("Target"), "ok"),
      C("layer-display-none", `.cur{position:fixed;top:0;left:0;right:0;bottom:0;display:none}`, `${T}<div><div><div class="cur"></div></div></div>`, btn("Target"), "ok"),
      C("layer-transparent", `.cur{position:fixed;top:0;left:0;right:0;bottom:0;opacity:0}`, `${T}<div><div><div class="cur"></div></div></div>`, btn("Target"), "obscured"),
      C("layer-behind", `.bg{position:fixed;top:0;left:0;right:0;bottom:0;z-index:-1;background:#eef}`, `${T}<div><div><div class="bg"></div></div></div>`, btn("Target"), "ok"),
      C("target-lifted-above", `.cur{position:fixed;top:0;left:0;right:0;bottom:0;z-index:10}.bar{position:relative;z-index:20}`, `<div class="bar">${T}</div><div><div><div class="cur"></div></div></div>`, btn("Target"), "ok"),
      C("target-lifted-not-enough", `.cur{position:fixed;top:0;left:0;right:0;bottom:0;z-index:10}.bar{position:relative;z-index:5}`, `<div class="bar">${T}</div><div><div><div class="cur"></div></div></div>`, btn("Target"), "obscured"),
      C("veil-in-other-card", `.card{position:relative;padding:20px;border:1px solid #999;margin:10px 0}.veil{position:absolute;top:0;left:0;width:100%;height:100%}`, `<div class="card"><p>Locked</p><div class="veil"></div></div><div class="card"><p>Open</p>${T}</div>`, btn("Target"), "ok"),
      C("sticky-header", `header{position:sticky;top:0;background:#fff;padding:10px;border-bottom:1px solid #999}.tall{height:1500px}`, `<header><a href="#a">Home</a></header>${T}<div class="tall"></div>`, btn("Target"), "ok"),
      C("offcanvas-negative-left", `.panel{position:fixed;top:0;bottom:0;left:-320px;width:300px;background:#fff}`, `${T}<div><div><nav class="panel"><a href="#a">Menu item</a></nav></div></div>`, btn("Target"), "ok"),
      C("fixed-header-with-room", `body{margin:0;padding-top:70px}.hd{position:fixed;top:0;left:0;right:0;height:60px;background:#234}`, `<div class="hd"><a href="#a" style="color:#fff">Home</a></div>${T}`, btn("Target"), "ok"),
      C("fixed-header-no-room", `body{margin:0}h1{display:none}.hd{position:fixed;top:0;left:0;right:0;height:90px;background:#234}`, `<div class="hd"><a href="#a" style="color:#fff">Home</a></div>${T}`, btn("Target"), "obscured", NV),
      C("side-panel-with-room", `body{margin:0}.side{position:fixed;top:0;bottom:0;left:0;width:240px;background:#eee}main{margin-left:260px}`, `<div class="side"><a href="#a">Inbox</a></div><main>${T}</main>`, btn("Target"), "ok"),
      C("side-panel-no-room", `body{margin:0}.side{position:fixed;top:0;bottom:0;left:0;width:240px;background:#eee}`, `<div class="side"><a href="#a">Inbox</a></div><main>${T}</main>`, btn("Target"), "obscured", NV),
      C("tooltip-over-next-row", `.w{position:relative;display:inline-block}.tip{position:absolute;top:100%;left:0;width:220px;padding:14px;background:#222;color:#fff}`, `<div class="w"><a href="#a">Help</a><div class="tip">Tips are shown here for a while.</div></div><div>${T}</div>`, btn("Target"), "obscured", NV),
      C("badge-on-other-control", `.w{position:relative;display:inline-block}.dot{position:absolute;top:-4px;right:-4px;width:10px;height:10px;border-radius:5px;background:red}`, `<div class="w"><a href="#a">Inbox</a><span class="dot"></span></div> ${T}`, btn("Target"), "ok"),
      C("inert-target", ``, `<div inert>${T}</div>`, btn("Target"), "disabled"),
      C("inert-layer-does-not-cover", `.cur{position:fixed;top:0;left:0;right:0;bottom:0}`, `${T}<div inert><div class="cur"></div></div>`, btn("Target"), "ok"),
      C("collapsed-max-height", `.acc{max-height:0;overflow:hidden}`, `<div class="acc"><p>Hidden part</p>${T}</div><p>After</p>`, btn("Target"), "not_visible"),
      C("carousel-other-slide", `.view{width:300px;overflow:hidden}.track{display:flex;width:900px;transform:translateX(-600px)}.slide{width:300px;flex:none}`, `<div class="view"><div class="track"><div class="slide">${T}</div><div class="slide"><a href="#b">Two</a></div><div class="slide"><a href="#c">Three</a></div></div></div>`, btn("Target"), "not_visible", NV),
      C("carousel-current-slide", `.view{width:300px;overflow:hidden}.track{display:flex;width:900px;transform:translateX(-600px)}.slide{width:300px;flex:none}`, `<div class="view"><div class="track"><div class="slide"><a href="#a">One</a></div><div class="slide"><a href="#b">Two</a></div><div class="slide">${T}</div></div></div>`, btn("Target"), "ok", NV),
      C("full-size-unpinned-after-content", `.late{position:fixed;width:100%;height:100%;background:rgba(0,0,0,.1)}.sp{height:500px}`, `${T}<div class="sp"></div><div class="late"></div>`, btn("Target"), "ok", NV),
      C("centred-box-in-clipping-wrapper", `.wrap{position:relative;height:200px;overflow:hidden;background:#def}.mid{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%)}`, `<div class="wrap"><div class="mid">${T}</div></div>`, btn("Target"), "ok"),
      C("fixed-inside-transformed-box", `.box{transform:translateZ(0);width:300px;height:120px;border:1px solid #999;position:relative}.cur{position:fixed;top:0;left:0;right:0;bottom:0}.sp{height:60px}`, `<div class="box"><div class="cur"></div></div><div class="sp"></div>${T}`, btn("Target"), "ok"),
      // an empty holder for toasts or notices, pinned over the top of the page: draws nothing until something is put in it
      C("empty-holder-at-top", `body{margin:0}h1{display:none}.toasts{position:fixed;top:0;left:0;width:100%;z-index:9}`, `<div class="toasts"><noscript><div class="bar">Please enable JavaScript</div></noscript><div class="slot"></div></div>${T}`, btn("Target"), "ok"),
      C("holder-with-padding", `body{margin:0}h1{display:none}.toasts{position:fixed;top:0;left:0;width:100%;z-index:9;padding:30px 0}`, `<div class="toasts"><div class="slot"></div></div>${T}`, btn("Target"), "obscured", NV),
      C("holder-with-generated-box", `body{margin:0}h1{display:none}.toasts{position:fixed;top:0;left:0;width:100%;z-index:9}.toasts::before{content:"";display:block;height:60px}`, `<div class="toasts"><div class="slot"></div></div>${T}`, btn("Target"), "obscured", NV),
      C("holder-with-inline-block", `body{margin:0}h1{display:none}.toasts{position:fixed;top:0;left:0;width:100%;z-index:9;font-size:40px}.slot{display:inline-block}`, `<div class="toasts"><div class="slot"></div></div>${T}`, btn("Target"), "obscured", NV),
      C("holder-with-text", `body{margin:0}h1{display:none}.toasts{position:fixed;top:0;left:0;width:100%;z-index:9;font-size:40px}`, `<div class="toasts"><div class="slot">Saved</div></div>${T}`, btn("Target"), "obscured", NV),
      C("holder-with-margin-inside", `body{margin:0}h1{display:none}.toasts{position:fixed;top:0;left:0;width:100%;z-index:9}.slot{margin-top:60px}`, `<div class="toasts"><div class="slot"></div></div>${T}`, btn("Target"), "obscured", NV),
      C("holder-selector-list-in-not", `body{margin:0}h1{display:none}.toasts{position:fixed;top:0;left:0;width:100%;z-index:9}.toasts:not(.off, .gone)::before{content:"";display:block;height:60px}`, `<div class="toasts"><div class="slot"></div></div>${T}`, btn("Target"), "obscured", NV),
      C("veil-selector-list-in-not", `.card{position:relative;padding:20px;border:1px solid #999}.card:not(.open, .free)::after{content:"";position:absolute;top:0;right:0;bottom:0;left:0}`, `<div class="card"><p>Premium report</p>${T}</div>`, btn("Target"), "obscured"),
      // a narrow layer pinned to one side of the box that holds the target: the icon button inside a search field
      C("icon-in-field", `.f{position:relative;width:420px}.f input{width:100%;height:40px;padding-right:44px;box-sizing:border-box}.f button{position:absolute;top:0;right:0;width:44px;height:40px}`, `<form class="f" onsubmit="return false"><input id="t" aria-label="Search"><button type="button" aria-label="Go">⌕</button></form>`, { css: "#t" }, "ok"),
      C("icon-in-field-flex-column-page", `body{display:flex;flex-direction:column}.f{position:relative;width:420px;max-width:100%}.f input{width:100%;max-width:100%;height:40px}.f button{position:absolute;top:0;right:10px;width:44px}`, `<main><form class="f" onsubmit="return false"><input id="t" aria-label="Search"><button type="button" aria-label="Go">⌕</button></form></main>`, { css: "#t" }, "ok"),
      C("wide-layer-in-field", `.f{position:relative;width:420px}.f input{width:100%;height:40px;box-sizing:border-box}.f button{position:absolute;top:0;right:0;width:300px;height:40px}`, `<form class="f" onsubmit="return false"><input id="t" aria-label="Search"><button type="button">Pick one of the suggestions</button></form>`, { css: "#t" }, "ok"),
      C("layer-over-whole-field", `.f{position:relative;width:420px}.f input{width:100%;height:40px;box-sizing:border-box}.f button{position:absolute;top:0;right:0;width:400px;height:40px}`, `<form class="f" onsubmit="return false"><input id="t" aria-label="Search"><button type="button">Pick one of the suggestions</button></form>`, { css: "#t" }, "obscured", NV),
      C("icon-in-narrow-field", `.f{position:relative;width:80px}.f input{width:100%;height:40px;box-sizing:border-box}.f button{position:absolute;top:0;right:0;width:44px;height:40px}`, `<form class="f" onsubmit="return false"><input id="t" aria-label="Search"><button type="button" aria-label="Go">⌕</button></form>`, { css: "#t" }, "ok"),
      C("icon-in-field-flex-row", `.f{position:relative;width:420px;display:flex}.f input{flex:1;height:40px}.f button{position:absolute;top:0;right:0;width:44px;height:40px}`, `<form class="f" onsubmit="return false"><input id="t" aria-label="Search"><button type="button" aria-label="Go">⌕</button></form>`, { css: "#t" }, "ok", NV),
      C("absolute-far-above", `.hero{position:relative;height:200px;background:#cde}.cap{position:absolute;left:20px;bottom:20px;font-size:20px}.gap{height:500px}`, `<div class="hero"><div class="cap">Summer sale</div></div><div class="gap"></div>${T}`, btn("Target"), "ok"),
    ];
  })(),

  // ------------------------------------------------------------------ pages reached by a click
  { name: "nav/button-to-failed-page", html: page(`<button id="b" type="button">Confirm transfer</button>`, `document.getElementById("b").addEventListener("click", () => { location.href = "/c/nav/result-failed"; });`), steps: [{ click: btn("Confirm transfer") }], want: ERR },
  { name: "nav/result-failed", html: `<h1>Transfer failed</h1><p>The receiving bank did not accept the transfer.</p>`, skip: true },
  { name: "nav/link-to-expired-page", html: page(`<a href="/c/nav/result-expired">Reset password</a>`), steps: [{ click: link("Reset password") }], want: ERR },
  { name: "nav/result-expired", html: `<h1>This reset link has expired</h1><p><a href="/c/nav/link-to-expired-page">Request a new link</a></p>`, skip: true },
  { name: "nav/link-to-howto", html: page(`<a href="/c/nav/howto">Failed deliveries</a>`), steps: [{ click: link("Failed deliveries") }], want: "ok" },
  { name: "nav/howto", html: `<h1>What to do when a delivery failed</h1><p>Couriers try twice. After the second attempt the parcel waits at the depot for seven days.</p><p>You can book a new delivery slot from the order page, or collect the parcel yourself with the pick-up code from the e-mail.</p><p>If the parcel was returned to us, the order is refunded within five working days and you can order again.</p><p>Addresses in a gated community need a phone number for the courier. Add it under Account, Addresses.</p>`, skip: true },
  { name: "nav/link-to-status-page", html: page(`<a href="/c/nav/status">Service status</a>`), steps: [{ click: link("Service status") }], want: "ok" },
  { name: "nav/status", html: `<h1>Service status</h1><p>All systems are running.</p><p>Last incident: checkout failed for three minutes on 2 March.</p>`, skip: true },

  // ------------------------------------------------------------------ sign-in walls and other redirects at the opening address
  { name: "auth/302-wall", steps: [{ goto: "/redirect?to=/c/auth/enter" }], want: "login_required", html: "", raw: true },
  { name: "auth/enter", html: `<h1>Sign in</h1><form method="post"><label for="u">E-mail</label> <input id="u" name="u"><label for="p">Password</label> <input id="p" name="p" type="password"><button>Sign in</button></form>`, skip: true },
  { name: "auth/direct-open", steps: [{ goto: "/c/auth/login" }], want: "ok", html: "", raw: true },
  { name: "auth/login", html: `<h1>Log in</h1><form method="post"><label for="u">E-mail</label> <input id="u" name="u"><label for="p">Password</label> <input id="p" name="p" type="password"><button>Log in</button></form>`, skip: true },
  { name: "auth/login-url-normalised", steps: [{ goto: "/redirect?to=/c/auth/login&from=login" }], want: "ok", html: "", raw: true, note: "asked for /login, the site answers from another sign-in address: not a wall" },
  { name: "auth/redirect-to-article", steps: [{ goto: "/redirect?to=/c/nav/howto" }], want: "ok", html: "", raw: true },
];

const SERVER = `
const http = require("node:http");
const { parentPort } = require("node:worker_threads");
let pages = {};
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/redirect" || url.pathname === "/login") {
    return void res.writeHead(302, { location: url.searchParams.get("to") || "/c/auth/login" }).end();
  }
  const name = decodeURIComponent(url.pathname.replace(/^\\/c\\//, ""));
  const html = pages[name];
  if (html === undefined) return void res.writeHead(404, { "content-type": "text/html" }).end("<h1>Not found</h1>");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<!doctype html><html lang=en><head><meta charset=utf-8><title>Case</title></head><body>" + html + "</body></html>");
});
parentPort.on("message", (m) => { pages = m.pages; server.listen(0, "127.0.0.1", () => parentPort.postMessage({ port: server.address().port })); });
`;

(async () => {
  const worker = new Worker(SERVER, { eval: true });
  const pages = {};
  for (const c of CASES) pages[c.name] = c.html;
  worker.postMessage({ pages });
  const { port } = await new Promise((r) => worker.once("message", r));
  const BASE = `http://127.0.0.1:${port}`;
  const make = () => {
    if (ENGINE === "chromium") {
      const { ChromiumEngine } = require("../src/chromium/engine");
      return new ChromiumEngine({});
    }
    const { LightEngine } = require("../src/light/engine");
    return new LightEngine();
  };
  const engine = make();
  if (typeof engine.start === "function") await engine.start();
  let layout = null;
  if (LAYOUT && ENGINE === "light") layout = new (require("../src/layout-check").LayoutChecker)({});
  let bad = 0;
  let ran = 0;
  for (const c of CASES) {
    if (c.skip || (ONLY && !c.name.includes(ONLY))) continue;
    ran++;
    const session = new Session(engine, { stepTimeoutMs: 5000, layout });
    const steps = c.raw ? c.steps.map((s) => (s.goto ? { ...s, goto: BASE + (s.goto === "/redirect?to=/c/auth/login&from=login" ? "/login?to=/c/auth/enter" : s.goto) } : s)) : [{ goto: `${BASE}/c/${c.name}` }, ...c.steps];
    let last = null;
    for (const s of steps) {
      last = await session.step(s);
      if (last.status !== "ok") break;
    }
    const got = last.status === "ok" ? "ok" : last.reason ? last.reason.code : last.status;
    const want = ENGINE === "light" && !LAYOUT && c.light ? c.light : c.want;
    const good = got === want;
    if (!good) bad++;
    if (!good || VERBOSE) console.log(`${good ? "ok  " : "FAIL"} ${c.name.padEnd(30)} want ${want.padEnd(20)} got ${got}${last.reason ? "  — " + String(last.reason.message).slice(0, 110) : ""}${last.warnings && last.warnings.length ? "  [warning: " + last.warnings[0].slice(0, 90) + "]" : ""}`);
  }
  console.log(`\nrules (${ENGINE}${LAYOUT ? " + layout check" : ""}): ${ran - bad} of ${ran} cases as expected${layout ? `; layout checks: ${layout.stats.checks}` : ""}`);
  if (layout) await layout.close();
  await engine.close();
  await worker.terminate();
  setTimeout(() => process.exit(bad ? 1 : 0), 30);
})();
