"use strict";
// Check transitions of a local multi-step form, including accidental resets after submission.
// node --experimental-vm-modules test/workflow.test.js [--chromium]
const assert = require("node:assert/strict");
const http = require("node:http");
const { Session } = require("../src/session");
const chromium = process.argv.includes("--chromium");
const Engine = chromium ? require("../src/chromium/engine").ChromiumEngine : require("../src/light/engine").LightEngine;

const click = { click: "#go" };
const go = (name) => '<button id="go" type="button">' + name + '</button>';
const change = (before, after, name = "Finish") => before + go(name) +
  '<script>document.getElementById("go").onclick = () => { document.body.innerHTML = ' + JSON.stringify(after) + '; };</script>';
const start = '<h2>Step 1 of 3</h2><input name="address">' + go("Continue");
const last = '<h2>Step 3 of 3</h2><input name="pin">';
const loop = (panels) => '<main></main><script>const panels = ' + JSON.stringify(panels) + '; let i = 0;' +
  'function render() { document.querySelector("main").innerHTML = panels[i++ % panels.length]; document.getElementById("go").onclick = render; } render();</script>';
const steps = (pos) => "<ol>" + ["Shipping", "Billing", "Review"].map((name, i) =>
  "<li" + (i === pos ? ' aria-current="step"' : "") + ">" + name + "</li>").join("") + "</ol>";
const cases = [
  ["reset", change(last, start)],
  ["previous step", change(last, "<p>Step 2 of 3</p>" + go("Continue"))],
  ["Hebrew", change("<h1>שלב 2 מתוך 2</h1>", "<h1>שלב 1 מתוך 2</h1>", "אישור")],
  ["current step", change(steps(2), steps(0))],
  ["active list", change('<ol class="steps"><li>Shipping</li><li class="active">Billing</li></ol>', '<ol class="steps"><li class="active">Shipping</li><li>Billing</li></ol>')],
  ["compact counter", change('<span id="step">2/3</span>', '<span id="step">1/3</span>')],
  ["split number", change("<div>Step <b>2</b> of 3</div>", "<div>Step <b>1</b> of 3</div>")],
  ["stale heading", change("<h1>Step 1 of 3</h1>" + steps(2), "<h1>Step 1 of 3</h1>" + steps(0))],
  ["hidden heading", change("<h1 hidden>Step 1</h1>" + last, "<h1 hidden>Step 3</h1>" + start)],
  ["data attribute", change('<div data-current-step="2"></div>', '<div data-current-step="1"></div>')],
  ["hidden panels", '<div id="step1" hidden>Details</div><div id="step2"><button id="go" onclick="step2.hidden=true;step1.hidden=false">Submit</button></div>'],
  ["previous panel", loop(['<input name="city">' + go("Next"), '<input name="street">' + go("Continue"), go("Place order"), '<input name="street">' + go("Continue")]), [click, click, click]],
  ["unnumbered", loop(["<h2>Choose a route</h2>" + go("Continue"), "<h2>Review</h2>" + go("Finish")]), [click, click]],
  ["fields in between", loop(['<input name="city">' + go("Next"), '<input name="street">' + go("Finish")]), [click, { fill: { target: "input", value: "Test" } }, click]],
  ["stale receipt", change("<h1>Order confirmed</h1>" + last, "<h1>Order confirmed</h1>" + start)],
  ["unrelated success", change(last, '<p role="status">Draft saved</p>' + start)],
  ["redirect after POST", '<form action="/submit" method="post">' + last + '<button id="go">Place order</button></form>'],
  ["press enter", '<form action="/start">' + last + '<button>Submit</button></form>', [{ action: "press", key: "Enter", target: "input" }]],
  ["direct submit", '<form action="/start">' + last + '<button>Submit</button></form>', [{ submit: "form" }]],
  ["normal progress", change(start.replace(go("Continue"), ""), last, "Continue"), [click], "ok"],
  ["deliberate back", change(last, start, "← Back to shipping"), [click], "ok"],
  ["keyboard back", change(last, start, "Back"), [{ focus: "#go" }, { press: "Enter" }], "ok"],
  ["deliberate edit", change(last, start, "Edit details"), [click], "ok"],
  ["deliberate reset", change(last, start, "Start over"), [click], "ok"],
  ["completion", change(last, '<p role="status">Order confirmed!</p>' + start, "Place order"), [click], "ok"],
  ["another flow", change(last, "<h2>Step 1 of 5</h2>" + go("Next")), [click], "ok"],
  ["multiple steps listed", change("<h2>Step 3</h2><h2>Step 1</h2>", "<h2>Step 1</h2>"), [click], "ok"],
  ["slideshow", loop(["<h2>Slide A</h2>" + go("Next"), "<h2>Slide B</h2>" + go("Next")]), [click, click], "ok"],
  ["single form", '<input id="v" value="hello"><button id="go" onclick="v.value=\'\';this.textContent=\'Done\'">Submit</button>', [click], "ok"],
];

let posts = 0;
const server = http.createServer((req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path === "/submit" && req.method === "POST") {
    posts++;
    return res.writeHead(303, { Location: "/start" }).end();
  }
  const html = path === "/start" ? start : cases[Number(path.slice(1))]?.[1];
  if (!html) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end("<!doctype html><title>Test</title><body>" + html + "</body>");
});

(async () => {
  const engine = new Engine();
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    if (engine.start) await engine.start();
    for (const [i, [name, , actions = [click], expected = "workflow_regressed"]] of cases.entries()) {
      const session = new Session(engine);
      const open = await session.step({ goto: "http://127.0.0.1:" + server.address().port + "/" + i });
      assert.equal(open.status, "ok", JSON.stringify(open.reason));
      for (const [j, action] of actions.entries()) {
        const r = await session.step(action);
        const want = j === actions.length - 1 ? expected : "ok";
        assert.equal(r.status, want === "ok" ? "ok" : "failed", name + " " + JSON.stringify(r));
        if (want !== "ok") assert.equal(r.reason.code, want, name);
      }
    }
    assert.equal(posts, 1);
    console.log("workflow (" + engine.kind + "): " + cases.length + " passed");
  } finally {
    await engine.close();
    server.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
