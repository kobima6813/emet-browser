"use strict";
/* Behaviours of the light engine that ordinary pages rely on. Run: node --experimental-vm-modules test/compat.test.js */
const http = require("node:http");
const assert = require("node:assert");
const { LightEngine } = require("../src/light/engine");
const { Session } = require("../src/session");

const PAGES = {
  "/blob": `<button id="x">Export CSV</button><script>
    document.getElementById("x").onclick = () => { const b = new Blob(["a,b\\n1,2\\n"], { type: "text/csv" }); const u = URL.createObjectURL(b);
      const a = document.createElement("a"); a.href = u; a.download = "report.csv"; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(u); };</script>`,
  "/data-download": `<a id="d" download="notes.txt" href="data:text/plain,hello%20world">Download notes</a>`,
  "/data-nav": `<a id="n" href="data:text/html,<h1>injected</h1>">Open</a><p>original page</p>`,
  "/modal": `<style>.m{transition:opacity 200ms;opacity:1}.m.closing{opacity:0}</style>
    <div class="m" role="dialog" aria-label="Welcome"><p>Welcome offer</p><button id="c">Close</button></div><p>Main content</p><script>
    const m = document.querySelector(".m"); document.getElementById("c").onclick = () => { m.addEventListener("transitionend", () => m.remove(), { once: true }); m.classList.add("closing"); };</script>`,
  "/toast": `<style>@keyframes fade{from{opacity:1}to{opacity:0}}.t{animation:fade 300ms forwards}</style><button id="s">Save</button><div id="area"></div><script>
    document.getElementById("s").onclick = () => { const t = document.createElement("div"); t.className = "t"; t.textContent = "Saved!"; t.addEventListener("animationend", () => { t.remove(); document.getElementById("area").textContent = "toast finished"; }); document.body.appendChild(t); };</script>`,
  "/scroll": `<ul id="l"></ul><script>let n = 0; const add = () => { for (let i = 0; i < 10; i++) { const li = document.createElement("li"); li.textContent = "Row " + ++n; l.appendChild(li); } };
    const l = document.getElementById("l"); add(); window.addEventListener("scroll", () => { if (n < 30) add(); });</script>`,
  "/abort": `<p id="o">waiting</p><script>const c = new AbortController(); fetch("/slow", { signal: c.signal }).then(() => { o.textContent = "resolved"; }, (e) => { o.textContent = "rejected " + e.name; }); c.abort();
    const o = document.getElementById("o");</script>`,
  "/autofocus": `<input id="q" autofocus aria-label="Search"><p id="o"></p><script>document.getElementById("q").addEventListener("keydown", (e) => { if (e.key === "Enter") document.getElementById("o").textContent = "searched"; });</script>`,
  "/touch": `<p id="o"></p><script>document.getElementById("o").textContent = ("ontouchstart" in window || navigator.maxTouchPoints > 0) ? "touch device" : "desktop";</script>`,
  "/crypto": `<p id="o">hashing</p><script>crypto.subtle.digest("SHA-256", new TextEncoder().encode("abc")).then((b) => { document.getElementById("o").textContent = [...new Uint8Array(b)].slice(0, 4).map((x) => x.toString(16).padStart(2, "0")).join(""); });</script>`,
};
const server = http.createServer((req, res) => {
  if (req.url === "/slow") return void setTimeout(() => res.writeHead(200).end("slow"), 800);
  const body = PAGES[req.url];
  if (!body) return void res.writeHead(404, { "content-type": "text/plain" }).end("nope");
  res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`);
});

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
let BASE = "";
const open = async (path) => {
  const eng = new LightEngine();
  const s = new Session(eng, { stepTimeoutMs: 4000 });
  const r = await s.step({ goto: BASE + path });
  assert.strictEqual(r.status, "ok", "goto " + path + ": " + JSON.stringify(r.reason));
  return { eng, s };
};

test("a link to data built in the page (blob:) is reported as a download", async () => {
  const { eng, s } = await open("/blob");
  const r = await s.step({ click: { role: "button", name: "Export CSV" } });
  assert.strictEqual(r.status, "ok", JSON.stringify(r.reason));
  assert.ok(r.effect.download, "no download in effect: " + JSON.stringify(r.effect));
  assert.strictEqual(r.effect.download.filename, "report.csv");
  assert.strictEqual(r.effect.download.bytes, 8);
  await eng.close();
});
test("a data: link with a download attribute is a download with the given name", async () => {
  const { eng, s } = await open("/data-download");
  const r = await s.step({ click: { role: "link", name: "Download notes" } });
  assert.strictEqual(r.status, "ok", JSON.stringify(r.reason));
  assert.strictEqual(r.effect.download.filename, "notes.txt");
  assert.strictEqual(r.effect.download.bytes, 11);
  await eng.close();
});
test("a page cannot move the tab to a data: URL", async () => {
  const { eng, s } = await open("/data-nav");
  const r = await s.step({ click: { role: "link", name: "Open" } });
  assert.notStrictEqual(r.status, "ok");
  const page = await s.observe({});
  assert.ok(/original page/.test(page.map), "the original page should still be shown");
  await eng.close();
});
test("code that waits for transitionend finishes (modal closes)", async () => {
  const { eng, s } = await open("/modal");
  const r = await s.step({ click: { role: "button", name: "Close" } });
  assert.strictEqual(r.status, "ok", JSON.stringify(r.reason));
  const page = await s.observe({});
  assert.ok(!/Welcome offer/.test(page.map), "modal still in the page:\n" + page.map);
  await eng.close();
});
test("code that waits for animationend finishes (toast removed)", async () => {
  const { eng, s } = await open("/toast");
  await s.step({ click: { role: "button", name: "Save" } });
  const w = await s.step({ wait: { text: "toast finished" } });
  assert.strictEqual(w.status, "ok", JSON.stringify(w.reason));
  await eng.close();
});
test("window scroll listeners run when the agent scrolls", async () => {
  const { eng, s } = await open("/scroll");
  const r = await s.step({ action: "scroll", to: "bottom" });
  assert.strictEqual(r.status, "ok", JSON.stringify(r.reason));
  const x = await s.extract({ rows: { css: "#l li", count: true } });
  assert.ok(x.rows.value >= 20, "rows after scroll: " + x.rows.value);
  await eng.close();
});
test("an aborted fetch() rejects with AbortError", async () => {
  const { eng, s } = await open("/abort");
  const x = await s.extract({ o: "#o" });
  assert.strictEqual(x.o.value, "rejected AbortError");
  await eng.close();
});
test("autofocus gives the field focus, so a bare key press reaches it", async () => {
  const { eng, s } = await open("/autofocus");
  const r = await s.step({ press: "Enter" });
  assert.strictEqual(r.status, "ok", JSON.stringify(r.reason));
  assert.strictEqual((await s.extract({ o: "#o" })).o.value, "searched");
  await eng.close();
});
test("the page does not think it runs on a touch device", async () => {
  const { eng, s } = await open("/touch");
  assert.strictEqual((await s.extract({ o: "#o" })).o.value, "desktop");
  await eng.close();
});
test("crypto.subtle.digest works", async () => {
  const { eng, s } = await open("/crypto");
  const w = await s.step({ wait: { text: "ba7816bf" } });
  assert.strictEqual(w.status, "ok", JSON.stringify(w.reason));
  await eng.close();
});

server.listen(0, "127.0.0.1", async () => {
  BASE = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log("ok   " + name);
    } catch (e) {
      failed++;
      console.log("FAIL " + name + "\n       " + String(e.message).split("\n").slice(0, 6).join("\n       "));
    }
  }
  console.log(`\ncompat: ${tests.length - failed}/${tests.length} passed`);
  server.close();
  setTimeout(() => process.exit(failed ? 1 : 0), 30);
});
