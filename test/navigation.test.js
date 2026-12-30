"use strict";
// Loopback-only. Add --chromium to exercise the real fallback in serve and run.
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { test } = require("node:test");
const { brotliCompressSync } = require("node:zlib");
const { runScenario, Session } = require("../src");
const { createHandlers } = require("../src/serve");

test("transport errors take precedence over browser-generated content", async () => {
  const failure = { code: "redirect_error", message: "Too many redirects" };
  const s = new Session({
    pageInfo: () => ({ url: "http://example.invalid", title: "", status: 0, navigationError: failure }),
    call: () => assert.fail("must not inspect a browser error document"),
  });
  const page = await s.observe({ keepHtml: true });
  assert.equal(page.state.kind, "error");
  assert.equal(page.state.reason, failure.code);
  assert.equal(page.state.detail, failure.message);
  assert.equal(page.map, "");
  assert.equal(page.html, "");
  assert.deepEqual(await s.pageState(), page.state);
  const { previous } = await s.extract({ previous: "h1" });
  assert.equal(previous.value, null);
  assert.equal(previous.reason, failure.code);
  assert.equal((await s.step({ click: "#old-button" })).reason.code, failure.code);
  assert.equal((await s.step({ expect: { text: "Old page" } })).status, "failed");
});

test("auto retries a block page or a challenge only when safe", async t => {
  let writes = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    const html = { "Content-Type": "text/html; charset=utf-8" };
    if (req.method === "POST") {
      writes++;
      return res.writeHead(200).end("ok");
    }
    if (req.url === "/missing") return res.writeHead(404, html).end("No such document");
    if (req.url === "/wrote") return res.writeHead(403, html).end(
      '<div>Access denied</div><script>fetch("/write", { method: "POST" })</script>');
    if (/jsdom\//.test(req.headers["user-agent"])) {
      if (req.url === "/challenge") return res.writeHead(200, html).end("<h1>Verify you are human</h1>");
      return res.writeHead(403, { ...html, "Content-Encoding": "br" }).end(brotliCompressSync("<h1>Access denied</h1>"));
    }
    res.writeHead(200, html).end("<h1>Welcome</h1><button>Continue</button>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port;
  const run = (path, options = {}) => runScenario({ url: url + path, options }, { engine: "auto", deferChromium: true });
  for (const path of ["/block", "/challenge"]) {
    const r = await run(path);
    assert.equal(r.failure.code, "blocked_page");
    assert.equal(r.page.state.kind, "blocked");
    assert.equal(r.engine.deferred?.to, "chromium");
  }
  assert.equal((await run("/missing")).engine.deferred, undefined);
  assert.equal((await run("/block", { confirm_failures: "never" })).engine.deferred, undefined);
  const unsafe = await run("/wrote");
  assert.equal(unsafe.safe_to_replay, false);
  assert.equal(unsafe.engine.deferred, undefined);
  assert.equal(unsafe.engine.confirmation, "skipped_unsafe_to_replay");
  assert.equal(writes, 1);

  if (!process.argv.includes("--chromium")) return;
  const result = await runScenario({ url: url + "/block" }, { engine: "auto" });
  assert.equal(result.engine.used, "chromium");
  assert.equal(result.engine.escalated.light_failure.code, "blocked_page");
  assert.equal(result.success, true);
  const h = createHandlers();
  t.after(() => h.close());
  const opened = await h.open({ engine: "auto", url: url + "/challenge", output: "diff" });
  assert.equal(opened.engine, "chromium");
  assert.equal(opened.step.engine_switch.reason, "blocked_page");
  assert.match(opened.page.map, /Welcome/);
  await h.open({ engine: "auto", url: "data:text/html,First" });
  const { step } = await h.step({ goto: url + "/block", expect: { text: "Welcome" } });
  assert.equal(step.status, "ok");
  assert.equal(step.index, 1);
  assert.equal(step.engine_switch.reason, "blocked_page");
  assert.equal((await h.observe()).state.kind, "ok");
  const blocked = await h.open({ engine: "auto", url: url + "/wrote" });
  assert.equal(blocked.engine, "light");
  assert.equal(blocked.step.reason.code, "blocked_page");
  assert.equal(writes, 2);
});
