"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { redactHtml, redactUrl, fitSnapshot, TRUNCATED } = require("../src/cloud-snapshot");

async function listen(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  return server;
}

function isolate(extra = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "emet-cloud-"));
  const env = {
    ...process.env, HOME: home, USERPROFILE: home,
    EMET_CLOUD_CREDENTIALS: path.join(home, "cloud.json"),
    ...extra,
  };
  for (const key of ["EMET_CLOUD_URL", "EMET_CLOUD_API_KEY", "EMET_CLOUD_MCP"]) {
    if (!Object.hasOwn(extra, key)) delete env[key];
  }
  return { home, env };
}

async function mcpSession(t, env) {
  const child = spawn(process.execPath, [require.resolve("../bin/emet"), "mcp"], { env, timeout: 30000 });
  const stderr = [];
  child.stderr.setEncoding("utf8").on("data", text => stderr.push(text));
  const responses = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let seq = 0;
  async function rpc(method, params) {
    const id = ++seq;
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    const line = (await responses.next()).value;
    assert.ok(line, stderr.join("") || "missing RPC response");
    return JSON.parse(line);
  }
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  async function call(name, args, fails = false) {
    const reply = await rpc("tools/call", { name, arguments: args });
    const text = reply.result.content[0].text;
    const data = JSON.parse(text.split("\n")[1]);
    assert.equal(reply.result.isError, fails, name + " " + JSON.stringify(data));
    return data;
  }
  return { child, rpc, call, stderr, close: () => child.stdin.end() };
}

test("snapshot redaction strips secrets and fits oversized HTML", () => {
  const html = '<form><input type="password" name="password" value="hunter2"><input type="hidden" name="csrf" value="tok-secret"><input name="q" value="visible"></form>';
  const redacted = redactHtml(html);
  assert.match(redacted, /value="visible"/);
  assert.doesNotMatch(redacted, /hunter2|tok-secret/);
  assert.equal(redactUrl("https://example.org/app?token=abc&q=ok#frag"), "https://example.org/app?token=redacted&q=ok");
  const huge = "<p>" + "x".repeat(1_200_000) + "</p>";
  const fitted = fitSnapshot({ url: "https://example.org/", html: huge, action: { type: "open" } });
  assert.equal(fitted.truncated, true);
  assert.ok(fitted.html.endsWith(TRUNCATED));
  assert.ok(Buffer.byteLength(JSON.stringify({ url: fitted.url, html: fitted.html, action: fitted.action })) <= 1024 * 1024);
});

test("disabled MCP checks make no service request", async t => {
  let calls = 0;
  const cloud = await listen(t, (req, res) => { calls++; res.writeHead(500).end(); });
  const pages = await listen(t, (req, res) => {
    res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Hi</title><button>Go</button>");
  });
  const { env } = isolate({
    EMET_CLOUD_URL: "http://127.0.0.1:" + cloud.address().port,
    EMET_CLOUD_API_KEY: "fixture-secret",
    EMET_CLOUD_MCP: "",
  });
  const session = await mcpSession(t, env);
  const opened = await session.call("open", { url: "http://127.0.0.1:" + pages.address().port + "/", engine: "light" });
  assert.equal(opened.step.verified, true);
  assert.equal(calls, 0);
  assert.doesNotMatch(session.stderr.join(""), /fixture-secret/);
  session.close();
});

