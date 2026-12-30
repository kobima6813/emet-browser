"use strict";
// Exercise action verification and sign-in outcomes on loopback fixtures.
// node test/actions.test.js [--chromium]
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { Session, LightEngine, ChromiumEngine, runScenario } = require("../src");

const chromium = process.argv.includes("--chromium");
const login = '<h1>Sign in</h1><form method="post" action="/session"><input name="user"><input type="password" name="pw"><button>Sign in</button></form>';
const pages = {
  "/exercise": `<button onclick="document.querySelector('div').textContent='2x + 3 = 7'">START</button><div id="math-problem"></div>`,
  "/label": `<button onclick="document.querySelector('div').textContent='Problem 3: 2x + 3 = 7'">START</button><div></div>`,
  "/alert": `<form onsubmit="event.preventDefault();document.querySelector('div').textContent='Supply your postcode.'"><button>Submit</button><div role="alert"></div></form>`,
  "/validation": `<button onclick="document.querySelector('div').textContent='This value is required.'">Submit</button><div id="math-problem"></div>`,
  "/focus": `<input onfocus="this.blur()"><p>Text</p>`,
  "/positioned": `<style>button {position:absolute; top:20px; left:8px; width:64px; height:32px}</style>
    <button id="first" onclick="this.textContent='Saved'">Save</button>
    <button style="top:90px">Other</button><button style="left:100px">Next</button>`,
  "/ticker": `<div role="timer">Time left: 100000 / 100000sec</div><p>Instructions</p><button id="dead">Dead</button>
    <button id="add" onclick="document.querySelector('output').textContent='1'">Add</button><output>0</output>
    <script>let n=100000; const clock=document.querySelector('div');
      setInterval(() => { clock.style.color = n % 2 ? 'blue' : 'green'; clock.innerHTML = 'Time left: ' + --n + ' / 100000sec' }, 5)
    </script>`,
  "/tree": `<style>body {margin:0} main {width:180px} aside, canvas {position:absolute; left:190px; top:0; height:250px; width:120px}</style>
    <main><ul><li><span>Reports</span><ul hidden><li>April</li></ul></li></ul></main>
    <aside>Progress</aside><canvas></canvas>
    <script>document.querySelector('li').addEventListener('click', () => {});
      document.querySelector('span').addEventListener('click', e => { e.target.nextElementSibling.hidden = false })
    </script>`,
  "/cookies": `<button id="save" onclick="this.textContent='Saved'">Save</button>
    <div id="cookie-banner" style="position:fixed;inset:0;z-index:50">We use cookies
    <button id="dismiss" onclick="this.parentNode.remove()">Dismiss</button></div>`,
  "/login": login,
  "/signin": login,
  "/challenge": login,
  "/sign-in": '<h1>Sign in</h1><form action="/login"><input type="email"><button>Continue</button></form>',
  "/identifier": '<button onclick="location.href=\'/sign-in\'">Save draft</button>',
  "/overlay": '<h1>My account</h1><button onclick="document.querySelector(\'section\').hidden=false">Pay</button><section hidden><h2>Sign in to continue</h2><input type="password"></section>',
  "/session": '<div role="alert">Wrong password.</div>' + login,
  "/load": '<button onclick="location.replace(\'/login\')">Download report</button>',
  "/save": '<button onclick="fetch(\'/denied\',{method:\'POST\'}).then(r=>{if(r.status===401) location.href=\'/login\'})">Save changes</button>',
  "/denied": "Unauthorized",
  "/post": '<form action="/billing" method="post"><input name="item" value="1"><button>Purchase</button></form>',
  "/get": '<form action="/billing"><button>Confirm</button></form>',
  "/link": '<a href="/billing">Read statement</a>',
  "/deniedPage": '<button onclick="location.href=\'/challenge\'">Confirm payment</button>',
  "/open": '<button onclick="location.href=\'/login\'">Sign in</button>',
  "/open-he": '<button onclick="location.href=\'/login\'">כניסה לחשבון</button>',
  "/logout": '<form method="post" action="/logout-end"><button>Log out</button></form>',
  "/explicit": '<a href="/login">Log in</a>',
  "/help": '<a href="/signin-help">Open help</a>',
  "/signin-help": '<h1>Sign in help</h1><p>Here is how to reset your password.</p>',
  "/account": '<button onclick="document.querySelector(\'form\').hidden=false">Edit security</button><form hidden><label>New password <input type="password"></label></form>',
};
const spa = (history, name) => '<button>' + name + '</button><script>document.querySelector("button").onclick = () => {' +
  (history ? 'history.replaceState({}, "", "/signin");' : "") +
  'document.body.innerHTML = ' + JSON.stringify(login) + ';};</script>';
pages["/spa"] = spa(true, "Pay");
pages["/local"] = spa(false, "Save");
pages["/spa-signin"] = spa(true, "Log in");

