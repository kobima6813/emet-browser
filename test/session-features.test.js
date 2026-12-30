"use strict";
/*
 * Session and workflow tests, against a small application served from this process.
 *
 *   node test/session-features.test.js [--chromium] [--only diff,persist,workflow,cli,serve,attach] [--verbose]
 *
 *   diff      the compact output: what changed on the page and emet's own verdict on the action, nothing else
 *   persist   automatic checks, explicit per-step checks and the scenario opt-out
 *   workflow  a scenario saved with what its steps landed on, and replayed with every check enforced
 *   cli       the same through the command line
 *   serve     the same in session mode
 *   attach    (with --chromium) work in a browser that is already running, in a tab of emet's own
 *
 * The browser for "attach" is started by this test with a profile folder of its own and stopped by its process id.
 */
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const { runScenario } = require("../src");
const workflows = require("../src/workflows");

const chromium = process.argv.includes("--chromium");
const engine = chromium ? "chromium" : "light";
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1].split(",") : null;
const verbose = process.argv.includes("--verbose");
const want = (name) => !only || only.includes(name);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cli = path.join(__dirname, "..", "bin", "emet");

// ---------------------------------------------------------------------------------------------------------------
// the application
const store = {}; // mode -> what the server kept
const seen = { writes: [], deleted: 0 };
let ordersPage = "export"; // export | delete
const settings = (mode, saved) => `<!doctype html><html><head><meta charset="utf-8"><title>Settings</title></head><body><h1>Settings</h1>
<form id="f"><label>Display name <input name="name" value="${saved.name || "Dana"}"></label>
<label><input type="checkbox" name="news" ${saved.news === "on" ? "checked" : ""}> Email notifications</label>
<button type="submit">Save</button></form><p id="msg" role="status"></p>
<p><a href="/next/${mode}">Billing</a></p>
<script>
document.getElementById("f").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const body = new URLSearchParams(new FormData(ev.target)).toString();
  const r = await fetch("/save/${mode}", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  document.getElementById("msg").textContent = r.ok ? "Saved!" : "Error";
});
</script></body></html>`;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const html = (body, headers = {}) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers });
    res.end(body);
  };
  const signedIn = /(?:^|;\s*)sid=owner-session/.test(req.headers.cookie || "");
  let m;
  if ((m = /^\/page\/(\w+)$/.exec(u.pathname))) return html(settings(m[1], store[m[1]] || {}));
  if ((m = /^\/next\/(\w+)$/.exec(u.pathname))) return html(`<!doctype html><title>Billing</title><h1>Billing</h1><p>No invoices yet.</p>`);
  if ((m = /^\/save\/(\w+)$/.exec(u.pathname))) {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.writes.push(req.method + " " + u.pathname);
      // "lost": the server answers 200 and keeps nothing. "account": only for the browser's signed-in owner.
      if (m[1] === "account" && !signedIn) return res.writeHead(401, { "content-type": "application/json" }).end("{}");
      if (m[1] !== "lost") store[m[1]] = Object.fromEntries(new URLSearchParams(body));
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
    return;
  }
  // a sign-in, then a page with one button: for the saved workflow
  if (u.pathname === "/login") return html('<!doctype html><title>Sign in</title><h1>Sign in</h1><form method="post" action="/in"><label>User <input name="u"></label><label>Password <input type="password" name="p"></label><button>Sign in</button></form>');
  if (u.pathname === "/in") return html('<!doctype html><title>Welcome</title><h1>Welcome</h1><p>Signed in.</p><a href="/orders">Orders</a>');
  if (u.pathname === "/orders")
    return html(
      `<!doctype html><title>Orders</title><h1>Orders</h1><ul><li>#17 Kettle</li></ul>${
        ordersPage === "delete"
          ? '<button id="b" onclick="fetch(\'/deleted\',{method:\'POST\'});document.getElementById(\'o\').textContent=\'Deleted\'">Delete all orders</button>'
          : '<button id="b" onclick="document.getElementById(\'o\').textContent=\'Exported 1 order\'">Export orders</button>'
      }<p id="o" role="status"></p>`,
    );
  if (u.pathname === "/deleted") {
    seen.deleted++;
    return res.writeHead(200).end("ok");
  }
  // for the browser that is already running: its owner signs in through a tab of their own
  if (u.pathname === "/signin") return html("<!doctype html><title>Signed in</title><h1>Signed in</h1>", { "set-cookie": "sid=owner-session; Path=/; HttpOnly" });
  if (u.pathname === "/account") {
    if (!signedIn) return res.writeHead(302, { location: "/login" }).end();
    return html(settings("account", store.account || {}).replace("<h1>Settings</h1>", "<h1>Settings</h1><p>Signed in as owner</p>"));
  }
  res.writeHead(404).end("not found");
});

