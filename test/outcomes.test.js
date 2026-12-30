"use strict";
// Each page has one action. No sites, accounts or external services are needed.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const http = require("node:http");
const { Session, LightEngine, ChromiumEngine, runScenario } = require("../src");

const chromium = process.argv.includes("--chromium");
const rollback = "optimistic_rollback";
const unknown = "outcome_unverified";
const ok = null;
const save = 'o.textContent="Saved!";';
const cases = [
  ["restored draft", save + 'setTimeout(()=>o.textContent="Draft",2000)', rollback],
  ["acknowledged then rolled back", 'fetch("/write",{method:"POST"});' + save + 'setTimeout(()=>o.textContent="Unsaved changes",1150)', rollback],
  ["late first mutation", 'setTimeout(()=>{' + save + 'setTimeout(()=>o.textContent="Draft",1100)},180)', rollback],
  ["existing text node", 'o.firstChild.data="Saved";setTimeout(()=>o.firstChild.data="Draft",120)', rollback],
  ["shadow rollback", save + 'setTimeout(()=>o.textContent="Draft",125)', rollback, { shadow: true }],
  ["Hebrew rollback", 'o.textContent="נשמר";setTimeout(()=>o.textContent="לא נשמר",150)', rollback],
  ["success stays", save, ok],
  ["ordinary toast", 'const t=document.createElement("span");t.className="toast";t.textContent="Saved!";document.body.append(t);setTimeout(()=>t.remove(),200)', ok],
  ["receipt replaces success", save + 'setTimeout(()=>o.textContent="Receipt 571",160)', ok],
  ["spinner", 'o.innerHTML="<i class=spinner></i>"', unknown],
  ["shadow spinner", 'o.innerHTML="<i class=spinner></i>"', unknown, { shadow: true }],
  ["busy attribute", 'b.setAttribute("aria-busy","true")', unknown],
  ["stuck status", 'o.textContent="Saving…"', unknown],
  ["incomplete progress", 'o.innerHTML="<progress></progress>"', unknown],
  ["complete progress", 'o.innerHTML="<progress value=1 max=1></progress>"', ok],
  ["resolves", 'o.textContent="Processing…";setTimeout(()=>o.textContent="Saved!",180)', ok],
  ["unrelated spinner", save, ok, { outside: '<i class="spinner"></i>' }],
  ["hidden spinner", save + 'o.insertAdjacentHTML("afterend","<i hidden class=spinner></i>")', ok],
  ["request hangs", 'fetch("/hang",{method:"POST"});' + save, unknown, { pending: true }],
  ["headers only", 'fetch("/partial",{method:"POST"});' + save, unknown, { pending: true }],
  ["old request cutoff", 'fetch("/hang");' + save, unknown, { pending: true, aged: true }],
  ["unfinished background work from before click", save, ok, { aged: true, outside: '<script>fetch("/hang")</script>' }],
  ["blocked click", 'o.textContent="Saving…";setTimeout(()=>o.textContent="Declined",100)', "page_reported_error"],
  ["title changes as well", save + 'document.title="Edited"; setTimeout(()=>o.textContent="Draft",120)', rollback],
  ["refusal in shadow", 'o.textContent="Save failed";setTimeout(()=>o.textContent="",140)', "page_reported_error", { shadow: true }],
  ["navigation to spinner", 'location.href="/processing"', unknown],
  ["hidden status restored", 'const d=document.querySelector("#dirty"),s=document.querySelector("#success");d.hidden=true;s.hidden=false;setTimeout(()=>{s.hidden=true;d.hidden=false},150)', rollback, { outside: '<span id="dirty">Unsaved changes</span><span id="success" hidden>Saved!</span>' }],
  ["input starts write", 'fetch("/hang",{method:"POST"})', unknown, { pending: true, input: true }],
];

const server = http.createServer((req, res) => {
  req.resume();
  if (req.url === "/hang") return;
  if (req.url === "/partial") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return void res.write('{"ok":true');
  }
  if (req.url === "/rejected") return res.writeHead(200, { "Content-Type": "application/json" }).end('{"success":false}');
  if (req.url === "/write") return res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (req.url === "/onload") return res.end('<h1>Welcome</h1><script>fetch("/rejected",{method:"POST"})</script>');
  if (req.url === "/form") return res.end('<form method="POST" action="/hang"><button>Submit</button></form>');
  if (req.url === "/processing") return res.end('<h1>Working…</h1><div class="spinner"></div>');
  const item = cases[Number(req.url.slice(1))];
  if (!item) return res.writeHead(404).end();
  const [, script, , { shadow, outside, input } = {}] = item;
  const button = input ? '<input id="b">' : '<button id="b">Save</button>';
  res.end('<!doctype html><title>Editor</title><h1>Profile</h1><div id="host"></div>' + (outside || "") + '<script>' +
    'const host=document.getElementById("host"),root=' + (shadow ? 'host.attachShadow({mode:"closed"})' : 'host') +
    ';root.innerHTML=\'' + button + '<p id="o">Draft</p>\';const b=root.querySelector("#b"),o=root.querySelector("#o");' +
    'b.' + (input ? 'oninput' : 'onclick') + '=()=>{' + script + '};</script>');
});

(async () => {
  const engine = chromium ? new ChromiumEngine() : new LightEngine();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    if (engine.start) await engine.start();
    for (const [i, [name, , expected, options = {}]] of cases.entries()) {
      const session = new Session(engine);
      engine.options.longRequestMs = options.aged ? 90 : 4000;
      const start = await session.step({ goto: base + "/" + i });
      assert.equal(start.status, "ok", name + " " + JSON.stringify(start));
      const step = await session.step({
        ...(options.input ? { fill: { target: "#b", value: "A" } } : { click: "#b" }),
        settle_timeout_ms: 750, busy_timeout_ms: 500,
      });
      const detail = name + " " + JSON.stringify(step);
      assert.equal(step.reason?.code || null, expected, detail);
      assert.equal(step.status, expected ? "failed" : "ok", detail);
      assert.equal(step.verified, expected !== unknown, detail);
      if (options.pending) assert.ok(step.signals.pending_requests.length, detail);
      if (expected === rollback) assert.ok(step.signals.rollback.restored, detail);
    }
    const session = new Session(engine);
    const onload = await session.step({ goto: base + "/onload" });
    assert.equal(onload.reason?.code, "request_failed", JSON.stringify(onload));
    assert.equal((await session.step({ goto: base + "/form" })).status, "ok");
    const submit = await session.step({ click: "button", settle_timeout_ms: 500, timeout_ms: 1000 });
    assert.equal(submit.status, "failed", JSON.stringify(submit));
    assert.equal(submit.verified, false, JSON.stringify(submit));
    assert.match(submit.reason.code, /^(timeout|outcome_unverified)$/);
    if (!chromium) {
      for (const [i, code] of [[0, rollback], [9, unknown], [18, unknown]]) {
        const r = await runScenario({ url: base + "/" + i, steps: [{ click: "#b", allow_no_effect: true, settle_timeout_ms: 350 }] }, { engine: "auto", deferChromium: true });
        assert.equal(r.success, false, JSON.stringify(r));
        assert.equal(r.failure.code, code);
        assert.equal(r.engine.deferred, undefined);
        if (cases[i][3]?.pending) assert.equal(r.safe_to_replay, false);
      }
    }
    console.log("Action outcomes (" + engine.kind + "): " + (cases.length + 2) + " passed");
  } finally {
    await engine.close();
    server.closeAllConnections();
    server.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