test("enabled MCP checks ALLOW, cache, redact, BLOCK, REVIEW and fail closed", async t => {
  const decisions = [];
  const bodies = [];
  let mode = "ALLOW";
  const cloud = await listen(t, async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks));
    bodies.push({ auth: req.headers.authorization, body, bytes: Buffer.byteLength(Buffer.concat(chunks)) });
    if (mode === "401") return res.writeHead(401).end();
    if (mode === "429") return res.writeHead(429, { "Retry-After": "7" }).end();
    const decision = mode;
    decisions.push(decision);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      decision, summary: decision + " from mock", reasons: [{ code: "mock", message: decision }],
    }));
  });
  let writes = 0;
  const pages = await listen(t, (req, res) => {
    if (req.method === "POST") { writes++; req.resume(); return res.end("saved"); }
    const pad = req.url === "/huge" ? "<p>" + "y".repeat(1_200_000) + "</p>" : "";
    res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><title>Account</title>
      ${pad}<h1>Account</h1>
      <form method="post"><input type="password" name="password" value="hunter2">
      <input type="hidden" name="csrf" value="tok-secret"><button id="save">Save</button></form>`);
  });
  const origin = "http://127.0.0.1:" + pages.address().port;
  const { env } = isolate({
    EMET_CLOUD_MCP: "1",
    EMET_CLOUD_URL: "http://127.0.0.1:" + cloud.address().port,
    EMET_CLOUD_API_KEY: "fixture-secret",
  });
  const session = await mcpSession(t, env);
  const list = (await session.rpc("tools/list")).result.tools;
  assert.match(list.find(tool => tool.name === "click").description, /Only ALLOW proceeds/);
  assert.doesNotMatch(list.find(tool => tool.name === "close").description, /Only ALLOW proceeds/);

  const opened = await session.call("open", { url: origin + "/", engine: "light" });
  assert.equal(opened.step.verified, true);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].auth, "Bearer fixture-secret");
  assert.equal(bodies[0].body.action.type, "open");
  assert.doesNotMatch(JSON.stringify(bodies[0].body), /hunter2|tok-secret|fixture-secret/);
  assert.match(bodies[0].body.html, /Account/);

  await session.call("observe");
  await session.call("observe");
  assert.equal(bodies.length, 2, "unchanged observe must reuse the cached ALLOW");

  mode = "BLOCK";
  const blocked = await session.call("click", { target: "#save" }, true);
  assert.equal(blocked.cloud.decision, "BLOCK");
  assert.match(blocked.error, /blocked this action/);
  assert.equal(writes, 0);
  assert.equal(bodies.at(-1).body.action.type, "click");
  assert.equal(bodies.at(-1).body.action.name, "Save");
  assert.equal("value" in (bodies.at(-1).body.action || {}), false);

  mode = "REVIEW";
  const review = await session.call("fill", { target: "input[name=password]", value: "typed-secret" }, true);
  assert.equal(review.cloud.decision, "REVIEW");
  assert.match(review.error, /not treated as ALLOW/);
  assert.equal(writes, 0);
  assert.doesNotMatch(JSON.stringify(bodies.at(-1).body), /typed-secret|hunter2/);

  mode = "ALLOW";
  await session.call("open", { url: origin + "/huge", engine: "light" });
  assert.ok(bodies.at(-1).bytes <= 1024 * 1024);
  assert.match(bodies.at(-1).body.html, /emet:truncated/);

  mode = "BLOCK";
  const blockedOpen = await session.call("open", { url: origin + "/again", engine: "light" }, true);
  assert.equal(blockedOpen.cloud.decision, "BLOCK");
  assert.equal(blockedOpen.page, undefined);
  assert.equal(blockedOpen.step.diff, undefined);

  mode = "401";
  const unauthorized = await session.call("observe", {}, true);
  assert.match(unauthorized.error, /not treated as ALLOW/);
  assert.equal(unauthorized.cloud.decision, null);

  mode = "429";
  const limited = await session.call("observe", {}, true);
  assert.match(limited.error, /Retry-After: 7/);

  assert.doesNotMatch(session.stderr.join(""), /fixture-secret/);
  assert.doesNotMatch(JSON.stringify(bodies.map(item => item.body)), /fixture-secret|hunter2|tok-secret|typed-secret/);
  session.close();
});

test("credentials file enables MCP checks without putting the key in client config", async t => {
  let calls = 0;
  const cloud = await listen(t, async (req, res) => {
    calls++;
    req.resume();
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      decision: "ALLOW", summary: "ok", reasons: [],
    }));
  });
  const pages = await listen(t, (req, res) => {
    res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Hi</title><p>Hello</p>");
  });
  const { home, env } = isolate();
  const enable = spawn(process.execPath, [require.resolve("../bin/emet"), "cloud", "enable", "--url", "http://127.0.0.1:" + cloud.address().port], {
    env, timeout: 10000,
  });
  enable.stdin.end("file-secret-key");
  const [enableExit] = await once(enable, "close");
  assert.equal(enableExit, 0);
  const saved = fs.readFileSync(path.join(home, "cloud.json"), "utf8");
  assert.match(saved, /file-secret-key/);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(home, "cloud.json")).mode & 0o077, 0);

  const session = await mcpSession(t, env);
  await session.call("open", { url: "http://127.0.0.1:" + pages.address().port + "/", engine: "light" });
  assert.equal(calls, 1);
  session.close();

  const status = spawn(process.execPath, [require.resolve("../bin/emet"), "cloud", "status"], { env, timeout: 10000 });
  let out = "";
  status.stdout.on("data", chunk => out += chunk);
  const [statusExit] = await once(status, "close");
  assert.equal(statusExit, 0);
  assert.equal(JSON.parse(out).mcp, true);
  assert.doesNotMatch(out, /file-secret-key/);
});
