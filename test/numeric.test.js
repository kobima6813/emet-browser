"use strict";
// node --experimental-vm-modules test/numeric.test.js [--chromium]
const assert = require("node:assert/strict");
const http = require("node:http");
const { Session } = require("../src/session");
const Engine = process.argv.includes("--chromium")
  ? require("../src/chromium/engine").ChromiumEngine
  : require("../src/light/engine").LightEngine;

const table = (value, cls = "", row = "") =>
  '<table><tbody><tr ' + row + '><td>Blue</td><td id="value" ' + cls + '>' + value + '</td></tr></tbody></table>';
const grid = '<div role="grid"><div role="row"><div role="gridcell" id="value" class="text-danger">−7 pts</div></div></div>';
const cases = [
  ["search result", table("-8", 'class="text-danger"'), "Search"],
  ["negative class", table("-22", 'class="negative"')],
  ["zero and a color utility", table("0.00", 'class="danger"')],
  ["percentage", table("−2.41%", 'class="text-danger"')],
  ["inline CSS", table("-21.5 %", 'style="color:red"')],
  ["split sign", table('<span class="negative">−<b>2,50</b> %</span>')],
  ["colored sign only", table('<span class="text-danger">−</span>4.3%')],
  ["price with plain label", table('Change: <span class="text-danger">−$1.52</span>')],
  ["value and percentage", table("−12 (−4%)", 'class="danger"')],
  ["long team name in colored row", table("−4", "", 'class="table-danger" style="color:red"').replace("Blue", "The Blue Jerseys")],
  ["nested price", table('<strong class="text-danger">−$1,204.55</strong>')],
  ["localized amount", table("‎−1 234,55 ₪", 'class="text-danger"')],
  ["points", table("−12 points", 'class="negative"')],
  ["Hebrew", table("−12 נקודות", 'class="text-danger"'), "חפש"],
  ["accounting loss", table("($85.70)", 'class="danger"')],
  ["numeric error column", table("−0.0008", 'class="error"')],
  ["numeric ARIA grid", grid],
  ["row color", table("-9", "", 'class="table-danger"')],
  ["inline row color", table("−4", "", 'style="color:red"').replace("Blue", "The Blue Jerseys")],
  ["negative row", table("−2.5%", "", 'class="negative"')],
  ["revealed table", table("−5.5 %", 'class="danger"'), "Search", "show"],
  ["existing cell", table("−6.1%", 'class="text-danger"'), "Search", "cell"],
  ["navigation by GET", table("−10%", 'class="text-danger"'), "Search", "get"],
  ["negative result containing 404", table("−404.2%", 'class="text-danger"'), "Search", "post"],
  ["navigation by POST", table("−1.6 pts", 'class="text-danger"'), "Search", "post"],
  ["real error in a cell", table("Payment declined", 'class="error"'), "Search", "change", "Payment declined"],
  ["numeric error code with context", table("Error -42", 'class="danger"'), "Search", "change", "Error -42"],
  ["marked rejection", table("−3 is outside your quota", 'class="negative"'), "Apply", "change", "outside your quota"],
  ["error sign and amount", table("❌ −12", 'class="danger"'), "Search", "change", "−12"],
  ["error wrapping a number", table('Limit reached <span>−42</span>', 'class="danger"'), "Search", "change", "Limit reached"],
  ["explicit numeric error", table("-42", 'class="danger" data-error="true"'), "Search", "change", "-42"],
  ["nested alert", table('<span role="alert">−403</span>'), "Apply", "change", "−403"],
  ["semantic alert", table("-42", 'role="alert"'), "Apply", "change", "-42"],
  ["error in a row", table("Payment failed", "", 'class="table-danger"'), "Search", "change", "Payment failed"],
  ["error beside data", table("−3", 'class="danger"') + '<div class="error">Save refused</div>', "Search", "change", "Save refused"],
  ["ordinary error outside table", '<p class="error">-400</p>', "Apply", "change", "-400"],
  ["form returns real error", table("Invalid amount -3.5", 'class="error"'), "Search", "post", "Invalid amount"],
];

function page(i) {
  const [, html, button = "Apply", mode] = cases[i];
  if (mode === "get" || mode === "post") {
    return '<form method="' + mode + '" action="/result/' + i + '"><input name="q" value="A"><button id="go">' + button + '</button></form>';
  }
  const initial = mode === "cell" ? table("1.2%", 'class="text-danger"') : mode === "show" ? html : "";
  const update = mode === "show" ? "area.hidden = false" : mode === "cell" ?
    'document.getElementById("value").textContent = "−6.1%"' : "area.innerHTML = " + JSON.stringify(html);
  return '<button id="go">' + button + '</button><main id="area"' + (mode === "show" ? " hidden" : "") + '>' + initial +
    '</main><script>const area = document.getElementById("area"); document.getElementById("go").onclick = () => {' + update + ';};</script>';
}

const server = http.createServer((req, res) => {
  const [, part, index] = new URL(req.url, "http://localhost").pathname.split("/");
  if (!cases[index]) return res.writeHead(404).end();
  const body = part === "result" ? cases[index][1] : page(Number(index));
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<!doctype html><title>Results</title><body>" + body + "</body>");
});
(async () => {
  const engine = new Engine();
  const failures = [];
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    if (engine.start) await engine.start();
    for (const [i, [name, , , , error]] of cases.entries()) {
      const session = new Session(engine);
      const open = await session.step({ goto: "http://127.0.0.1:" + server.address().port + "/case/" + i });
      assert.equal(open.status, "ok", name + " " + JSON.stringify(open));
      const r = await session.step({ click: "#go" });
      if (error ? r.status !== "failed" || r.reason?.code !== "page_reported_error" || !r.reason.message.includes(error) : r.status !== "ok") {
        failures.push(name + " " + JSON.stringify(r.reason));
      }
      if (!error && r.status === "ok") {
        const result = await session.extract({ value: "#value" });
        assert.match(result.value.value, /\d/, name);
        assert.ok(!r.signals?.page_errors && !r.signals?.page_messages, name + " " + JSON.stringify(r.signals));
      }
    }
    assert.deepEqual(failures, []);
    console.log("numeric (" + engine.kind + "): " + cases.length + " passed");
  } finally {
    await engine.close();
    server.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