let writes = 0;
const server = http.createServer((req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  req.resume();
  if (req.method === "POST") writes++;
  if (path === "/billing" || path === "/logout-end") return res.writeHead(303, { Location: "/signin" }).end();
  const code = ["/challenge", "/denied"].includes(path) ? 401 : pages[path] ? 200 : 404;
  res.writeHead(code, { "content-type": "text/html; charset=utf-8" }).end("<!doctype html><title>App</title><body>" + (pages[path] || "") + "</body>");
});
const click = { click: "button" };
const link = { click: "a" };
const tests = [
  ["/exercise", click], ["/label", click],
  ["/alert", click, "page_reported_error"], ["/validation", click, "page_reported_error"],
  ["/focus", { focus: "input" }], ["/focus", { focus: "p" }, "not_focusable"],
  ["/positioned", { click: "#first" }],
  ["/save", click, "login_required", 1],
  ["/load", click, "login_required"],
  ["/post", click, "login_required", 1],
  ["/post", { submit: "form" }, "login_required", 1],
  ["/post", { action: "press", key: "Enter", target: "input" }, "login_required", 1],
  ["/get", click, "login_required"],
  ["/link", link, "login_required"],
  ["/spa", click, "login_required"],
  ["/local", click, "login_required"],
  ["/deniedPage", click, "login_required"],
  ["/identifier", click, "login_required"],
  ["/overlay", click, "login_required"],
  ["/load", { ...click, allow_page_errors: true }, "login_required"],
  ["/open", click], ["/explicit", link], ["/open-he", click], ["/sign-in", click],
  ["/logout", click, null, 1], ["/spa-signin", click], ["/help", link], ["/account", click],
  ["/load", { ...click, allow_login_redirect: true }],
  ["/login", { fill: { target: "input", value: "name" } }],
  ["/login", click, "page_reported_error", 1],
];

(async () => {
  const engine = chromium ? new ChromiumEngine() : new LightEngine();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    if (engine.start) await engine.start();
    for (const [path, action, code, count = 0] of tests) {
      const session = new Session(engine);
      writes = 0;
      const start = await session.step({ goto: base + path });
      assert.equal(start.status, "ok", JSON.stringify(start));
      const rec = await session.step(action);
      assert.equal(rec.status, code ? "failed" : "ok", path + " " + JSON.stringify(rec));
      if (code) assert.equal(rec.reason.code, code, path + " " + JSON.stringify(rec));
      assert.equal(rec.verified, true, path);
      assert.equal(writes, count, path);
    }
    const session = new Session(engine);
    assert.equal((await session.step({ goto: base + "/cookies" })).status, "ok");
    assert.equal((await session.step({ click: "#save" })).reason?.code, "obscured");
    assert.equal((await session.step({ click: "#dismiss" })).status, "ok");
    assert.equal((await session.step({ click: "#save" })).status, "ok");

    assert.equal((await session.step({ goto: base + "/tree" })).status, "ok");
    const { map } = await session.observe();
    const branch = /@(\d+) clickable "Reports"/.exec(map);
    assert.ok(branch, map);
    assert.doesNotMatch(map, /April/);
    const expanded = await session.step({ click: { ref: Number(branch[1]) } });
    assert.equal(expanded.status, "ok", JSON.stringify(expanded));
    assert.match((await session.observe()).map, /April/);

    assert.equal((await session.step({ goto: base + "/ticker" })).status, "ok");
    const startClock = (await session.extract({ time: "div" })).time.value;
    // Force multiple ticks inside the recording even on a fast machine.
    const perform = engine.perform;
    engine.perform = async function (...args) {
      const result = await perform.apply(this, args);
      await new Promise(resolve => setTimeout(resolve, 35));
      return result;
    };
    try {
      for (const target of ["p", "#dead"]) {
        const rec = await session.step({ click: target });
        assert.equal(rec.status, "no_effect", JSON.stringify(rec));
      }
      const add = await session.step({ click: "#add" });
      assert.equal(add.status, "ok", JSON.stringify(add));
      assert.equal((await session.extract({ value: "output" })).value.value, "1");
    } finally {
      engine.perform = perform;
    }
    assert.notEqual((await session.extract({ time: "div" })).time.value, startClock);
    if (!chromium) {
      writes = 0;
      const r = await runScenario({ url: base + "/save", steps: [click, { click: "form button" }] }, { engine: "auto", deferChromium: true });
      assert.equal(r.failure?.code, "login_required");
      assert.equal(r.steps.length, 2);
      assert.equal(r.page.state.kind, "login_page");
      assert.equal(r.engine.deferred, undefined);
      assert.equal(r.safe_to_replay, false);
      assert.equal(writes, 1);
    }
    console.log("action verification (" + engine.kind + ") passed");
  } finally {
    await engine.close();
    server.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
