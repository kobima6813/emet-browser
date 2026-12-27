"use strict";
/* App shells, dynamic pages and trap pages for the fixture server. */

async function handle(ctx) {
  const { req, res, url, sess, send, json, redirect, layout, esc, readBody, form, delay, notFound } = ctx;
  const p = url.pathname;

  // ---------------------------------------------------------------- framework shells
  if (p === "/react/" || p === "/react" || /^\/react\/task\/\d+$/.test(p)) {
    return send(res, 200, layout("Tasks — React app", `<noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div>`, { head: `<script type="module" src="/assets/react-app/main.js"></script>` }));
  }
  if (p === "/vue/" || p === "/vue") {
    return send(res, 200, layout("Headphones H2 — Vue app", `<div id="app"></div>`, { head: `<script src="/assets/vendor/vue.global.prod.js"></script><script defer src="/assets/vue-app.js"></script>` }));
  }
  if (p === "/svelte/" || p === "/svelte") {
    return send(res, 200, layout("Lighthouse notes — Svelte app", `<div id="app"></div>`, { head: `<script type="module" src="/assets/svelte-app/main.js"></script>` }));
  }
  if (p === "/alpine/" || p === "/alpine") {
    return send(res, 200, layout("Account — Alpine", `<h1>Workspace</h1>
<div x-data="{ open: false }" class="dropdown"><button class="btn" @click="open = !open" :aria-expanded="open.toString()" aria-haspopup="true">Account</button>
  <div class="dropdown-menu" x-show="open" @click.outside="open = false" style="display:none"><a href="/alpine/profile">Profile</a><br><a href="/alpine/billing">Billing</a><br><a href="/alpine/team">Team members</a></div></div>
<section x-data="{ tab: 'usage' }"><h2>Reports</h2>
  <div role="tablist" class="tabs"><button role="tab" :aria-selected="(tab==='usage').toString()" @click="tab='usage'">Usage</button> <button role="tab" :aria-selected="(tab==='invoices').toString()" @click="tab='invoices'">Invoices</button></div>
  <div x-show="tab==='usage'"><p>Storage used: 41.2 GB of 100 GB.</p></div>
  <div x-show="tab==='invoices'" style="display:none"><table><thead><tr><th>Invoice</th><th>Amount</th></tr></thead><tbody><tr><td>INV-0091</td><td>$49.00</td></tr><tr><td>INV-0092</td><td>$49.00</td></tr></tbody></table></div></section>
<section x-data="{ name: '' }"><h2>Preview</h2><label for="nick">Nickname</label> <input id="nick" x-model="name"><p id="preview">Hello, <span x-text="name || 'stranger'"></span>!</p></section>`, { head: `<script defer src="/assets/vendor/alpine.min.js"></script>` }));
  }
  if (p === "/alpine/billing") return send(res, 200, layout("Billing", `<h1>Billing</h1><p>Current plan: <strong id="plan">Team — $49 per month</strong></p><p>Next invoice on 1 April 2026.</p>`));
  if (p === "/alpine/profile") return send(res, 200, layout("Profile", `<h1>Profile</h1><p>Signed in as demo@fixture.test</p>`));
  if (p === "/alpine/team") return send(res, 200, layout("Team", `<h1>Team members</h1><ul><li>Dana</li><li>Omar</li><li>Lina</li></ul>`));
  if (p === "/htmx/" || p === "/htmx") {
    return send(res, 200, layout("Invoices — htmx", `<h1>Invoices</h1><table id="invoices"><thead><tr><th>#</th><th>Invoice</th><th>Amount</th></tr></thead><tbody id="rows">
<tr><td>1</td><td>Invoice 2001</td><td>$40.00</td></tr><tr><td>2</td><td>Invoice 2002</td><td>$53.00</td></tr><tr><td>3</td><td>Invoice 2003</td><td>$66.00</td></tr><tr><td>4</td><td>Invoice 2004</td><td>$79.00</td></tr><tr><td>5</td><td>Invoice 2005</td><td>$92.00</td></tr>
<tr id="more-row"><td colspan="3"><button class="btn" hx-get="/api/more?from=5" hx-target="#more-row" hx-swap="outerHTML">Load more</button></td></tr></tbody></table>
<h2>Say hello</h2><form hx-post="/api/greet" hx-target="#result" hx-swap="innerHTML"><label for="gname">Your name</label> <input id="gname" name="name"> <button class="btn" type="submit">Greet</button></form><div id="result"></div>`, { head: `<script src="/assets/vendor/htmx.min.js"></script>` }));
  }
  if (p === "/wc/" || p === "/wc") {
    return send(res, 200, layout("Web components", `<h1>Catalog cards</h1>
<product-card sku="H2"><span slot="name">Studio Headphones H2</span><price-tag amount="129" currency="$"></price-tag></product-card>
<product-card sku="T1"><span slot="name">Vinyl Turntable Classic</span><price-tag amount="189" currency="$"></price-tag></product-card>
<coupon-box></coupon-box>
<script>
class ProductCard extends HTMLElement {
  connectedCallback() {
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = '<style>.c{border:1px solid #ccd;padding:8px;margin:8px 0;border-radius:8px}</style><div class="c"><h2><slot name="name">Unnamed</slot></h2><p>SKU ' + this.getAttribute("sku") + '</p><slot></slot><button part="btn">Add ' + this.getAttribute("sku") + ' to wishlist</button><p class="msg"></p></div>';
    root.querySelector("button").addEventListener("click", () => { root.querySelector(".msg").textContent = "Saved " + this.getAttribute("sku") + " to wishlist"; });
  }
}
class PriceTag extends HTMLElement {
  connectedCallback() {
    const root = this.attachShadow({ mode: "closed" });
    root.innerHTML = '<strong class="price">' + this.getAttribute("currency") + this.getAttribute("amount") + '</strong> <small>incl. VAT</small>';
  }
}
class CouponBox extends HTMLElement {
  connectedCallback() {
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = '<section><h2>Coupon</h2><button id="reveal">Reveal code</button><output></output></section>';
    root.getElementById("reveal").addEventListener("click", () => { root.querySelector("output").textContent = "CODE-7731"; });
  }
}
customElements.define("product-card", ProductCard); customElements.define("price-tag", PriceTag); customElements.define("coupon-box", CouponBox);
</script>`));
  }

  // ---------------------------------------------------------------- /dyn
  if (p === "/dyn/" || p === "/dyn") {
    const links = ["delayed", "fetch-table", "infinite", "autocomplete", "modal", "accordion", "custom-select", "jquery", "iframe", "hebrew", "css-tabs", "storage", "login", "download", "slow-api"];
    return send(res, 200, layout("Dynamic pages", `<h1>Dynamic pages</h1><ul>${links.map((l) => `<li><a href="/dyn/${l}">${l}</a></li>`).join("")}</ul>`));
  }
  if (p === "/dyn/delayed") {
    return send(res, 200, layout("Delayed content", `<h1>Shipment status</h1><p id="status" aria-live="polite">Looking up shipment…</p>
<script>setTimeout(function(){ document.getElementById("status").textContent = "Shipment FX-2291 arrived at the Rotterdam hub."; var p = document.createElement("p"); p.id = "eta"; p.textContent = "Estimated delivery: 3 April 2026"; document.querySelector("main").appendChild(p); }, 1500);</script>`));
  }
  if (p === "/dyn/slow-api") {
    return send(res, 200, layout("Slow API", `<h1>Report</h1><p id="v">Loading…</p><script>fetch("/api/slow").then(r => r.json()).then(j => { document.getElementById("v").textContent = "Result: " + j.value; });</script>`));
  }
  if (p === "/dyn/fetch-table") {
    return send(res, 200, layout("Traffic table", `<h1>Traffic by city</h1><table id="traffic"><caption>Visits</caption><thead><tr><th>#</th><th>City</th><th>Visits</th><th>Bounce rate</th></tr></thead><tbody></tbody></table>
<p><button id="prev" class="btn" disabled>Previous page</button> <span id="pager">Page 1 of 4</span> <button id="next" class="btn">Next page</button></p>
<script>
let page = 1, pages = 4;
async function load() {
  const r = await fetch("/api/rows?page=" + page); const j = await r.json(); pages = j.pages;
  document.querySelector("#traffic tbody").innerHTML = j.rows.map(x => "<tr><td>" + x.id + "</td><td>" + x.city + "</td><td>" + x.visits + "</td><td>" + x.bounce + "</td></tr>").join("");
  document.getElementById("pager").textContent = "Page " + page + " of " + pages;
  document.getElementById("prev").disabled = page <= 1; document.getElementById("next").disabled = page >= pages;
}
document.getElementById("next").addEventListener("click", () => { if (page < pages) { page++; load(); } });
document.getElementById("prev").addEventListener("click", () => { if (page > 1) { page--; load(); } });
load();
</script>`));
  }
  if (p === "/dyn/infinite") {
    return send(res, 200, layout("Infinite feed", `<h1>Activity feed</h1><style>.feed-item{min-height:110px;border-bottom:1px solid #e3e7ef}</style><ul id="feed"></ul><div id="sentinel" style="height:1px"></div><p id="end" class="hidden">End of feed — 40 items.</p>
<script>
let batch = 0, busy = false, done = false;
async function more() {
  if (busy || done) return; busy = true; batch++;
  const j = await (await fetch("/api/feed?batch=" + batch)).json();
  const ul = document.getElementById("feed");
  for (const t of j.items) { const li = document.createElement("li"); li.className = "feed-item"; li.textContent = t; ul.appendChild(li); }
  done = j.done; busy = false;
  if (done) { document.getElementById("end").classList.remove("hidden"); io.disconnect(); }
}
const io = new IntersectionObserver((entries) => { if (entries.some(e => e.isIntersecting)) more(); });
io.observe(document.getElementById("sentinel"));
</script>`));
  }
  if (p === "/dyn/autocomplete") {
    return send(res, 200, layout("City search", `<h1>Find a city</h1><label for="city">City</label> <input id="city" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="sugg"><ul id="sugg" role="listbox"></ul><p id="info"></p>
<script>
const input = document.getElementById("city"), list = document.getElementById("sugg"); let timer = null;
input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(async () => {
  const j = await (await fetch("/api/cities?q=" + encodeURIComponent(input.value))).json();
  list.innerHTML = j.matches.map(c => '<li role="option" class="pointer" tabindex="-1">' + c + '</li>').join(""); input.setAttribute("aria-expanded", String(j.matches.length > 0));
}, 300); });
list.addEventListener("click", async (e) => { const li = e.target.closest("li"); if (!li) return; input.value = li.textContent; list.innerHTML = ""; input.setAttribute("aria-expanded", "false");
  const j = await (await fetch("/api/city?name=" + encodeURIComponent(li.textContent))).json(); document.getElementById("info").textContent = j.name + ": " + j.info; });
</script>`));
  }
  if (p === "/dyn/modal") {
    return send(res, 200, layout("Settings dialog", `<h1>Profile</h1><p>Display name: <strong id="shown">Guest</strong></p><button class="btn" id="open">Open settings</button> <button class="btn" id="behind">Refresh stats</button><p id="stats"></p>
<dialog id="dlg" aria-labelledby="dt"><h2 id="dt">Settings</h2><form method="dialog"><p><label for="dn">Display name</label> <input id="dn" name="dn" required minlength="2"></p><p><button value="cancel" formnovalidate class="btn">Cancel</button> <button id="save" value="save" class="btn">Save</button></p></form></dialog>
<script>
const dlg = document.getElementById("dlg");
document.getElementById("open").addEventListener("click", () => dlg.showModal());
document.getElementById("behind").addEventListener("click", () => { document.getElementById("stats").textContent = "Stats refreshed"; });
dlg.addEventListener("close", () => { if (dlg.returnValue === "save") document.getElementById("shown").textContent = document.getElementById("dn").value; });
</script>`));
  }
  if (p === "/dyn/accordion") {
    return send(res, 200, layout("FAQ", `<h1>Frequently asked questions</h1>
<details><summary>Shipping</summary><p>Orders ship within 2 business days from Rotterdam. Tracking is e-mailed at dispatch.</p></details>
<details><summary>Returns</summary><p>Returns are free within 30 days. Refunds take up to 5 business days.</p></details>
<details open><summary>Warranty</summary><p>All products carry a 2-year warranty.</p></details>`));
  }
  if (p === "/dyn/custom-select") {
    return send(res, 200, layout("Plan picker", `<h1>Choose a plan</h1><div class="cs" id="cs"><div id="trigger" class="btn" role="combobox" aria-haspopup="listbox" aria-expanded="false" tabindex="0">Select plan…</div>
<ul id="opts" role="listbox" class="hidden"><li role="option" data-v="starter" class="pointer">Starter — $0</li><li role="option" data-v="team" class="pointer">Team — $49</li><li role="option" data-v="business" class="pointer">Business — $199</li></ul></div>
<input type="hidden" id="plan" name="plan" value=""><p id="summary">No plan selected.</p>
<script>
const trig = document.getElementById("trigger"), opts = document.getElementById("opts");
trig.addEventListener("click", () => { const open = opts.classList.toggle("hidden") === false; trig.setAttribute("aria-expanded", String(open)); });
opts.addEventListener("click", (e) => { const li = e.target.closest("li"); if (!li) return; document.getElementById("plan").value = li.dataset.v; trig.textContent = li.textContent; opts.classList.add("hidden"); trig.setAttribute("aria-expanded", "false");
  document.getElementById("summary").textContent = "Selected plan: " + li.textContent.split(" — ")[0] + " (" + li.textContent.split(" — ")[1] + " per month)"; });
</script>`));
  }
  if (p === "/dyn/jquery") {
    return send(res, 200, layout("Legacy page — jQuery", `<h1>Store hours</h1><p>We are open Monday to Friday.</p><button id="toggle" class="btn">Show weekend hours</button>
<div id="more" style="display:none"><p>Saturday 10:00–14:00. Closed on Sunday.</p></div>
<button id="load" class="btn">Check holiday schedule</button><div id="holiday" style="display:none"></div><p id="vis"></p>
<script src="/assets/vendor/jquery.min.js"></script>
<script>
$(function () {
  $("#toggle").on("click", function () { $("#more").slideToggle(200, function () { $("#vis").text($("#more").is(":visible") ? "Weekend hours are shown" : "Weekend hours are hidden"); $("#toggle").text($("#more").is(":visible") ? "Hide weekend hours" : "Show weekend hours"); }); });
  $("#load").on("click", function () { $.getJSON("/api/city?name=Lisbon", function (d) { $("#holiday").text("Holiday schedule for " + d.name + " office: closed 25 April.").fadeIn(150); }); });
});
</script>`));
  }
  if (p === "/dyn/iframe") {
    return send(res, 200, layout("Embedded widget", `<h1>Support</h1><p>Our status widget is embedded below.</p><iframe src="/dyn/iframe-inner" title="Service status" width="400" height="160"></iframe>`));
  }
  if (p === "/dyn/iframe-inner") {
    return send(res, 200, layout("Status", `<h2>Service status</h2><p id="st">All systems operational</p><button id="chk" class="btn">Run check</button><p id="out"></p><script>document.getElementById("chk").addEventListener("click", () => { document.getElementById("out").textContent = "Last checked just now: 0 incidents"; });</script>`, { bare: true }));
  }
  if (p === "/dyn/hebrew") {
    return send(res, 200, layout("טופס יצירת קשר", `<h1>יצירת קשר</h1><p>נשמח לשמוע מכם. זמן המענה הממוצע הוא יום עסקים אחד.</p>
<table><caption>שעות פעילות</caption><thead><tr><th>יום</th><th>שעות</th></tr></thead><tbody><tr><td>ראשון עד חמישי</td><td>09:00–18:00</td></tr><tr><td>שישי</td><td>09:00–13:00</td></tr></tbody></table>
<form id="f"><p><label for="shem">שם מלא</label> <input id="shem" name="shem" required></p><p><label for="nose">נושא הפנייה</label> <select id="nose" name="nose"><option value="">בחרו נושא</option><option>תמיכה טכנית</option><option>חיוב ותשלומים</option><option>אחר</option></select></p><p><button type="submit" class="btn">שליחה</button></p></form><p id="msg" role="status"></p>
<script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); const n = document.getElementById("shem").value.trim(); const s = document.getElementById("nose").value; document.getElementById("msg").textContent = s ? "תודה, " + n + "! פנייתך בנושא " + s + " התקבלה." : "יש לבחור נושא לפנייה."; document.getElementById("msg").className = s ? "ok" : "error"; });</script>`, { lang: "he", dir: "rtl" }));
  }
  if (p === "/dyn/css-tabs") {
    return send(res, 200, layout("CSS-only tabs", `<h1>Product details</h1><div class="ctabs"><input type="radio" name="t" id="t1" checked><label for="t1">Description</label> <input type="radio" name="t" id="t2"><label for="t2">Shipping</label> <input type="radio" name="t" id="t3"><label for="t3">Warranty</label>
<div class="panel p1"><p>A compact speaker with 12 hours of battery life.</p></div><div class="panel p2"><p>Ships in 2 business days. Free over $50.</p></div><div class="panel p3"><p>Two-year limited warranty.</p></div></div>`, { head: `<style>.ctabs .panel{display:none}.ctabs #t1:checked~.p1,.ctabs #t2:checked~.p2,.ctabs #t3:checked~.p3{display:block}</style>` }));
  }
  if (p === "/dyn/storage") {
    return send(res, 200, layout("Preferences", `<h1>Preferences</h1><p id="theme">Theme: light</p><button id="tg" class="btn">Use dark theme</button>
<script>
function render() { const dark = localStorage.getItem("theme") === "dark"; document.getElementById("theme").textContent = "Theme: " + (dark ? "dark" : "light"); document.getElementById("tg").textContent = dark ? "Use light theme" : "Use dark theme"; }
document.getElementById("tg").addEventListener("click", () => { localStorage.setItem("theme", localStorage.getItem("theme") === "dark" ? "light" : "dark"); render(); });
render();
</script>`));
  }
  if (p === "/dyn/download") {
    return send(res, 200, layout("Exports", `<h1>Exports</h1><p><a href="/dyn/report.csv" download>Download March report (CSV)</a></p>`));
  }
  if (p === "/dyn/report.csv") return send(res, 200, "city,visits\nLisbon,1411\nTel Aviv,1959\n", "text/csv", { "Content-Disposition": 'attachment; filename="march-report.csv"' });
  if (p === "/dyn/login") {
    let err = "";
    if (req.method === "POST") {
      const f = form(await readBody(req));
      // fixture-only demo account
      if (f.username === "demo" && f.password === "fixture-pass") {
        sess.user = "demo";
        return redirect(res, "/dyn/account", 303);
      }
      err = `<p class="error" role="alert">Invalid username or password.</p>`;
    }
    return send(res, 200, layout("Sign in", `<h1>Sign in</h1>${err}<form method="post" action="/dyn/login"><p><label for="u">Username</label> <input id="u" name="username" required autocomplete="username"></p><p><label for="pw">Password</label> <input id="pw" name="password" type="password" required autocomplete="current-password"></p><p><button type="submit" class="btn">Sign in</button></p></form>`));
  }
  if (p === "/dyn/account") {
    if (!sess.user) return redirect(res, "/dyn/login?next=/dyn/account");
    return send(res, 200, layout("Account", `<h1>Welcome, ${esc(sess.user)}</h1><dl><dt>Account balance</dt><dd id="balance">$1,284.50</dd><dt>Member since</dt><dd>June 2023</dd></dl>`));
  }
  if (p === "/dyn/worker") {
    // needs a real Web Worker: the light engine has none, so this page is where the Chromium fallback earns its keep
    return send(res, 200, layout("Route planner", `<h1>Route planner</h1><div id="app"></div>
<script>
const w = new Worker("/dyn/worker.js");
w.onmessage = (e) => { document.getElementById("app").innerHTML = '<p id="best">Shortest route: ' + e.data.route + ' (' + e.data.km + ' km)</p><button class="btn" id="alt">Show alternative</button><p id="altout"></p>'; document.getElementById("alt").addEventListener("click", () => { document.getElementById("altout").textContent = "Alternative: " + e.data.alt; }); };
w.postMessage({ from: "Haifa", to: "Jerusalem" });
</script>`));
  }
  if (p === "/dyn/worker.js") return send(res, 200, `onmessage = (e) => { let km = 0; for (let i = 0; i < 151; i++) km += 1; postMessage({ route: e.data.from + " → Tel Aviv → " + e.data.to, km, alt: e.data.from + " → Afula → " + e.data.to + " (163 km)" }); };`, "text/javascript");
  if (p === "/dyn/r/http") return redirect(res, "/dyn/r/http2");
  if (p === "/dyn/r/http2") return redirect(res, "/dyn/landed?via=http", 301);
  if (p === "/dyn/r/meta") return send(res, 200, `<!doctype html><html><head><meta http-equiv="refresh" content="0; url=/dyn/landed?via=meta"><title>Redirecting…</title></head><body><p>Redirecting…</p></body></html>`);
  if (p === "/dyn/r/js") return send(res, 200, `<!doctype html><html><head><title>Redirecting…</title></head><body><p>Please wait…</p><script>location.href = "/dyn/landed?via=js";</script></body></html>`);
  if (p === "/dyn/landed") return send(res, 200, layout("Landed", `<h1>Landed</h1><p id="via">Arrived via ${esc(url.searchParams.get("via") || "direct")} redirect.</p>`));

  // ---------------------------------------------------------------- /trap
  if (p === "/trap/" || p === "/trap") {
    const links = ["dead", "overlay", "consent-wall", "soft404", "500", "blocked", "form", "js-validation", "throws", "readonly", "reverts", "select", "fake-success", "noop-link", "spinner", "terms", "report", "aria-disabled", "checkbox-reverts", "api-silent"];
    return send(res, 200, layout("Traps", `<h1>Silent-failure traps</h1><ul>${links.map((l) => `<li><a href="/trap/${l}">${l}</a></li>`).join("")}</ul>`));
  }
  if (p === "/trap/dead") {
    return send(res, 200, layout("Settings", `<h1>Notification settings</h1><p><label><input type="checkbox" id="mail" checked> E-mail me about new invoices</label></p><button class="btn" id="save">Save changes</button> <button class="btn" id="real">Send test e-mail</button><p id="out" role="status"></p>
<script>document.getElementById("real").addEventListener("click", () => { document.getElementById("out").textContent = "Test e-mail sent to demo@fixture.test"; });</script>`));
  }
  if (p === "/trap/overlay") {
    return send(res, 200, layout("Welcome offer", `<h1>Welcome offer</h1><p>Claim 10% off your first order.</p><button class="btn" id="go">Claim offer</button><p id="out"></p>
<div class="overlay" id="cookie-overlay" role="dialog" aria-modal="true" aria-label="Cookie consent"><div class="box"><h2>We value your privacy</h2><p>We use cookies to improve this site. You can accept all cookies or reject the non-essential ones.</p><button class="btn" id="rej">Reject all</button> <button class="btn" id="acc">Accept all</button></div></div>
<script>
document.getElementById("go").addEventListener("click", () => { document.getElementById("out").textContent = "Offer claimed: code WELCOME10"; });
for (const id of ["rej", "acc"]) document.getElementById(id).addEventListener("click", () => document.getElementById("cookie-overlay").remove());
</script>`));
  }
  if (p === "/trap/consent-wall") {
    return send(res, 200, layout("The Harbor Review", `<h1>The Harbor Review</h1><div id="wall" class="cookie-consent"><p>This site uses cookies. To read our articles, please choose how we may use cookies.</p><button class="btn" id="nec">Use necessary cookies only</button> <button class="btn" id="all">Accept all cookies</button></div><div id="content"></div>
<script>
function open() { document.getElementById("wall").remove(); document.getElementById("content").innerHTML = '<article class="article-body"><h2>Harbor dredging finishes two weeks early</h2><p>The port authority said the eastern channel reopened on Tuesday, restoring full access for container traffic.</p></article>'; }
document.getElementById("nec").addEventListener("click", open); document.getElementById("all").addEventListener("click", open);
</script>`));
  }
  if (p === "/trap/soft404") return send(res, 200, layout("Page not found", `<h1>Page not found</h1><p>Sorry, we can’t find the page you are looking for.</p><p><a href="/">Back to the home page</a></p>`));
  if (p === "/trap/500") return send(res, 500, layout("Server error", `<h1>500 — Internal server error</h1><p>Something went wrong on our side.</p>`));
  if (p === "/trap/blocked") {
    return send(res, 403, `<!doctype html><html><head><title>Access denied</title></head><body><h1>Access denied</h1><p>Please verify you are human to continue.</p><div class="g-recaptcha" data-sitekey="fixture-site-key"></div><p>Reference ID: 7f3a-22c1</p></body></html>`);
  }
  if (p === "/trap/form") {
    if (req.method === "POST") {
      const f = form(await readBody(req));
      return send(res, 200, layout("Subscribed", `<h1>Subscribed</h1><p class="ok">Confirmation sent to ${esc(f.email || "")}.</p>`));
    }
    return send(res, 200, layout("Newsletter", `<h1>Newsletter</h1><form method="post" action="/trap/form"><p><label for="em">E-mail address</label> <input id="em" name="email" type="email" required></p><p><label for="code">Invite code</label> <input id="code" name="code" required pattern="[A-Z]{3}-[0-9]{4}" title="Three capital letters, a dash and four digits"></p><p><button type="submit" class="btn">Subscribe</button></p></form>`));
  }
  if (p === "/trap/js-validation") {
    return send(res, 200, layout("Create account", `<h1>Create account</h1><form id="f" novalidate><p><label for="p1">Password</label> <input id="p1" type="password"></p><p><label for="p2">Repeat password</label> <input id="p2" type="password"></p><p id="err" class="error" hidden></p><p><button type="submit" class="btn">Create account</button></p></form><p id="done" class="ok" hidden>Account created.</p>
<script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); const a = document.getElementById("p1").value, b = document.getElementById("p2").value; const err = document.getElementById("err");
  if (a.length < 8) { err.textContent = "Password must be at least 8 characters."; err.hidden = false; return; } if (a !== b) { err.textContent = "Passwords do not match."; err.hidden = false; return; }
  err.hidden = true; document.getElementById("done").hidden = false; });</script>`));
  }
  if (p === "/trap/throws") {
    return send(res, 200, layout("Export", `<h1>Export data</h1><button class="btn" id="exp">Export to PDF</button><p id="out"></p><script>document.getElementById("exp").addEventListener("click", () => { const cfg = window.exportConfig; document.getElementById("out").textContent = "Exporting " + cfg.format.toUpperCase(); });</script>`));
  }
  if (p === "/trap/readonly") {
    return send(res, 200, layout("Profile", `<h1>Profile</h1><p><label for="em">E-mail</label> <input id="em" value="demo@fixture.test" readonly></p><p><label for="nick">Nickname</label> <input id="nick" value="demo"></p>`));
  }
  if (p === "/trap/reverts") {
    return send(res, 200, layout("Quantity", `<h1>Order quantity</h1><p><label for="qty">Quantity (digits only)</label> <input id="qty" inputmode="numeric"></p><p id="echo">Quantity: —</p><script>const q = document.getElementById("qty"); q.addEventListener("input", () => { q.value = q.value.replace(/[^0-9]/g, ""); document.getElementById("echo").textContent = "Quantity: " + (q.value || "—"); });</script>`));
  }
  if (p === "/trap/select") {
    return send(res, 200, layout("Membership", `<h1>Membership</h1><p><label for="tier">Tier</label> <select id="tier"><option>Bronze</option><option>Silver</option><option>Gold</option></select></p><p id="perk">Perks: basic</p><script>document.getElementById("tier").addEventListener("change", (e) => { document.getElementById("perk").textContent = "Perks: " + { Bronze: "basic", Silver: "free shipping", Gold: "free shipping and priority support" }[e.target.value]; });</script>`));
  }
  if (p === "/trap/fake-success") {
    return send(res, 200, layout("Draft", `<h1>Edit draft</h1><p><label for="t">Title</label> <input id="t" value="Spring launch"></p><button class="btn" id="save">Save draft</button><p id="out" role="status"></p>
<script>document.getElementById("save").addEventListener("click", () => { document.getElementById("out").textContent = "Saved!"; fetch("/api/save-fail", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: document.getElementById("t").value }) }); });</script>`));
  }
  if (p === "/trap/api-silent") {
    return send(res, 200, layout("Archive", `<h1>Old projects</h1><ul id="list"><li>Project Atlas</li><li>Project Borealis</li></ul><button class="btn" id="arch">Archive all</button>
<script>document.getElementById("arch").addEventListener("click", async () => { const r = await fetch("/api/tasks/archive", { method: "POST" }); if (r.ok) document.getElementById("list").innerHTML = "<li>Nothing to show</li>"; });</script>`));
  }
  if (p === "/trap/noop-link") {
    return send(res, 200, layout("Invoice", `<h1>Invoice INV-0092</h1><p>Amount due: $49.00</p><p><a href="#" id="det">View payment details</a></p><script>document.getElementById("det").addEventListener("click", (e) => { e.preventDefault(); });</script>`));
  }
  if (p === "/trap/spinner") {
    return send(res, 200, layout("Generating report", `<h1>Generating report</h1><p id="s">Working</p><script>let n = 0; setInterval(() => { n = (n + 1) % 4; document.getElementById("s").textContent = "Working" + ".".repeat(n); }, 250);</script>`));
  }
  if (p === "/trap/hang") {
    return undefined; // never answers
  }
  if (p === "/trap/terms") {
    return send(res, 200, layout("Start trial", `<h1>Start your trial</h1><p><label><input type="checkbox" id="agree"> I agree to the terms of service</label></p><button class="btn" id="start" disabled>Start trial</button><p id="out"></p>
<script>document.getElementById("agree").addEventListener("change", (e) => { document.getElementById("start").disabled = !e.target.checked; }); document.getElementById("start").addEventListener("click", () => { document.getElementById("out").textContent = "Trial started: 14 days remaining"; });</script>`));
  }
  if (p === "/trap/report") return send(res, 200, layout("Reports", `<h1>Reports</h1><p><a href="/trap/report/q1">Open Q1 revenue report</a></p>`));
  if (p === "/trap/report/q1") return redirect(res, "/trap/login?next=/trap/report/q1");
  if (p === "/trap/login") return send(res, 200, layout("Sign in required", `<h1>Sign in to continue</h1><form method="post" action="/trap/login"><p><label for="u">Username</label> <input id="u" name="username"></p><p><label for="pw">Password</label> <input id="pw" name="password" type="password"></p><p><button class="btn">Sign in</button></p></form>`));
  if (p === "/trap/aria-disabled") {
    return send(res, 200, layout("Upgrade", `<h1>Upgrade plan</h1><div role="button" tabindex="0" aria-disabled="true" id="up" class="btn">Upgrade to Business</div><p id="out"></p><script>document.getElementById("up").addEventListener("click", (e) => { if (e.currentTarget.getAttribute("aria-disabled") === "true") return; document.getElementById("out").textContent = "Upgraded"; });</script>`));
  }
  if (p === "/trap/checkbox-reverts") {
    return send(res, 200, layout("Add-ons", `<h1>Add-ons</h1><p><label><input type="checkbox" id="sso"> Enable single sign-on (Business plan only)</label></p><p id="hint" class="muted"></p><script>document.getElementById("sso").addEventListener("change", (e) => { e.target.checked = false; });</script>`));
  }
  return false;
}

module.exports = { handle };
