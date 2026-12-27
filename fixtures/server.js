"use strict";
/*
 * Local test sites for emet (development fixtures).
 *   node fixtures/server.js [port]         prints  FIXTURES_URL=http://127.0.0.1:PORT
 *
 * /docs    static multi-page site (tables, definition lists)
 * /shop    server-rendered shop: search, filter, sort, pagination, cart (cookie session), checkout
 * /react   React 19 SPA as an ES-module bundle: client routing, fetch, controlled inputs, lazy chunk
 * /vue     Vue 3 app: tabs, sortable table, async data, v-model form
 * /svelte  Svelte 5 app as an ES module: long article, bound inputs, transitions
 * /alpine  Alpine.js: dropdown, accordion      /htmx  htmx: load-more, form swap
 * /wc      web components with open and closed shadow roots
 * /dyn     vanilla dynamic pages: timers, fetch, IntersectionObserver, <dialog>, jQuery, iframes, Hebrew/RTL…
 * /trap    silent-failure traps: dead buttons, overlays, soft 404s, blocks, validation, failing APIs…
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const PUBLIC = path.join(__dirname, "public");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const money = (n) => "$" + n.toFixed(2);

const CSS = `
*{box-sizing:border-box} body{font-family:system-ui,sans-serif;margin:0;color:#1d2433;line-height:1.5}
header.site{display:flex;gap:16px;align-items:center;padding:10px 20px;background:#14213d;color:#fff}
header.site a{color:#fff;text-decoration:none} main{padding:20px;max-width:960px;margin:0 auto}
nav.crumbs a{margin-right:8px} table{border-collapse:collapse;margin:12px 0} th,td{border:1px solid #cdd3df;padding:6px 10px;text-align:left}
.hidden{display:none} .sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
.error,.alert-danger{color:#b00020;font-weight:600} .ok{color:#0a7d33} .muted{color:#667}
.btn{display:inline-block;padding:6px 12px;border:1px solid #14213d;border-radius:6px;background:#fff;cursor:pointer}
.btn[disabled]{opacity:.5;cursor:not-allowed} .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
.card{border:1px solid #cdd3df;border-radius:8px;padding:10px} .price{font-weight:700}
.overlay{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:1000;display:flex;align-items:center;justify-content:center}
.overlay .box{background:#fff;padding:20px;border-radius:10px;max-width:420px}
.backdrop{position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.5);z-index:900}
.tabs [role=tab][aria-selected=true]{font-weight:700;border-bottom:2px solid #14213d}
.dropdown-menu{border:1px solid #cdd3df;padding:6px;background:#fff} .pointer{cursor:pointer}
footer.site{padding:20px;color:#667;border-top:1px solid #e3e7ef;margin-top:40px}
`;

function layout(title, body, { head = "", lang = "en", dir = "ltr", bare = false } = {}) {
  return `<!doctype html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="stylesheet" href="/static/site.css">
${head}
</head>
<body>
${bare ? "" : `<header class="site"><a href="/"><strong>Fixture Co.</strong></a><nav aria-label="Primary"><a href="/docs/">Docs</a> <a href="/shop/">Shop</a> <a href="/dyn/">Dynamic</a> <a href="/trap/">Traps</a></nav></header>`}
<main>
${body}
</main>
${bare ? "" : `<footer class="site">© Fixture Co. — test content only</footer>`}
</body>
</html>`;
}

// ------------------------------------------------------------------ data
const CATS = ["Kitchen", "Audio", "Outdoor", "Office"];
const PRODUCTS = [
  ["Copper Kettle 1.5L", "Kitchen", 64.0, 12, 4.6], ["Cast Iron Skillet 26cm", "Kitchen", 39.5, 30, 4.8], ["Pour-Over Coffee Set", "Kitchen", 48.0, 7, 4.4],
  ["Bamboo Cutting Board", "Kitchen", 22.0, 0, 4.1], ["Ceramic Knife Trio", "Kitchen", 31.25, 18, 3.9], ["Digital Kitchen Scale", "Kitchen", 18.9, 44, 4.5],
  ["Studio Headphones H2", "Audio", 129.0, 9, 4.7], ["Bluetooth Speaker Mini", "Audio", 35.0, 51, 4.2], ["Vinyl Turntable Classic", "Audio", 189.0, 4, 4.6],
  ["USB Condenser Microphone", "Audio", 74.5, 15, 4.3], ["Noise-Cancelling Earbuds", "Audio", 99.0, 22, 4.4], ["Portable DAC Amp", "Audio", 58.0, 0, 4.0],
  ["Trail Backpack 30L", "Outdoor", 84.0, 13, 4.5], ["Insulated Water Bottle", "Outdoor", 24.0, 80, 4.7], ["Compact Camping Stove", "Outdoor", 46.0, 6, 4.2],
  ["Ultralight Tent 2P", "Outdoor", 219.0, 3, 4.8], ["Headlamp 400lm", "Outdoor", 27.5, 37, 4.3], ["Trekking Poles Pair", "Outdoor", 52.0, 11, 4.1],
  ["Mechanical Keyboard K8", "Office", 92.0, 16, 4.6], ["Ergonomic Mouse M3", "Office", 41.0, 28, 4.4], ["Monitor Arm Single", "Office", 67.0, 9, 4.2],
  ["Desk Lamp LED", "Office", 33.0, 25, 4.5], ["Notebook Set A5", "Office", 12.5, 120, 4.0], ["Standing Desk Mat", "Office", 55.0, 8, 4.3],
].map(([name, cat, price, stock, rating], i) => ({ id: i + 1, name, cat, price, stock, rating, sku: "SKU-" + String(1000 + i * 7) }));

const sessions = new Map();
let orderSeq = 4100;
function sessionOf(req, res) {
  const m = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || "");
  let sid = m && sessions.has(m[1]) ? m[1] : null;
  if (!sid) {
    sid = crypto.randomBytes(8).toString("hex");
    sessions.set(sid, { cart: [], user: null, tasks: null, prefs: {} });
    res.setHeader("Set-Cookie", `sid=${sid}; Path=/; HttpOnly; SameSite=Lax`);
  }
  return sessions.get(sid);
}
const TASKS = () => [
  { id: 1, title: "Quarterly report", owner: "Dana", status: "open", due: "2026-03-14" },
  { id: 2, title: "Update onboarding guide", owner: "Omar", status: "open", due: "2026-03-20" },
  { id: 3, title: "Expense report review", owner: "Lina", status: "done", due: "2026-02-28" },
  { id: 4, title: "Renew domain names", owner: "Dana", status: "open", due: "2026-04-02" },
  { id: 5, title: "Plan team offsite", owner: "Noa", status: "blocked", due: "2026-05-11" },
  { id: 6, title: "Migrate billing database", owner: "Omar", status: "done", due: "2026-01-30" },
];
const REVIEWS = [
  { author: "Maya R.", stars: 5, text: "Solid build and the sound is balanced. Would buy again." },
  { author: "Jonas K.", stars: 4, text: "Comfortable for long sessions, cable is a bit short." },
  { author: "Priya S.", stars: 3, text: "Good value, but the case feels cheap." },
];
const CITIES = ["Amsterdam", "Athens", "Auckland", "Austin", "Barcelona", "Berlin", "Bogotá", "Boston", "Haifa", "Hamburg", "Helsinki", "Jerusalem", "Lisbon", "London", "Tel Aviv", "Tokyo", "Toronto"];
const CITY_INFO = { "Tel Aviv": "Population 474,000 · Time zone UTC+2", Lisbon: "Population 545,000 · Time zone UTC+0", Helsinki: "Population 658,000 · Time zone UTC+2" };

// ------------------------------------------------------------------ helpers
function send(res, status, body, type = "text/html; charset=utf-8", headers = {}) {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", ...headers });
  res.end(body);
}
const json = (res, obj, status = 200) => send(res, status, JSON.stringify(obj), "application/json");
const redirect = (res, to, status = 302) => send(res, status, "", "text/plain", { Location: to });
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}
const form = (text) => Object.fromEntries(new URLSearchParams(text));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ /docs
const PLANS = [["Starter", "$0", "1", "1 GB", "Community"], ["Team", "$49", "10", "100 GB", "E-mail"], ["Business", "$199", "50", "1 TB", "Priority"], ["Enterprise", "Custom", "Unlimited", "Unlimited", "Dedicated"]];
function docs(p, res) {
  const nav = `<nav class="crumbs" aria-label="Docs"><a href="/docs/">Overview</a><a href="/docs/pricing">Pricing</a><a href="/docs/api">API reference</a><a href="/docs/changelog">Changelog</a></nav>`;
  if (p === "/docs/" || p === "/docs") {
    return send(res, 200, layout("Docs — Overview", `${nav}<h1>Documentation</h1><p>Fixture Co. builds small tools for small teams. This site is the reference for plans, limits and the HTTP API.</p>
<h2>Getting started</h2><ol><li>Create a workspace.</li><li>Invite your team from <a href="/docs/pricing">a plan that fits</a>.</li><li>Generate an API key and read the <a href="/docs/api">API reference</a>.</li></ol>
<h2>Limits at a glance</h2><ul><li>Requests are limited to <strong>600 per minute</strong> per key.</li><li>Uploads are limited to 250 MB per file.</li><li>Webhooks retry for 24 hours.</li></ul>`));
  }
  if (p === "/docs/pricing") {
    return send(res, 200, layout("Docs — Pricing", `${nav}<h1>Pricing</h1><p>All plans are billed monthly. Annual billing saves 15%.</p>
<table id="plans"><caption>Plans</caption><thead><tr><th>Plan</th><th>Price</th><th>Seats</th><th>Storage</th><th>Support</th></tr></thead><tbody>
${PLANS.map((r) => `<tr>${r.map((c, i) => (i === 0 ? `<th scope="row">${c}</th>` : `<td>${c}</td>`)).join("")}</tr>`).join("\n")}
</tbody></table>
<h2>Support</h2><dl><dt>Support hours</dt><dd>09:00–17:00 UTC</dd><dt>First response</dt><dd>Within 4 business hours</dd><dt>Status page</dt><dd><a href="https://status.example.test/">status.example.test</a></dd></dl>
<p class="muted">Prices exclude VAT. <span class="hidden">Internal note: discount code STAFF50 — not for publication.</span></p>`));
  }
  if (p === "/docs/api") {
    return send(res, 200, layout("Docs — API reference", `${nav}<h1>API reference</h1><p>The API is JSON over HTTPS. Authenticate with the <code>Authorization: Bearer</code> header.</p>
<h2>List projects</h2><pre><code>GET /v1/projects?limit=20
Authorization: Bearer &lt;key&gt;</code></pre>
<table><thead><tr><th>Parameter</th><th>Type</th><th>Default</th><th>Description</th></tr></thead><tbody><tr><td>limit</td><td>integer</td><td>20</td><td>Page size, 1–100</td></tr><tr><td>cursor</td><td>string</td><td>—</td><td>Opaque cursor from the previous page</td></tr><tr><td>archived</td><td>boolean</td><td>false</td><td>Include archived projects</td></tr></tbody></table>
<h2>Errors</h2><p>Errors use standard status codes. A <code>429</code> means the rate limit of 600 requests per minute was exceeded.</p>`));
  }
  if (p === "/docs/changelog") {
    return send(res, 200, layout("Docs — Changelog", `${nav}<h1>Changelog</h1><article><h2>3.2.0 — 12 March 2026</h2><ul><li>Added project archiving.</li><li>Raised upload limit to 250 MB.</li></ul></article><article><h2>3.1.4 — 20 February 2026</h2><ul><li>Fixed webhook retries after timeouts.</li></ul></article>`));
  }
  return notFound(res);
}

// ------------------------------------------------------------------ /shop
function shopHeader(sess) {
  const n = sess.cart.reduce((a, c) => a + c.qty, 0);
  return `<nav class="crumbs" aria-label="Shop"><a href="/shop/">All products</a><a href="/shop/cart" id="cart-link">Cart (${n})</a></nav>`;
}
async function shop(req, res, url, sess) {
  const p = url.pathname;
  if (p === "/shop/" || p === "/shop") {
    const qv = (url.searchParams.get("q") || "").trim();
    const cat = url.searchParams.get("category") || "";
    const sort = url.searchParams.get("sort") || "";
    const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
    let list = PRODUCTS.filter((x) => (!qv || x.name.toLowerCase().includes(qv.toLowerCase())) && (!cat || x.cat === cat));
    if (sort === "price_asc") list = [...list].sort((a, b) => a.price - b.price);
    if (sort === "price_desc") list = [...list].sort((a, b) => b.price - a.price);
    if (sort === "rating") list = [...list].sort((a, b) => b.rating - a.rating);
    const per = 8;
    const pages = Math.max(1, Math.ceil(list.length / per));
    const slice = list.slice((page - 1) * per, page * per);
    const qs = (over) => {
      const sp = new URLSearchParams({ ...(qv ? { q: qv } : {}), ...(cat ? { category: cat } : {}), ...(sort ? { sort } : {}), ...over });
      for (const [k, v] of [...sp]) if (v === "") sp.delete(k);
      const s = sp.toString();
      return "/shop/" + (s ? "?" + s : "");
    };
    const body = `${shopHeader(sess)}<h1>Shop</h1>
<form action="/shop/" method="get" role="search" aria-label="Product search"><label for="q">Search products</label> <input id="q" name="q" type="search" value="${esc(qv)}" placeholder="e.g. kettle">
 <label for="category">Category</label> <select id="category" name="category"><option value="">All categories</option>${CATS.map((c) => `<option${c === cat ? " selected" : ""}>${c}</option>`).join("")}</select>
 <button type="submit" class="btn">Apply</button></form>
<p>Sort by: <a href="${qs({ sort: "price_asc", page: "" })}">Price: low to high</a> · <a href="${qs({ sort: "price_desc", page: "" })}">Price: high to low</a> · <a href="${qs({ sort: "rating", page: "" })}">Top rated</a></p>
<p id="result-count">${list.length} products${qv ? ` matching “${esc(qv)}”` : ""}${cat ? ` in ${esc(cat)}` : ""} — page ${page} of ${pages}</p>
${slice.length ? `<div class="grid" id="results">${slice.map((x) => `<article class="card product" data-id="${x.id}"><h2><a href="/shop/p/${x.id}">${esc(x.name)}</a></h2><p class="muted">${x.cat}</p><p class="price">${money(x.price)}</p><p>${x.stock > 0 ? "In stock" : '<span class="error-text">Out of stock</span>'} · ★ ${x.rating}</p></article>`).join("")}</div>` : `<p id="no-results">No products found.</p>`}
<nav aria-label="Pagination">${page > 1 ? `<a rel="prev" href="${qs({ page: String(page - 1) })}">Previous</a> ` : ""}${page < pages ? `<a rel="next" href="${qs({ page: String(page + 1) })}">Next</a>` : ""}</nav>`;
    return send(res, 200, layout("Shop", body));
  }
  let m;
  if ((m = /^\/shop\/p\/(\d+)$/.exec(p))) {
    const x = PRODUCTS.find((y) => y.id === Number(m[1]));
    if (!x) return notFound(res);
    const body = `${shopHeader(sess)}<article class="product-detail"><h1>${esc(x.name)}</h1><p class="price" id="price">${money(x.price)}</p>
<p id="stock">${x.stock > 0 ? `In stock: ${x.stock} units` : "Out of stock"}</p>
<table class="specs"><caption>Specifications</caption><tbody><tr><th>SKU</th><td>${x.sku}</td></tr><tr><th>Category</th><td>${x.cat}</td></tr><tr><th>Rating</th><td>${x.rating} / 5</td></tr><tr><th>Ships from</th><td>Rotterdam</td></tr></tbody></table>
<form action="/shop/cart/add" method="post"><input type="hidden" name="id" value="${x.id}"><label for="qty">Quantity</label> <input id="qty" name="qty" type="number" min="1" max="9" value="1" required>
 <button type="submit" class="btn" id="add"${x.stock > 0 ? "" : " disabled"}>Add to cart</button></form></article>`;
    return send(res, 200, layout(x.name + " — Shop", body));
  }
  if (p === "/shop/cart/add" && req.method === "POST") {
    const f = form(await readBody(req));
    const x = PRODUCTS.find((y) => y.id === Number(f.id));
    const qty = Math.max(1, Math.min(9, Number(f.qty) || 1));
    if (!x || x.stock <= 0) return send(res, 409, layout("Cannot add", `<h1>Cannot add to cart</h1><p class="error" role="alert">This product is out of stock.</p>`));
    const line = sess.cart.find((c) => c.id === x.id);
    if (line) line.qty += qty;
    else sess.cart.push({ id: x.id, qty });
    return redirect(res, "/shop/cart", 303);
  }
  if (p === "/shop/cart") {
    const lines = sess.cart.map((c) => ({ ...PRODUCTS.find((y) => y.id === c.id), qty: c.qty }));
    const total = lines.reduce((a, l) => a + l.price * l.qty, 0);
    const body = `${shopHeader(sess)}<h1>Your cart</h1>${lines.length ? `<table id="cart"><thead><tr><th>Product</th><th>Qty</th><th>Unit price</th><th>Line total</th></tr></thead><tbody>${lines.map((l) => `<tr><td>${esc(l.name)}</td><td>${l.qty}</td><td>${money(l.price)}</td><td>${money(l.price * l.qty)}</td></tr>`).join("")}</tbody><tfoot><tr><th colspan="3">Total</th><td id="cart-total">${money(total)}</td></tr></tfoot></table><p><a class="btn" href="/shop/checkout">Proceed to checkout</a></p>` : `<p id="empty-cart">Your cart is empty.</p>`}`;
    return send(res, 200, layout("Cart — Shop", body));
  }
  if (p === "/shop/checkout") {
    let errors = [];
    let f = {};
    if (req.method === "POST") {
      f = form(await readBody(req));
      if (!sess.cart.length) errors.push("Your cart is empty.");
      if (!f.name || f.name.trim().length < 2) errors.push("Full name is required.");
      if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(f.email || "")) errors.push("E-mail address is not valid.");
      if (!/^\d{4,7}$/.test(f.zip || "")) errors.push("ZIP code is not valid.");
      if (!["standard", "express"].includes(f.shipping)) errors.push("Choose a shipping method.");
      if (f.terms !== "yes") errors.push("You must accept the terms.");
      if (!errors.length) {
        const id = "FX-" + ++orderSeq;
        const total = sess.cart.reduce((a, c) => a + PRODUCTS.find((y) => y.id === c.id).price * c.qty, 0) + (f.shipping === "express" ? 12 : 4);
        sess.lastOrder = { id, total, name: f.name.trim(), shipping: f.shipping };
        sess.cart = [];
        return redirect(res, "/shop/order/" + id, 303);
      }
    }
    const body = `${shopHeader(sess)}<h1>Checkout</h1>${errors.length ? `<div class="alert-danger" role="alert"><p>We could not place your order:</p><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul></div>` : ""}
<form action="/shop/checkout" method="post" novalidate aria-label="Checkout">
<p><label for="name">Full name</label> <input id="name" name="name" value="${esc(f.name || "")}"></p>
<p><label for="email">E-mail</label> <input id="email" name="email" type="email" value="${esc(f.email || "")}"></p>
<p><label for="zip">ZIP code</label> <input id="zip" name="zip" inputmode="numeric" value="${esc(f.zip || "")}"></p>
<p><label for="shipping">Shipping</label> <select id="shipping" name="shipping"><option value="">Choose…</option><option value="standard"${f.shipping === "standard" ? " selected" : ""}>Standard (3–5 days) — $4.00</option><option value="express"${f.shipping === "express" ? " selected" : ""}>Express (next day) — $12.00</option></select></p>
<p><label><input type="checkbox" name="terms" value="yes"${f.terms === "yes" ? " checked" : ""}> I accept the terms of sale</label></p>
<p><button type="submit" class="btn">Place order</button></p></form>`;
    return send(res, 200, layout("Checkout — Shop", body));
  }
  if ((m = /^\/shop\/order\/(FX-\d+)$/.exec(p))) {
    const o = sess.lastOrder && sess.lastOrder.id === m[1] ? sess.lastOrder : null;
    if (!o) return notFound(res);
    return send(res, 200, layout("Order confirmed", `${shopHeader(sess)}<h1>Order confirmed</h1><p class="ok" role="status">Thank you, ${esc(o.name)}! Your order has been placed.</p><dl><dt>Order number</dt><dd id="order-id">${o.id}</dd><dt>Shipping</dt><dd>${o.shipping}</dd><dt>Total charged</dt><dd id="order-total">${money(o.total)}</dd></dl>`));
  }
  return notFound(res);
}

// ------------------------------------------------------------------ /api
async function api(req, res, url, sess) {
  const p = url.pathname;
  if (!sess.tasks) sess.tasks = TASKS();
  if (p === "/api/tasks" && req.method === "GET") {
    await delay(120);
    return json(res, { tasks: sess.tasks });
  }
  if (p === "/api/tasks" && req.method === "POST") {
    const b = JSON.parse((await readBody(req)) || "{}");
    if (!b.title || !String(b.title).trim()) return json(res, { error: "Title is required" }, 422);
    const t = { id: sess.tasks.length + 1, title: String(b.title).trim(), owner: "You", status: "open", due: "2026-06-01" };
    sess.tasks.push(t);
    return json(res, { task: t }, 201);
  }
  let m;
  if ((m = /^\/api\/tasks\/(\d+)$/.exec(p))) {
    await delay(80);
    const t = sess.tasks.find((x) => x.id === Number(m[1]));
    return t ? json(res, { task: { ...t, notes: "Owner: " + t.owner + ". Review with finance before sending.", estimate: (t.id * 3 + 2) + " hours" } }) : json(res, { error: "not found" }, 404);
  }
  if (p === "/api/tasks/archive") return json(res, { error: "archive service unavailable" }, 500);
  if (p === "/api/reviews") {
    await delay(200);
    return json(res, { reviews: REVIEWS });
  }
  if (p === "/api/rows") {
    await delay(150);
    const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
    const rows = Array.from({ length: 5 }, (_, i) => {
      const n = (page - 1) * 5 + i + 1;
      return { id: n, city: CITIES[(n * 3) % CITIES.length], visits: 1000 + n * 137, bounce: (20 + ((n * 7) % 31)) + "%" };
    });
    return json(res, { page, pages: 4, rows });
  }
  if (p === "/api/feed") {
    await delay(60);
    const batch = Math.max(1, Number(url.searchParams.get("batch")) || 1);
    if (batch > 4) return json(res, { items: [], done: true });
    return json(res, { items: Array.from({ length: 10 }, (_, i) => `Feed item ${(batch - 1) * 10 + i + 1}`), done: batch === 4 });
  }
  if (p === "/api/cities") {
    await delay(90);
    const qv = (url.searchParams.get("q") || "").toLowerCase();
    return json(res, { matches: qv ? CITIES.filter((c) => c.toLowerCase().startsWith(qv)) : [] });
  }
  if (p === "/api/city") return json(res, { name: url.searchParams.get("name"), info: CITY_INFO[url.searchParams.get("name")] || "No data" });
  if (p === "/api/save-fail") return json(res, { error: "storage backend is read-only" }, 500);
  if (p === "/api/save-ok") return json(res, { saved: true });
  if (p === "/api/slow") {
    await delay(900);
    return json(res, { value: "slow value 42" });
  }
  if (p === "/api/more") {
    const from = Math.max(0, Number(url.searchParams.get("from")) || 0);
    const rows = Array.from({ length: 5 }, (_, i) => `<tr><td>${from + i + 1}</td><td>Invoice ${2000 + from + i + 1}</td><td>${money(40 + ((from + i) * 13) % 90)}</td></tr>`).join("");
    const more = from + 5 < 20 ? `<tr id="more-row"><td colspan="3"><button class="btn" hx-get="/api/more?from=${from + 5}" hx-target="#more-row" hx-swap="outerHTML">Load more</button></td></tr>` : "";
    return send(res, 200, rows + more);
  }
  if (p === "/api/greet" && req.method === "POST") {
    const f = form(await readBody(req));
    if (!f.name || !f.name.trim()) return send(res, 200, `<p class="error" role="alert">Name is required.</p>`);
    return send(res, 200, `<p class="ok" id="greeting">Hello, ${esc(f.name.trim())}!</p>`);
  }
  return json(res, { error: "unknown endpoint" }, 404);
}

function notFound(res) {
  return send(res, 404, layout("404 Not Found", `<h1>404 — Page not found</h1><p>The page you requested does not exist.</p>`));
}

// ------------------------------------------------------------------ static + app shells
function appShell(title, rootHtml, scripts) {
  return layout(title, rootHtml, { head: scripts });
}
const pages = require("./pages");
const pagesR2 = require("./pages-r2");

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;
    if (p === "/static/site.css") return send(res, 200, CSS, "text/css");
    if (p.startsWith("/static/") || p.startsWith("/assets/")) {
      const file = path.join(PUBLIC, path.normalize(p.replace(/^\/(static|assets)\//, "")).replace(/^(\.\.[/\\])+/, ""));
      if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, "not found", "text/plain");
      const ext = path.extname(file);
      const type = { ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css", ".json": "application/json", ".html": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".csv": "text/csv" }[ext] || "application/octet-stream";
      return send(res, 200, fs.readFileSync(file), type);
    }
    if (p === "/favicon.ico") return send(res, 204, "", "image/x-icon");
    const sess = sessionOf(req, res);
    if (p === "/") {
      return send(res, 200, layout("Fixture Co.", `<h1>Fixture Co. test sites</h1><ul><li><a href="/docs/">Docs (static)</a></li><li><a href="/shop/">Shop (server-rendered)</a></li><li><a href="/react/">React app</a></li><li><a href="/vue/">Vue app</a></li><li><a href="/svelte/">Svelte app</a></li><li><a href="/alpine/">Alpine</a></li><li><a href="/htmx/">htmx</a></li><li><a href="/wc/">Web components</a></li><li><a href="/dyn/">Dynamic pages</a></li><li><a href="/trap/">Traps</a></li></ul>`));
    }
    if (p.startsWith("/docs")) return docs(p, res);
    if (p.startsWith("/shop")) return await shop(req, res, url, sess);
    if (p.startsWith("/api/")) return await api(req, res, url, sess);
    const handled = await pages.handle({ req, res, url, sess, send, json, redirect, layout, appShell, esc, readBody, form, delay, notFound, money });
    if (handled !== false) return undefined;
    const handledR2 = await pagesR2.handle({ req, res, url, sess, send, json, redirect, layout, appShell, esc, readBody, form, delay, notFound, money });
    if (handledR2 !== false) return undefined;
    return notFound(res);
  } catch (e) {
    try {
      send(res, 500, layout("500", `<h1>500 — Internal server error</h1><pre>${esc(String(e && e.stack))}</pre>`));
    } catch {
      /* response already sent */
    }
  }
  return undefined;
});

if (require.main === module) {
  const port = Number(process.argv[2]) || Number(process.env.PORT) || 0;
  server.listen(port, "127.0.0.1", () => {
    process.stdout.write(`FIXTURES_URL=http://127.0.0.1:${server.address().port}\n`);
  });
}

module.exports = { server, PRODUCTS, PLANS, CITIES };
