"use strict";
// node test/actions.test.js [--chromium]
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { Session, LightEngine, ChromiumEngine, runScenario } = require("../src");

const chromium = process.argv.includes("--chromium");
const login = '<h1>Sign in</h1><form method="post" action="/session"><input name="user"><input type="password" name="pw"><button>Sign in</button></form>';
const pages = {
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
    console.log("login (" + engine.kind + "): " + (tests.length + Number(!chromium)) + " passed");
  } finally {
    await engine.close();
    server.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
