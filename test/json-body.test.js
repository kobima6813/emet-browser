"use strict";
// Exercise purchase and sign-in outcomes on a loopback fixture.
// node test/json-body.test.js [--chromium]. Serve from another thread so sync XHR can complete.
const assert = require("node:assert/strict");
const http = require("node:http");
const { gzipSync } = require("node:zlib");
const { Worker, parentPort, isMainThread } = require("node:worker_threads");
const { once } = require("node:events");
const { MAX_JSON_BYTES } = require("../src/json-response");

const secret = "private-description-never-log";
const cases = {
  graphql: { body: { data: { update: null }, errors: [{ message: secret }] }, type: "application/graphql-response+json", failure: /errors/ },
  batch: { body: [{ data: {} }, { errors: [{ message: secret }] }], failure: /errors/ },
  patch: { method: "PATCH", status: 202, body: { ok: false }, split: true, failure: /ok=false/ },
  update: { method: "PUT", via: "xhr", status: 201, body: { success: false }, gzip: true, failure: /success=false/ },
  sync: { via: "sync", body: { error: { message: secret } }, failure: /error/ },
  plain: { method: "DELETE", body: { error: secret }, type: "text/plain", failure: /error/ },
  form: { via: "form", body: { ok: false }, failure: /ok=false/ },
  receipt: { via: "redirect", body: { ok: false }, failure: /ok=false/ },
  fields: { body: { errors: { zip: [secret] } }, failure: /errors/ },
  statusOnly: { body: { status: "failed" }, failure: /status/ },
  rejection: { body: { status: "error", message: secret, code: "DENIED", data: null }, failure: /status/ },
  errorItems: { body: { status: "error", items: [1, 2] }, failure: /status/ },
  errorDetails: { via: "xhr", body: { status: "ERROR", items: [{ id: 3 }], reason: secret }, failure: /status/ },
  conflicting: { body: { status: "error", ok: true, error: secret, items: [1] }, failure: /error field/ },
  explicitFailure: { body: { status: "failed", jobs: [], ok: false }, failure: /ok=false/ },
  partialFailure: { body: { status: "failed", data: { job: null }, errors: [{ message: secret }] }, failure: /errors/ },
  problem: { type: "application/problem+json", body: { status: 422, detail: secret }, failure: /problem/ },
  // A read can use POST. Returning a collection or domain record with a status
  // is different from an endpoint describing the outcome of the request.
  filtered: { via: "read", body: { status: "failed", jobs: [{ id: 12, error: secret }] } },
  filteredIds: { body: { status: "failed", items: [1, 2] } },
  errorRecord: { body: { id: 0, status: "error", message: secret } },
  errorCollection: { body: { status: "error", items: [{ id: 21 }, { id: 41 }] } },
  errorAcknowledged: { body: { ok: true, status: "error", items: [1, 2] } },
  errorSuccess: { body: { success: true, status: "error", items: [1, 2] } },
  emptyFilter: { via: "xhr", body: { status: "failed", records: [], message: "No results" } },
  savedJob: { method: "PATCH", body: { id: 12, status: "failed", message: "Build timed out" } },
  dataStatus: { body: { status: "error", data: [{ id: 3 }] } },
  acknowledged: { body: { success: true, status: "failed" } },
  invalid: { raw: '{"ok":', unchecked: true },
  oversized: { gzip: true, body: { info: "x".repeat(MAX_JSON_BYTES), ok: false }, unchecked: true },
  empty: { method: "DELETE", status: 204 },
  success: { body: { ok: true, success: true, errors: [], error: null, data: { ok: false, error: secret } } },
  consumed: { body: { data: "Received", errors: {}, error: false }, via: "consume", gzip: true },
  savedRecord: { via: "xhr", body: { success: true, error: "", record: { error: secret } } },
  list: { body: [{ id: 1, error: secret }] },
  reading: { method: "GET", body: { error: secret }, via: "read" },
};

