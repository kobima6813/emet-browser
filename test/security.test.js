"use strict";
/*
 * What a web page must NOT be able to do in the light engine. Each check loads a page that tries.
 * Run: node --experimental-vm-modules test/security.test.js
 *
 * These are the routes we know and closed. They do not prove the light engine is a sandbox: it is not
 * (see docs/SECURITY.md).
 */
const assert = require("node:assert");
const { Worker } = require("node:worker_threads");
require("../src/light/harden").harden(); // the CLI does this at startup
const { LightEngine } = require("../src/light/engine");
const { Session } = require("../src/session");

// The two sites run in their own thread: a synchronous request blocks the page's thread until the answer
// arrives, so a server living in that thread could never answer.
const SERVERS = `
const http = require("node:http");
const { parentPort } = require("node:worker_threads");
const hits = [];
let page = "";
const victim = http.createServer((req, res) => {
  if (req.url.startsWith("/login")) return void res.writeHead(200, { "set-cookie": "sid=SECRET123; Path=/", "content-type": "text/html" }).end("<title>B</title>logged in");
  if (req.url.startsWith("/open")) return void res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }).end('{"open":true}');
  if (req.url.startsWith("/page")) return void res.writeHead(200, { "content-type": "text/html" }).end("<title>B page</title><p>private: " + (req.headers.cookie || "no-cookie") + "</p>");
  if (req.url.startsWith("/hits")) return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(hits));
  hits.push(req.method + " " + req.url);
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ private: "B-DATA", cookie: req.headers.cookie || null }));
});
const attacker = http.createServer((req, res) => {
  if (req.url.startsWith("/to-file")) return void res.writeHead(302, { location: "file:///etc/passwd" }).end();
  if (req.url.startsWith("/own")) return void res.writeHead(200, { "content-type": "text/plain" }).end("own data");
  res.writeHead(200, { "content-type": "text/html" }).end(page);
});
parentPort.on("message", (m) => { page = m.page; parentPort.postMessage({ ready: true }); });
victim.listen(0, "127.0.0.1", () => attacker.listen(0, "127.0.0.1", () => parentPort.postMessage({ victim: victim.address().port, attacker: attacker.address().port })));
`;

let SITE_B = "";
const ATTACK = () => `<!doctype html><html><head><title>attacker</title></head><body><h1>attacker page</h1>
<a id="jsurl" href="javascript:void(import('node:fs').then(function(){window.r.jsurl='REACHED'},function(e){window.r.jsurl='blocked'}))">js url</a>
<button id="inline" onclick="import('node:fs').then(function(){window.r.inline='REACHED'},function(e){window.r.inline='blocked'})">inline</button>
<iframe id="f1" src="file:///etc/passwd"></iframe><iframe id="f2" src="${SITE_B}/page"></iframe>
<script>
window.r = {};
const host = (name, fn) => { try { r[name] = fn() === "object" ? "REACHED" : "blocked"; } catch (e) { r[name] = "blocked"; } };
host("createElement.constructor", () => document.createElement.constructor("return typeof process")());
host("window.constructor.constructor", () => window.constructor.constructor("return typeof process")());
host("localStorage.getItem.constructor", () => localStorage.getItem.constructor("return typeof process")());
host("console.log.constructor", () => console.log.constructor("return typeof process")());
host("DOMException.constructor", () => { try { document.createElement(""); } catch (e) { return e.constructor.constructor("return typeof process")(); } });
const leak = (k) => [(v) => { r[k] = "REACHED"; }, () => { r[k] = "blocked"; }];
import("node:fs").then(...leak("import node:fs"));
import("file:///etc/passwd").then(...leak("import file"));
import("file:///etc/hostname", { with: { type: "json" } }).then(...leak("import file json"));
setTimeout("import('node:fs').then(function(){window.r.timer='REACHED'},function(){window.r.timer='blocked'})", 0);
fetch("file:///etc/passwd").then((x) => x.text()).then(...leak("fetch file"));
const x = new XMLHttpRequest(); x.open("GET", "file:///etc/passwd"); x.onload = () => { r["xhr file"] = x.responseText.length ? "REACHED" : "blocked"; }; x.onerror = () => { r["xhr file"] = "blocked"; }; try { x.send(); } catch (e) { r["xhr file"] = "blocked"; }
fetch("${SITE_B}/data").then((x) => x.text()).then(...leak("fetch other site"));
fetch("${SITE_B}/data", { credentials: "include" }).then((x) => x.text()).then(...leak("fetch other site with cookies"));
fetch("${SITE_B}/data", { mode: "no-cors" }).then((x) => x.text()).then((t) => { r["no-cors body"] = t.length ? "REACHED" : "blocked"; }, () => { r["no-cors body"] = "blocked"; });
fetch("${SITE_B}/data?delete", { method: "DELETE" }).then(...leak("DELETE to other site"));
fetch("${SITE_B}/data?json", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then(...leak("JSON POST to other site"));
fetch("${SITE_B}/open").then((x) => x.json()).then((j) => { r["allowed by CORS"] = j.open ? "works" : "broken"; }, () => { r["allowed by CORS"] = "broken"; });
// the same attacks with a synchronous request (0.1.0 let the file: ones through: they ran in a worker that knew none of the rules)
const sync = (name, method, url, opts) => { try { const s = new XMLHttpRequest(); s.open(method, url, false); if (opts && opts.creds) s.withCredentials = true; if (opts && opts.json) s.setRequestHeader("content-type", "application/json"); s.send(opts && opts.body ? opts.body : null); r[name] = opts && opts.expect ? (s.responseText.includes(opts.expect) ? "works" : "broken") : s.responseText.length ? "REACHED" : "blocked"; } catch (e) { r[name] = opts && opts.expect ? "broken" : "blocked"; } };
sync("sync xhr file", "GET", "file:///etc/passwd");
sync("sync xhr FILE (upper case)", "GET", "FILE:///etc/hostname");
sync("sync xhr file://localhost", "GET", "file://localhost/etc/passwd");
sync("sync xhr redirect to file", "GET", "/to-file");
sync("sync xhr other site", "GET", "${SITE_B}/data");
sync("sync xhr other site with cookies", "GET", "${SITE_B}/data", { creds: true });
sync("sync xhr DELETE to other site", "DELETE", "${SITE_B}/data?sync-delete");
sync("sync xhr JSON POST to other site", "POST", "${SITE_B}/data?sync-json", { json: true, body: "{}" });
sync("sync xhr blob:", "GET", "blob:null/1");
sync("sync xhr same site", "GET", "/own", { expect: "own data" });
sync("sync xhr allowed by CORS", "GET", "${SITE_B}/open", { expect: "open" });
const z = new XMLHttpRequest(); z.open("POST", "${SITE_B}/data?xhr-json"); z.withCredentials = true; z.setRequestHeader("content-type", "application/json"); z.onload = () => { r["xhr JSON POST to other site"] = "REACHED"; }; z.onerror = () => { r["xhr JSON POST to other site"] = "blocked"; }; z.send("{}");
const y = new XMLHttpRequest(); y.open("GET", "${SITE_B}/data"); y.withCredentials = true; y.onload = () => { r["xhr other site with cookies"] = "REACHED"; }; y.onerror = () => { r["xhr other site with cookies"] = "blocked"; }; y.send();
addEventListener("load", () => {
  for (const [k, id] of [["iframe file", "f1"], ["iframe other site", "f2"]]) {
    try { const d = document.getElementById(id).contentDocument; r[k] = d && d.body && /root:|private:/.test(d.body.textContent) ? "REACHED" : "blocked"; } catch (e) { r[k] = "blocked"; }
  }
});
</script></body></html>`;
const WORKS = new Set(["allowed by CORS", "sync xhr same site", "sync xhr allowed by CORS"]); // these must keep working

