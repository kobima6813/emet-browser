"use strict";
// Default verifies the same handoff boundary used by emet-safe without requiring a browser.
// Add --chromium to exercise the full auto run against the same server.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const http = require("node:http");
const { runScenario } = require("../src");
const { spawn } = require("node:child_process");
const path = require("node:path");
const browser = process.argv.includes("--chromium");
const writes = [];
const form = '<form action="/order" method="post" target="_top"><label>Name <input id="name" name="name"></label><button>Send</button></form>';
const pages = {
  "/": '<h1>Register for this workshop</h1><iframe title="Contact" src="/child"></iframe>',
  "/child": form,
  "/normal": form,
  "/readonly": '<iframe src="/read"></iframe>',
  "/read": '<input id="name" readonly>',
  "/disabled": '<iframe src="/off"></iframe>',
  "/off": '<input id="name" disabled>',
  "/reject": '<input id="name" oninput="this.value=\'\'">',
  "/order": '<h1>Registered</h1>',
  "/before": '<button id="reserve" onclick="fetch(\'/reserve\',{method:\'POST\'});this.textContent=\'Reserved\'">Reserve</button><iframe src="/child"></iframe>',
  "/load": '<script>fetch("/reserve",{method:"POST"})</script><iframe src="/child"></iframe>',
  "/later": '<script>setTimeout(()=>fetch("/reserve",{method:"POST"}),4000)</script><iframe src="/child"></iframe>',
};
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (data) => { body += data; });
  req.on("end", () => {
    if (req.method !== "GET") writes.push([req.method, req.url, body]);
    if (req.url === "/reserve") return res.writeHead(200).end("ok");
    res.writeHead(pages[req.url] ? 200 : 404, { "content-type": "text/html" }).end("<!doctype html><title>Register</title><body>" + (pages[req.url] || "") + "</body>");
  });
});

async function interactive(url, steps) {
  const cli = path.resolve(__dirname, "../bin/emet");
  // For the replay test, advertise an existing path even on a light-only host.
  // There must be no launch after an earlier write.
  const args = browser ? [] : ["--chrome", cli];
  const child = spawn(process.execPath, ["--experimental-vm-modules", "--no-warnings", cli, "serve", ...args],
    { stdio: ["pipe", "pipe", "inherit"], timeout: 30000 });
  const lines = [{ method: "open", params: { url, engine: "auto" } },
    ...steps.map(params => ({ method: "step", params })), { method: "close" }];
  let output = "";
  child.stdout.on("data", data => { output += data; });
  child.stdin.end(lines.map(item => JSON.stringify(item)).join("\n") + "\n");
  const [code] = await once(child, "close");
  assert.equal(code, 0);
  const results = output.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(results.length, lines.length);
  return results.map(r => { assert.ok(!r.error, JSON.stringify(r.error)); return r.result; });
}

(async () => {
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    const run = (url, steps, options = {}, opts = {}) => runScenario({ url: base + url, steps, options },
      { engine: "auto", deferChromium: true, ...opts });
    const fill = { fill: { target: "#name", value: "Ada" } };
    const send = { click: "button" };
    const scenario = [fill, send, { expect: { text: "Registered" } }];
    const light = await run("/", scenario, {}, { engine: "light" });
    assert.equal(light.failure?.code, "frame_input_unsupported");
    assert.equal(light.steps[1].resolved.in_frame, true);
    assert.equal(light.failure.certain, undefined);
    assert.equal(light.steps.length, 2);
    for (const action of [fill, { type: { target: { label: "Name" }, value: "Ada" } }, { clear: "@1" }]) {
      const r = await run("/", [{ snapshot: true }, action, send], { continue_on_failure: true });
      assert.equal(r.engine.deferred?.to, "chromium", JSON.stringify(r));
      assert.equal(r.steps.length, 3, JSON.stringify(r.steps));
      assert.equal(r.safe_to_replay, true);
      assert.equal(r.steps[2].reason.code, "frame_input_unsupported");
    }
    assert.equal((await run("/", [fill], { confirm_failures: "never" })).engine.deferred, undefined);
    for (const [url, code] of [["/readonly", "read_only"], ["/disabled", "disabled"], ["/reject", "value_rejected"]]) {
      const r = await run(url, [fill]);
      assert.equal(r.failure.code, code);
      assert.equal(r.engine.deferred, undefined);
    }
    assert.deepEqual(writes, []);
    for (const [url, steps] of [["/load", []], ["/before", [{ click: "#reserve" }]], ["/later", [{ wait: 4500 }]]]) {
      writes.length = 0;
      const r = await run(url, [...steps, fill, send], { load_budget_ms: 20 });
      assert.equal(r.safe_to_replay, false, JSON.stringify(r));
      assert.equal(r.engine.confirmation, "skipped_unsafe_to_replay");
      assert.equal(r.engine.deferred, undefined);
      assert.deepEqual(writes, [["POST", "/reserve", ""]]);
    }
    writes.length = 0;
    const normal = await run("/normal", scenario);
    assert.equal(normal.success, true, JSON.stringify(normal));
    assert.equal(normal.engine.used, "light");
    assert.equal(normal.safe_to_replay, false);
    assert.deepEqual(writes, [["POST", "/order", "name=Ada"]]);
    writes.length = 0;
    const [, unsafe] = await interactive(base + "/load", [fill]);
    assert.equal(unsafe.step.reason.code, "frame_input_unsupported");
    assert.match(unsafe.step.warnings[0], /state-changing request/);
    assert.deepEqual(writes, [["POST", "/reserve", ""]]);
    if (browser) {
      writes.length = 0;
      const [, typed, sent] = await interactive(base + "/", [fill, send]);
      assert.equal(typed.step.engine_switch.to, "chromium");
      assert.equal(typed.step.status, "ok");
      assert.equal(sent.step.status, "ok");
      assert.equal(sent.url, base + "/order");
      assert.deepEqual(writes, [["POST", "/order", "name=Ada"]]);
      writes.length = 0;
      const full = await run("/", scenario, {}, { deferChromium: false });
      assert.equal(full.success, true, JSON.stringify(full));
      assert.equal(full.engine.used, "chromium");
      assert.equal(full.engine.escalated.from, "light");
      assert.equal(full.safe_to_replay, false);
      assert.deepEqual(writes, [["POST", "/order", "name=Ada"]]);
    }
    console.log("frames: handoff, controls, and single-write checks" + (browser ? " including Chromium" : "") + " passed");
  } finally {
    server.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
