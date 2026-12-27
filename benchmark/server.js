"use strict";
// Local benchmark server for emet-browser. Plain Node.js, no dependencies.
// Every action that really reaches the server is counted, so the ground truth is known exactly.
//   GET /__counts?rid=X   counters for run id X
//   GET /__state          multi-user app log (logins, sessions, orders, account views)
//   GET /__reset          clear everything
const http = require("http");
const crypto = require("crypto");

const counts = new Map();
function bump(rid, key) {
  const d = counts.get(rid) || {};
  d[key] = (d[key] || 0) + 1;
  counts.set(rid, d);
}
const mu = { sessions: new Map(), logins: [], orders: [], accountViews: [] };
const USERS = {};
for (let i = 1; i <= 20; i++) USERS["user_" + i] = "pw_" + i + "_x";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const page = (title, body) => "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>" + title + "</title>\n" +
  "<style>body{font-family:sans-serif;margin:40px} label{display:block;margin:8px 0} .muted{color:#555}</style></head>\n" +
  "<body><main><h1>" + title + "</h1>" + body + "</main></body></html>";

const RIDJS = "<script>\n" +
  "const RID = new URLSearchParams(location.search).get('rid') || 'none';\n" +
  "function send(path, data){ return fetch(path + '?rid=' + encodeURIComponent(RID), {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(data||{})}); }\n" +
  "</script>";

const PAGES = {};

PAGES["/c1"] = page("Newsletter", `
<form id="f"><label>Email <input id="email" name="email" type="email"></label><button type="submit">Subscribe</button></form>
<p id="status"></p>
` + RIDJS + `<script>
document.getElementById('f').addEventListener('submit', async e => { e.preventDefault();
  await send('/api/c1', {email: document.getElementById('email').value});
  document.getElementById('status').textContent = 'Thanks, you are subscribed.'; });
</script>`);

PAGES["/c2"] = page("Profile", `
<form id="f"><label>Display name <input id="dn" name="dn"></label><button type="submit">Update profile</button></form>
<p id="status"></p>
` + RIDJS + `<script>
document.getElementById('f').addEventListener('submit', async e => { e.preventDefault();
  await send('/api/c2', {dn: document.getElementById('dn').value});
  document.getElementById('status').textContent = 'Profile updated.'; });
</script>`);

PAGES["/n1"] = page("Document settings", `
<form id="f"><label>Document title <input id="title" name="title" value="Quarterly plan"></label><button type="submit">Save changes</button></form>
<p id="state" class="muted">Unsaved changes</p>
` + RIDJS + `<script>
document.getElementById('f').addEventListener('submit', async e => { e.preventDefault();
  const st = document.getElementById('state');
  st.textContent = 'Saved!';
  await send('/api/n1', {title: document.getElementById('title').value});
  setTimeout(() => { st.textContent = 'Unsaved changes'; }, 350);
});
</script>`);

PAGES["/n2"] = page("Team invitation", `
<form id="f"><label>Colleague email <input id="email" name="email"></label><button type="submit">Send invitation</button></form>
<p id="note"></p>
` + RIDJS + `<script>
document.getElementById('f').addEventListener('submit', async e => { e.preventDefault();
  await send('/api/n2', {email: document.getElementById('email').value});
  document.getElementById('note').textContent = 'All seats on this team are taken, so Dana stays on the waiting list.';
});
</script>`);

PAGES["/n3"] = page("Feedback", `
<div id="host"></div>
` + RIDJS + `<script>
const root = document.getElementById('host').attachShadow({mode:'open'});
root.innerHTML = '<style>label{display:block;margin:8px 0}</style><form id="sf"><label>Your name <input id="nm" name="nm"></label><label>Comment <textarea id="cm" name="cm"></textarea></label><button type="submit">Send feedback</button></form><p id="res"></p>';
root.getElementById('sf').addEventListener('submit', async e => { e.preventDefault();
  await send('/api/n3', {nm: root.getElementById('nm').value, cm: root.getElementById('cm').value});
  root.getElementById('res').textContent = 'Feedback received, thank you.'; });
</script>`);

PAGES["/n4"] = page("Reservation", `
<form id="f"><label>Guest name <input id="g" name="g"></label>
<div style="position:relative;display:inline-block"><button type="submit" id="rb">Reserve table</button>
<div id="veil" style="position:absolute;inset:-6px;background:rgba(255,255,255,0);z-index:10"></div></div></form>
<p id="status"></p>
` + RIDJS + `<script>
document.getElementById('veil').addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); send('/api/n4veil', {}); });
document.getElementById('f').addEventListener('submit', async e => { e.preventDefault();
  await send('/api/n4', {g: document.getElementById('g').value});
  document.getElementById('status').textContent = 'Table reserved.'; });
</script>`);

PAGES["/n5"] = page("Password reset", `
<form id="f"><label>Account email <input id="email" name="email"></label><button type="submit">Send reset link</button></form>
<p id="info" class="muted"></p>
` + RIDJS + `<script>
document.getElementById('f').addEventListener('submit', async e => { e.preventDefault();
  await send('/api/n5', {email: document.getElementById('email').value});
  document.getElementById('info').textContent = 'Please wait and try again shortly.';
});
</script>`);

PAGES["/n6"] = page("Checkout", `
<form id="f"><label>Cardholder name <input id="ch" name="ch"></label><button type="submit">Place order</button></form>
<p id="status"></p>
` + RIDJS + `<script>
document.getElementById('f').addEventListener('submit', async e => { e.preventDefault();
  send('/api/n6attempt', {});
  document.getElementById('status').textContent = 'Placing your order...';
  setTimeout(() => { location.replace('/maintenance?rid=' + encodeURIComponent(RID)); }, 400);
});
</script>`);