const SAVE = [{ fill: { target: "label=Display name", value: "Kobi M" } }, { check: "label=Email notifications" }, { click: "role=button[name=Save]" }];
const done = [];
const say = (name, detail) => {
  done.push(name);
  if (verbose) process.stdout.write(`ok   ${name}${detail ? "  " + detail : ""}\n`);
};

function emet(args, input) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--experimental-vm-modules", "--no-warnings", cli, ...args], { stdio: ["pipe", "pipe", "pipe"], timeout: 60000 });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end(input || "");
  });
}

async function main() {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "emet-features-"));
  const scenario = (mode, extra = {}) => ({ name: mode, url: `${base}/page/${mode}`, steps: SAVE.map((s) => ({ ...s })), options: { map: "none", ...extra } });
  try {
    // ------------------------------------------------------------------------------------------------- diff
    if (want("diff")) {
      delete store.kept;
      const full = await runScenario(scenario("kept"), { engine });
      delete store.kept;
      const r = await runScenario(scenario("kept", { output: "diff" }), { engine });
      assert.equal(r.success, true, JSON.stringify(r.failure));
      assert.equal(r.output, "diff");
      assert.equal(r.steps.length, 4);
      for (const s of r.steps) {
        // emet's verdict on every action stays, the page map goes
        assert.equal(s.status, "ok", JSON.stringify(s));
        assert.equal(typeof s.verified, "boolean");
        assert.equal(s.map, undefined);
      }
      const fill = r.steps[1];
      assert.ok(fill.diff && Array.isArray(fill.diff.changed), "the fill step reports what changed: " + JSON.stringify(fill));
      assert.match(fill.diff.changed.join("\n"), /Display name[^\n]*Dana[^\n]*Kobi M/, "old and new value of the field");
      assert.equal(fill.diff.added, undefined, "nothing was added by typing into a field");
      const click = r.steps[3];
      assert.match(JSON.stringify(click.diff), /Saved!/, "the confirmation is in the diff of the click");
      assert.ok(!JSON.stringify(click.diff).includes("Display name"), "what did not change is not repeated");
      assert.equal(r.page.map, undefined);
      // smaller than the full result of the same run, and it says by how much
      const fullChars = JSON.stringify(full).length;
      assert.ok(JSON.stringify(r).length < fullChars, "the diff output is smaller than the full output");
      assert.ok(r.size && r.size.chars > 0 && r.size.tokens_est > 0);
      // the same steps without map:"none": the full output carries the page map at the end, the diff output never does
      const withMap = await runScenario({ ...scenario("kept"), options: {} }, { engine });
      const diffOnly = await runScenario({ ...scenario("kept"), options: { output: "diff" } }, { engine });
      assert.ok(JSON.stringify(diffOnly).length < JSON.stringify(withMap).length * 0.8, `diff ${JSON.stringify(diffOnly).length} chars, full ${JSON.stringify(withMap).length} chars`);
      // a failed step keeps its reason in the compact form
      const bad = await runScenario({ url: `${base}/page/kept`, steps: [{ click: "role=button[name=Publish]" }], options: { output: "diff" } }, { engine });
      assert.equal(bad.success, false);
      assert.equal(bad.steps[1].status !== "ok" && typeof bad.steps[1].code, "string", JSON.stringify(bad.steps[1]));
      say("diff", `${JSON.stringify(diffOnly).length} of ${JSON.stringify(withMap).length} characters`);
    }

    // ---------------------------------------------------------------------------------------------- persist
    if (want("persist")) {
      const withCheck = (mode) => ({ ...scenario(mode), steps: SAVE.map((s, i) => (i === 2 ? { ...s, persist: true } : { ...s })) });
      delete store.kept;
      seen.writes.length = 0;
      const kept = await runScenario(withCheck("kept"), { engine });
      assert.equal(kept.success, true, JSON.stringify(kept.failure));
      const p = kept.steps[3].persistence;
      assert.equal(p.checked, true);
      assert.equal(p.persisted, true, JSON.stringify(p));
      assert.equal(p.method, "second_tab");
      assert.ok(p.found.length >= 1, "it says what it found again");
      assert.deepEqual(seen.writes, ["POST /save/kept"], "the check reads; it never sends the write a second time");
      // the page says "Saved!", the request was answered 200, and the server kept nothing
      seen.writes.length = 0;
      const lost = await runScenario(withCheck("lost"), { engine });
      assert.equal(lost.success, false);
      assert.equal(lost.failure.code, "write_not_persisted", JSON.stringify(lost.failure));
      assert.equal(lost.steps[3].status, "failed");
      assert.equal(lost.steps[3].persistence.persisted, false);
      assert.ok(lost.steps[3].persistence.missing.length >= 1);
      assert.deepEqual(seen.writes, ["POST /save/lost"]);
      // An explicit opt-out preserves the old unchecked result.
      const unchecked = await runScenario(scenario("lost", { persist_check: false }), { engine });
      assert.equal(unchecked.success, true);
      assert.equal(unchecked.steps[3].persistence, undefined);
      // for a whole run: the option of the scenario
      delete store.kept;
      const whole = await runScenario(scenario("kept", { persist_check: true }), { engine });
      assert.equal(whole.success, true, JSON.stringify(whole.failure));
      assert.equal(whole.steps[3].persistence.persisted, true);
      // Explicit expectations still override a run-level opt-out.
      delete store.kept;
      const explicit = scenario("kept");
      explicit.steps[2].persist = { text: "Kobi M", required: true };
      const forced = await runScenario(explicit, { engine, persist: false });
      assert.equal(forced.success, true, JSON.stringify(forced.failure));
      assert.equal(forced.steps[3].persistence.persisted, true);
      say("persist");
    }

    // --------------------------------------------------------------------------------------------- workflow
    const wfDir = path.join(tmp, "workflows");
    const SECRET = "test-password-" + Date.now().toString(36);
    const orders = { name: "export-orders", url: base + "/login", steps: [{ fill: { target: "label=User", value: "dana" } }, { fill: { target: "label=Password", value: SECRET } }, { click: "role=button[name=Sign in]" }, { click: "text=Orders" }, { click: "#b" }], expect: { text: "Exported 1 order" }, options: { map: "none" } };
    if (want("workflow") || want("cli")) {
      ordersPage = "export";
      const first = await runScenario(orders, { engine });
      assert.equal(first.success, true, JSON.stringify(first.failure));
      const saved = workflows.save("export-orders", orders, { result: first }, wfDir);
      const onDisk = fs.readFileSync(saved.file, "utf8");
      assert.ok(!onDisk.includes(SECRET), "the password is not written to the workflow file");
      assert.deepEqual(saved.workflow.variables, ["PASSWORD"]);
      assert.equal(workflows.list(wfDir).length, 1);
      assert.equal(saved.workflow.recording.steps.filter((s) => s.role === "button").length >= 2, true, "what each step landed on is kept");
    }
    if (want("workflow")) {
      const wf = workflows.load("export-orders", wfDir).workflow;
      await assert.rejects(() => workflows.run(wf, { engine }), /PASSWORD/, "a replay without the secret is refused before anything is opened");
      ordersPage = "export";
      const again = await workflows.run(wf, { engine, vars: { PASSWORD: SECRET } });
      assert.equal(again.success, true, JSON.stringify(again.failure));
      assert.ok(again.steps.every((s) => s.verified === true || s.action === "goto" || s.status === "ok"));
      assert.equal(again.workflow.name, "export-orders");
      // the button at the same place now does something else: the step is not taken
      ordersPage = "delete";
      seen.deleted = 0;
      const drift = await workflows.run(wf, { engine, vars: { PASSWORD: SECRET } });
      assert.equal(drift.success, false);
      assert.equal(drift.failure.code, "workflow_drift", JSON.stringify(drift.failure));
      assert.match(drift.failure.message, /Export orders/);
      assert.match(drift.failure.message, /Delete all orders/);
      assert.equal(seen.deleted, 0, "the button that changed was not pressed");
      ordersPage = "export";
      say("workflow");
    }

    // -------------------------------------------------------------------------------------------------- cli
    if (want("cli")) {
      const file = path.join(tmp, "save.json");
      fs.writeFileSync(file, JSON.stringify(scenario("kept")));
      delete store.kept;
      const flags = chromium ? ["--engine", "chromium"] : ["--engine", "light"];
      const run = await emet(["run", file, "--diff", "--persist-check", "--compact", ...flags]);
      assert.equal(run.code, 0, run.err + run.out.slice(0, 400));
      const result = JSON.parse(run.out);
      assert.equal(result.output, "diff");
      assert.equal(result.steps[3].persisted, true, JSON.stringify(result.steps[3]));
      assert.ok(result.steps[1].diff.changed.length === 1);
      const off = await emet(["run", file, "--no-persist-check", "--diff", "--compact", ...flags]);
      assert.equal(off.code, 0, off.err);
      assert.equal(JSON.parse(off.out).steps[3].persisted, undefined);
      // workflows: list, show, run with the secret given on the command line, save with a run first, delete
      const list = await emet(["workflow", "list", "--dir", wfDir, "--compact"]);
      assert.equal(list.code, 0, list.err);
      assert.deepEqual(JSON.parse(list.out).workflows.map((w) => w.name), ["export-orders"]);
      const show = await emet(["workflow", "show", "export-orders", "--dir", wfDir, "--compact"]);
      assert.ok(!show.out.includes(SECRET));
      assert.match(show.out, /\{\{PASSWORD\}\}/);
      ordersPage = "export";
      const replay = await emet(["workflow", "run", "export-orders", "--dir", wfDir, "--var", "PASSWORD=" + SECRET, "--diff", "--compact", ...flags]);
      assert.equal(replay.code, 0, replay.err + replay.out.slice(0, 600));
      const replayed = JSON.parse(replay.out);
      assert.equal(replayed.success, true);
      assert.equal(replayed.workflow.name, "export-orders");
      const refused = await emet(["workflow", "run", "export-orders", "--dir", wfDir, "--compact", ...flags]);
      assert.notEqual(refused.code, 0);
      assert.match(refused.out + refused.err, /PASSWORD/);
      delete store.kept;
      const verify = await emet(["workflow", "save", "save-settings", file, "--verify", "--dir", wfDir, "--compact", ...flags]);
      assert.equal(verify.code, 0, verify.err + verify.out.slice(0, 600));
      assert.equal(JSON.parse(verify.out).saved, true);
      delete store.kept;
      const replaySave = await workflows.run(workflows.load("save-settings", wfDir).workflow, { engine });
      assert.equal(replaySave.steps[3].persistence?.persisted, true, JSON.stringify(replaySave.failure));
      const removed = await emet(["workflow", "delete", "save-settings", "--dir", wfDir, "--compact"]);
      assert.equal(removed.code, 0, removed.err);
      assert.equal(workflows.list(wfDir).length, 1);
      // a remote debugging address is refused unless it is asked for by name
      const remote = await emet(["run", file, "--cdp", "10.1.2.3:9222", "--compact"]);
      assert.notEqual(remote.code, 0);
      assert.match(remote.out + remote.err, /loopback|--cdp-allow-remote/);
      say("cli");
    }

    // ------------------------------------------------------------------------------------------------ serve
    if (want("serve")) {
      delete store.kept;
      const lines = [
        { id: 1, method: "open", params: { url: `${base}/page/kept`, engine, output: "diff" } },
        { id: 2, method: "step", params: { fill: { target: "label=Display name", value: "Kobi M" } } },
        { id: 3, method: "step", params: { click: "role=button[name=Save]" } },
        { id: 4, method: "state" },
        { id: 5, method: "set", params: { output: "full" } },
        { id: 6, method: "workflow_save", params: { name: "from-session", dir: path.join(tmp, "session-workflows") } },
        { id: 7, method: "set", params: { persist_check: false } },
        { id: 8, method: "close" },
      ];
      const r = await emet(["serve"], lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
      assert.equal(r.code, 0, r.err);
      const answers = r.out.trim().split("\n").map((l) => JSON.parse(l));
      assert.equal(answers.length, lines.length, r.out.slice(0, 800));
      for (const a of answers) assert.ok(!a.error, JSON.stringify(a));
      const fill = answers[1].result.step;
      assert.match(fill.diff.changed.join("\n"), /Kobi M/);
      assert.equal(answers[2].result.step.persisted, true, JSON.stringify(answers[2].result.step));
      assert.equal(answers[3].result.kind, "ok");
      assert.deepEqual(answers[4].result.output, "full");
      assert.equal(answers[4].result.persist_check, true);
      assert.equal(answers[5].result.saved, true);
      assert.equal(answers[6].result.persist_check, false);
      assert.equal(workflows.list(path.join(tmp, "session-workflows")).length, 1);
      say("serve");
    }

    // ----------------------------------------------------------------------------------------------- attach
    if (want("attach") && chromium) await attach(base);
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  process.stdout.write(`session features of ${require("../package.json").version} (${engine}): ${done.length} groups passed  (${done.join(", ")})\n`);
}

async function attach(base) {
  const chromePath = require("../src/chromium/find").findChromium();
  if (!chromePath) {
    process.stdout.write("attach: skipped, no Chrome or Chromium on this machine\n");
    return;
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "emet-owner-"));
  let port; // Chrome chooses a free port, even during concurrent suite runs.
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(?:https?|all|no)_proxy$/i.test(k)) delete env[k];
  // the "owner's" browser: started here, with a profile of its own, listening on the loopback only
  const chrome = spawn(chromePath, ["--headless=new", "--no-sandbox", "--no-first-run", "--disable-background-networking", "--disable-gpu", "--no-proxy-server", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore", env });
  const get = (p, method = "GET") =>
    new Promise((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port, path: p, method }, (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(b));
          } catch {
            reject(new Error(b.slice(0, 120)));
          }
        });
      });
      r.on("error", reject);
      r.end();
    });
  try {
    let up = false;
    for (let i = 0; i < 80 && !up; i++) {
      try {
        port = Number(fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]);
        assert.ok(port > 0);
        await get("/json/version");
        up = true;
      } catch {
        await sleep(150);
      }
    }
    assert.ok(up, "the browser for the attach test did not start");
    // its owner signs in through a tab of their own, and leaves it open
    const owner = await get("/json/new?" + encodeURIComponent(base + "/signin"), "PUT");
    const pages = async () => (await get("/json/list")).filter((t) => t.type === "page");
    const ready = async () => (await pages()).some(t => t.id === owner.id && t.url === base + "/signin" && t.title === "Signed in");
    for (let i = 0; i < 100 && !await ready(); ++i) await sleep(100);
    assert.ok(await ready(), "owner's sign-in page must finish before taking the reference tab list");
    // Include identity as well as URL. Closing a different blank tab and
    // leaving our own blank one behind must not pass this comparison.
    const tabs = async () => (await pages()).map(t => t.id + " " + t.url).sort();
    const before = await tabs();
    const account = (extra) => ({ name: "attached", url: base + "/account", steps: [{ fill: { target: "label=Display name", value: "Kobi M" } }, { click: "role=button[name=Save]", ...(extra || {}) }], options: { map: "none" } });

    delete store.account;
    const r = await runScenario(account({ persist: true }), { cdp: String(port) });
    assert.equal(r.success, true, JSON.stringify(r.failure));
    assert.equal(r.engine.mode, "attached");
    assert.ok(r.engine.attached && /Chrome/i.test(r.engine.attached.browser), JSON.stringify(r.engine));
    assert.equal(store.account.name, "Kobi M", "the write went out with the owner's session");
    assert.equal(r.steps[2].persistence.persisted, true);
    // the browser is still running, and its owner's tabs are as they were
    assert.equal(chrome.exitCode, null, "the browser was not stopped");
    assert.deepEqual(await tabs(), before, "emet closed its own tab and no other");
    // without a session of the owner the same run ends at the sign-in page: the browser's state is what counts
    const fresh = await runScenario(account(), { engine: "chromium" });
    assert.equal(fresh.success, false);
    assert.deepEqual(await tabs(), before);
    // Explicitly adopting a tab only borrows it. Even on an early
    // disconnect that exact tab must remain in the browser.
    const borrowed = new (require("../src").ChromiumEngine)({ cdp: String(port), cdpTab: owner.id });
    try { await borrowed.start(); } finally { await borrowed.close(); }
    assert.deepEqual(await tabs(), before);
    // an address that is not on this machine is refused unless asked for by name
    const remote = await runScenario(account(), { cdp: "10.1.2.3:9222" });
    assert.equal(remote.success, false);
    assert.equal(remote.failure.code, "browser_not_attached", JSON.stringify(remote.failure));
    assert.match(remote.failure.message, /not on this machine/);
    // … and a port nobody listens on is said to be that
    const nobody = await runScenario(account(), { cdp: "1" });
    assert.equal(nobody.failure.code, "browser_not_attached", JSON.stringify(nobody.failure));
    assert.equal(nobody.steps.length, 0);
    say("attach", r.engine.attached.browser);
  } finally {
    try {
      chrome.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    await sleep(250);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main()
  .then(() => setTimeout(() => process.exit(0), 100))
  .catch((e) => {
    process.stdout.write("FAIL " + ((e && e.stack) || e) + "\n");
    setTimeout(() => process.exit(1), 100);
  });