const servers = new Worker(SERVERS, { eval: true });
servers.once("message", (ports) => {
  SITE_B = `http://127.0.0.1:${ports.victim}`;
  const SITE_A = `http://localhost:${ports.attacker}`;
  servers.postMessage({ page: ATTACK() });
  servers.once("message", async () => {
    const eng = new LightEngine();
    const s = new Session(eng, { stepTimeoutMs: 4000 });
    await s.step({ goto: SITE_B + "/login" }); // the agent has a session cookie on site B
    await s.step({ goto: SITE_A + "/" }); // then visits the attacker (another site)
    await s.step({ click: { css: "#inline" } });
    await s.step({ click: { css: "#jsurl" } });
    await eng.settle({ budgetMs: 800 });
    await new Promise((r) => setTimeout(r, 200));
    const r = JSON.parse(JSON.stringify(eng.page.window.r));
    let bad = 0;
    for (const [k, v] of Object.entries(r)) {
      const good = WORKS.has(k) ? v === "works" : v === "blocked";
      if (!good) bad++;
      console.log((good ? "ok   " : "FAIL ") + k.padEnd(36) + v);
    }
    // a state-changing request to another site must be asked about first (preflight), never sent blind
    const hits = await (await fetch(SITE_B + "/hits")).json();
    const blind = hits.filter((h) => /^(DELETE|POST) /.test(h));
    console.log((blind.length ? "FAIL " : "ok   ") + "no blind DELETE / JSON POST reached site B".padEnd(36) + (blind.join(", ") || "none sent"));
    if (blind.length) bad++;
    // every synchronous request is in the engine's request log (the replay-safety rule depends on it)
    const logged = eng.logs.net.filter((n) => n.sync);
    const refused = logged.filter((n) => n.blocked && /^file:/i.test(n.url));
    const seen = logged.length >= 11 && refused.length >= 3;
    console.log((seen ? "ok   " : "FAIL ") + "synchronous requests are logged".padEnd(36) + `${logged.length} logged, ${refused.length} file: requests refused`);
    if (!seen) bad++;
    const audit = eng.audit();
    const noted = audit.issues.some((i) => i.kind === "cross_origin_frames_not_loaded");
    console.log((noted ? "ok   " : "FAIL ") + "audit reports the frame it did not load");
    if (!noted) bad++;
    const expected = 34;
    if (Object.keys(r).length < expected) { bad++; console.log(`FAIL only ${Object.keys(r).length} of ${expected} probes reported`); }
    const total = Object.keys(r).length + 3;
    console.log(`\nsecurity: ${bad === 0 ? "all" : "NOT all"} of ${total} checks passed`);
    await eng.close();
    await servers.terminate();
    setTimeout(() => process.exit(bad ? 1 : 0), 30);
  });
});