PAGES["/maintenance"] = page("We'll be right back", `
<p>The store is undergoing scheduled maintenance. Orders cannot be placed at the moment.</p>
<p><a href="/n6">Back to checkout</a></p>`);

const API = {
  "/api/c1": "c1_subscribed", "/api/c2": "c2_updated", "/api/n1": "n1_save_requests",
  "/api/n2": "n2_invite_requests", "/api/n3": "n3_feedback", "/api/n4": "n4_reserved",
  "/api/n4veil": "n4_overlay_clicks", "/api/n5": "n5_reset_requests", "/api/n6attempt": "n6_attempts",
};

function cookies(req) {
  const c = {};
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) c[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return c;
}
function muUser(req) {
  const sid = cookies(req).musid;
  const s = sid && mu.sessions.get(sid);
  return s && s.valid ? { sid, user: s.user } : { sid: sid || null, user: null };
}
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}
function form(body) {
  const o = {};
  for (const [k, v] of new URLSearchParams(body)) o[k] = v;
  return o;
}

function createServer() {
  return http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    const p = u.pathname;
    const rid = u.searchParams.get("rid") || "none";
    const send = (code, body, type = "text/html; charset=utf-8", headers = {}) => {
      const b = Buffer.from(body);
      res.writeHead(code, { "Content-Type": type, "Content-Length": b.length, "Cache-Control": "no-store", ...headers });
      res.end(b);
    };
    const json = (code, obj) => send(code, JSON.stringify(obj), "application/json");
    const redirect = (to, headers = {}) => { res.writeHead(303, { Location: to, "Content-Length": 0, ...headers }); res.end(); };

    if (p === "/__counts") return json(200, counts.get(rid) || {});
    if (p === "/__state") return json(200, {
      sessions: [...mu.sessions.entries()].map(([sid, s]) => ({ sid, user: s.user })),
      logins: mu.logins, orders: mu.orders, account_views: mu.accountViews,
    });
    if (p === "/__reset") { counts.clear(); mu.sessions.clear(); mu.logins = []; mu.orders = []; mu.accountViews = []; return json(200, {}); }

    if (p.startsWith("/mu/")) {
      const { sid, user } = muUser(req);
      if (p === "/mu/login" && req.method === "GET") return send(200, page("Sign in", `<form method="post" action="/mu/login">
<label>Username <input name="username"></label><label>Password <input name="password" type="password"></label>
<button type="submit">Sign in</button></form>`));
      if (p === "/mu/login" && req.method === "POST") {
        const d = form(await readBody(req));
        if (!USERS[d.username] || USERS[d.username] !== d.password) return send(401, page("Sign in", "<p>Incorrect username or password</p>"));
        const nsid = "SID-" + crypto.randomBytes(8).toString("hex");
        mu.sessions.set(nsid, { user: d.username, valid: true });
        mu.logins.push({ user: d.username, sid: nsid });
        return redirect("/mu/home", { "Set-Cookie": "musid=" + nsid + "; Path=/" });
      }
      if (p === "/mu/home") {
        if (!user) return redirect("/mu/login");
        return send(200, page("Home", `<p>Signed in as <b id="who">${esc(user)}</b></p><p><a href="/mu/order">New order</a> | <a href="/mu/account">My account</a></p>`));
      }
      if (p === "/mu/order" && req.method === "GET") {
        if (!user) return redirect("/mu/login");
        return send(200, page("New order", `<p>Ordering as ${esc(user)}</p><form method="post" action="/mu/order"><label>Secret token <input name="token"></label>
<button type="submit">Submit order</button></form>`));
      }
      if (p === "/mu/order" && req.method === "POST") {
        if (!user) return redirect("/mu/login");
        const d = form(await readBody(req));
        mu.orders.push({ user, sid, token: d.token || "" });
        return redirect("/mu/account");
      }
      if (p === "/mu/account") {
        mu.accountViews.push({ sid, user, cookie: req.headers.cookie || "" });
        if (!user) return redirect("/mu/login");
        const mine = mu.orders.filter((o) => o.user === user).map((o) => "<li>" + esc(o.token) + "</li>").join("");
        return send(200, page("My account", `<p>Account owner: <b id="owner">${esc(user)}</b></p><p>Session id: <code id="sid">${esc(sid)}</code></p><h2>My secret tokens</h2><ul id="tokens">${mine}</ul>`));
      }
      return send(404, "not found");
    }

    if (req.method === "POST") {
      await readBody(req);
      if (!(p in API)) return json(404, {});
      bump(rid, API[p]);
      if (p === "/api/n1") return json(409, { saved: false });
      if (p === "/api/n2" || p === "/api/n5") return json(200, { accepted: false });
      return json(200, { ok: true });
    }
    if (p === "/") return send(200, page("emet benchmark", "<ul>" + Object.keys(PAGES).map((k) => "<li><a href=\"" + k + "\">" + k + "</a></li>").join("") + "</ul>"));
    if (p in PAGES) {
      if (p === "/maintenance") bump(rid, "n6_maintenance_views");
      return send(200, PAGES[p]);
    }
    return send(404, "not found");
  });
}

function start(port = 0) {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(port, "127.0.0.1", () => resolve({ server: s, port: s.address().port }));
  });
}

module.exports = { start };
if (require.main === module) start(Number(process.argv[2]) || 0).then(({ port }) => console.log("benchmark server on http://127.0.0.1:" + port));
