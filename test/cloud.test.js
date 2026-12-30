"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const { createCloudClient } = require("../src");
const page = { url: "https://example.org/orders", html: "<button>Save</button>", task: "Update an order", action: { type: "click", name: "Save", ref: "@1" } };

async function listen(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  return "http://127.0.0.1:" + server.address().port;
}

test("missing credentials disable the client with no request", async t => {
  let calls = 0;
  const url = await listen(t, (_, res) => { calls++; res.end(); });
  for (const config of [{ url, apiKey: "" }, { url: "", apiKey: "example" }]) {
    const client = createCloudClient(config);
    assert.equal(client.enabled, false);
    assert.equal(await client.check(page), null);
  }
  assert.equal(calls, 0);
});

test("authenticated POST carries only the explicit context and handles all three decisions", async t => {
  let reply;
  const messages = [];
  const url = await listen(t, async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    messages.push([req.method, req.url, req.headers.authorization, req.headers.cookie, JSON.parse(body)]);
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(reply));
  });
  const client = createCloudClient({ url: url + "/v1/check", apiKey: "sample" });
  for (const decision of ["ALLOW", "REVIEW", "BLOCK"]) {
    reply = { decision, summary: "Test response", reasons: [{ code: "sample", message: "Sample" }] };
    assert.deepEqual(await client.check({ ...page, cookies: ["omit"], headers: {}, action: { ...page.action, value: "omit" } }), reply);
    assert.deepEqual(messages.shift(), ["POST", "/v1/check", "Bearer sample", undefined, page]);
  }
});

test("reject unsafe destinations, redirects, timeouts, malformed and oversized data", async t => {
  const apiKey = "sample";
  for (const url of ["http://example.org", "https://a:b@example.org", "https://example.org/?x=1"]) {
    assert.throws(() => createCloudClient({ url, apiKey }), TypeError);
  }
  let calls = 0;
  const url = await listen(t, (req, res) => {
    req.resume();
    res.setHeader("Content-Type", "application/json");
    switch (++calls) {
      case 1: return res.writeHead(307, { Location: "/redirect" }).end();
      case 2: return res.writeHead(401).end();
      case 3: return res.end("invalid");
      case 4: return res.end('{"decision":"ALLOW"}');
      case 5: return res.end("x".repeat(150000));
      default: return;
    }
  });
  const { check } = createCloudClient({ url, apiKey });
  await assert.rejects(check({ ...page, html: "א".repeat(600000) }), RangeError);
  await assert.rejects(check({ ...page, url: "https://user:pass@example.org" }), TypeError);
  assert.equal(calls, 0);
  for (const pattern of [/307/, /401/, /Invalid cloud check JSON/, /Invalid cloud check result/, /128 KiB/]) {
    await assert.rejects(check(page), pattern);
  }
  const limited = await listen(t, (req, res) => {
    req.resume();
    res.writeHead(429, { "Retry-After": "9" }).end();
  });
  await assert.rejects(createCloudClient({ url: limited, apiKey }).check(page), /Retry-After: 9/);
  assert.equal(calls, 5);
  await assert.rejects(createCloudClient({ url, apiKey, timeoutMs: 100 }).check(page), { name: "TimeoutError" });
});

test("CLI uses the same endpoint and reports review to its caller", async t => {
  let body, auth;
  const reply = { decision: "REVIEW", reasons: [{ code: "sample", message: "Read the result" }], summary: "Review" };
  const url = await listen(t, async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    body = JSON.parse(Buffer.concat(chunks));
    auth = req.headers.authorization;
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(reply));
  });
  const child = spawn(process.execPath, [require.resolve("../bin/emet"), "check", page.url, "--html", "-", "--task", page.task], {
    env: { ...process.env, EMET_CLOUD_API_KEY: "sample", EMET_CLOUD_URL: url }, timeout: 15000,
  });
  let out = "", err = "";
  child.stdout.on("data", chunk => out += chunk);
  child.stderr.on("data", chunk => err += chunk);
  child.stdin.end(page.html);
  const [exit] = await once(child, "close");
  assert.equal(exit, 1, err);
  assert.deepEqual(JSON.parse(out), reply);
  assert.deepEqual(body, { url: page.url, html: page.html, task: page.task });
  assert.equal(auth, "Bearer sample");
});

test("normal browser use never submits a page even with service credentials set", async t => {
  let calls = 0;
  const url = await listen(t, (req, res) => { calls++; res.writeHead(500).end(); });
  const child = spawn(process.execPath, [require.resolve("../bin/emet"), "run", require.resolve("../examples/draft.json"), "--engine", "light", "--diff"], {
    env: { ...process.env, EMET_CLOUD_API_KEY: "fixture-secret", EMET_CLOUD_URL: url },
    timeout: 30000,
  });
  let out = "", err = "";
  child.stdout.on("data", chunk => out += chunk);
  child.stderr.on("data", chunk => err += chunk);
  const [exit] = await once(child, "close");
  assert.equal(exit, 0, err);
  const result = JSON.parse(out);
  assert.equal(result.result.status, "Saved");
  assert.ok(result.steps.every(s => s.status === "ok" && s.verified));
  assert.equal(calls, 0);
  assert.doesNotMatch(out + err, /fixture-secret/);
});