function serve() {
  let calls = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    const [, route, name] = req.url.split("/");
    const item = cases[name];
    if (!item) return res.writeHead(404).end();
    const url = "/result/" + name;
    const method = item.method || "POST";
    if (route === "redirect") {
      assert.equal(req.method, "POST");
      return res.writeHead(303, { location: url }).end();
    }
    if (route === "result") {
      calls++;
      assert.equal(req.method, item.via === "redirect" ? "GET" : method);
      res.setHeader("content-type", item.type || "application/json; charset=utf-8");
      if (item.gzip) res.setHeader("content-encoding", "gzip");
      res.writeHead(item.status || 200);
      if (item.status === 204) return res.end();
      const raw = item.raw || JSON.stringify(item.body);
      if (item.split) {
        res.write(raw.slice(0, 4));
        return setTimeout(() => res.end(raw.slice(4)), 100);
      }
      return res.end(item.gzip ? gzipSync(raw) : raw);
    }
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (item.via === "form") return res.end('<form method="POST" action="' + url + '"><button>Save</button></form>');
    const fetch = 'fetch("' + url + '",{method:"' + method + '"})';
    let script = fetch;
    if (item.via === "redirect") script = fetch.replace("/result/", "/redirect/");
    if (item.via === "xhr" || item.via === "sync")
      script = 'const x=new XMLHttpRequest(); x.open("' + method + '","' + url + '",' + (item.via === "xhr") + '); x.send()';
    if (item.via === "consume") script = fetch + '.then(r=>r.json()).then(v=>document.querySelector("p").textContent=v.data)';
    if (item.via === "read") script = fetch + '.then(()=>document.querySelector("p").textContent="Received")';
    res.end('<!doctype html><title>Profile</title><p></p><button>Save</button><script>document.querySelector("button").onclick=()=>{' + script + '}</script>');
  });
  server.listen(0, "127.0.0.1", () => parentPort.postMessage("http://127.0.0.1:" + server.address().port));
  parentPort.on("message", () => {
    parentPort.postMessage(calls);
    calls = 0;
  });
}

async function test() {
  const { Session, LightEngine, ChromiumEngine } = require("../src");
  const engine = process.argv.includes("--chromium") ? new ChromiumEngine() : new LightEngine();
  const server = new Worker(__filename);
  try {
    const [base] = await once(server, "message");
    if (engine.start) await engine.start();
    for (const [name, item] of Object.entries(cases)) {
      const session = new Session(engine);
      const start = await session.step({ goto: base + "/case/" + name });
      assert.equal(start.status, "ok", JSON.stringify(start));
      const mark = engine.mark();
      const step = await session.step({ click: "button" });
      server.postMessage("count");
      const [calls] = await once(server, "message");
      assert.equal(calls, 1, name);
      const rec = engine.logsSince(mark).net.find((n) => n.url === base + "/result/" + name);
      const detail = name + " " + JSON.stringify({ rec, step });
      assert.equal(rec?.done, true, detail);
      assert.equal(rec.status, item.status || 200, detail);
      assert.equal(rec.error, null, detail);
      assert.doesNotMatch(detail, new RegExp(secret), name);
      if (item.failure) {
        assert.match(rec.jsonFailure, item.failure, detail);
        assert.equal(step.status, "failed", detail);
        assert.equal(step.reason.code, "request_failed", detail);
        assert.match(step.reason.message, item.failure, detail);
      } else if (item.unchecked) {
        assert.ok(rec.jsonUnchecked, detail);
        assert.notEqual(step.status, "ok", detail);
        assert.equal(step.verified, false, detail);
      } else {
        assert.equal(step.status, "ok", detail);
        assert.equal(rec.jsonFailure, undefined, detail);
        if (item.via === "consume" || item.via === "read")
          assert.equal((await session.step({ expect: { text: "Received" } })).status, "ok", detail);
      }
    }
    console.log("JSON replies (" + engine.kind + "): " + Object.keys(cases).length + " passed");
  } finally {
    await engine.close();
    await server.terminate();
  }
}

if (isMainThread) test().catch((e) => { console.error(e); process.exitCode = 1; });
else serve();
