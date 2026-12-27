"use strict";
/* Run with node test/cookies.test.js. A separate server thread also answers synchronous XHR. */
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { Worker, isMainThread, parentPort } = require("node:worker_threads");

function serve() {
  let hits = [];
  const pending = [];
  const server = http.createServer((req, res) => {
    const cookie = req.headers.cookie || "";
    hits.push({ method: req.method, url: req.url, cookie });
    req.resume();
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (["/form", "/sync", "/fetch"].includes(req.url)) {
      res.setHeader("set-cookie", ["sid=old; Path=/; HttpOnly", "once=old; Path=/"]);
    }
    const redirect = (status, location, cookies) => {
      // Withhold the body until the destination is reached. This exposes both a missing
      // cookie on the next hop and a late response overwriting its successor's cookies.
      res.writeHead(status, { location, "set-cookie": cookies });
      res.flushHeaders();
      pending.push(res);
    };
    switch (req.url) {
      case "/form":
        return res.end('<form action="/auth/login" method="post"><input name="user" value="Ada"><button>Sign in</button></form>');
      case "/sync":
        return res.end(`<p id="result">Waiting</p><script>
          const x = new XMLHttpRequest();
          x.open("POST", "/auth/login", false);
          x.send("user=Ada");
          document.querySelector("p").textContent = x.responseText;
        </script>`);
      case "/fetch":
        return res.end(`<p id="result">Waiting</p><script>
          fetch("/auth/login", {method: "POST", body: "user=Ada"}).then(r => r.text()).then(text => {
            document.querySelector("p").textContent = text;
          });
        </script>`);
      case "/auth/login":
        return redirect(302, "confirm", [
          "sid=first; HttpOnly; Path=/",
          "scoped=1",
          "once=yes; Path=/",
          "theme=blue; Path=/; Expires=Tue, 19 Jan 2038 03:14:07 GMT",
        ]);
      case "/auth/confirm":
        return redirect(303, "/account", ["sid=second; Path=/; HttpOnly", "once=; Path=/; Max-Age=0"]);
      case "/account":
        while (pending.length) pending.pop().end("ignored body");
        return res.end(cookie.includes("sid=second") ? "Welcome Ada" : "Guest");
      case "/open-redirect":
        res.on("close", () => parentPort.postMessage("redirect closed"));
        res.writeHead(302, { location: "/destination", "set-cookie": "sid=live; Path=/" });
        return res.flushHeaders();
      case "/destination":
        return res.end(cookie.includes("sid=live") ? "Logged in" : "Guest");
      case "/later":
        return res.end('<p id="visible"></p><script>document.querySelector("p").textContent = document.cookie</script>');
      case "/omit":
        return redirect(302, "/omitted", "sid=bad; Path=/");
      case "/omitted":
        while (pending.length) pending.pop().end();
        res.setHeader("set-cookie", "sid=alsoBad; Path=/");
        return res.end("done");
      case "/jump":
        return res.writeHead(302, { location: "http://localhost:" + server.address().port + "/other" }).end();
      case "/other":
        return res.writeHead(200, { "access-control-allow-origin": "*", "set-cookie": "sid=bad; Path=/", "x-private": "hidden" }).end("done");
      default:
        return res.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1", () => parentPort.postMessage("http://127.0.0.1:" + server.address().port));
  parentPort.on("message", () => {
    parentPort.postMessage(hits);
    hits = [];
  });
}

async function test() {
  const { LightEngine, Session, runScenario } = require("../src");
  const server = new Worker(__filename);
  const requests = async () => {
    server.postMessage("take");
    return (await once(server, "message"))[0];
  };
  try {
    const [base] = await once(server, "message");
    for (const [path, engine] of [["form", "light"], ["form", "auto"], ["fetch", "light"], ["sync", "light"]]) {
      const r = await runScenario({
        url: base + "/" + path,
        steps: [
          ...(path === "form" ? [{ click: { css: "button" } }] : []),
          { expect: { text: "Welcome Ada" } },
          { goto: base + "/later" },
        ],
        extract: { visible: "#visible" },
      }, { engine });
      const hits = await requests();
      assert.deepEqual(hits.map(h => h.method + " " + h.url), [
        "GET /" + path, "POST /auth/login", "GET /auth/confirm", "GET /account", "GET /later",
      ], JSON.stringify({ failure: r.failure, hits }));
      assert.deepEqual(hits[1].cookie.split("; ").sort(), ["once=old", "sid=old"]);
      assert.deepEqual(hits[2].cookie.split("; ").sort(), ["once=yes", "scoped=1", "sid=first", "theme=blue"]);
      for (const h of hits.slice(3)) assert.deepEqual(h.cookie.split("; ").sort(), ["sid=second", "theme=blue"]);
      assert.equal(r.success, true, JSON.stringify(r.failure));
      assert.equal(r.engine.used, "light");
      assert.equal(r.safe_to_replay, false);
      assert.equal(r.result.visible, "theme=blue", "the session remains HttpOnly");
      console.log("ok   " + path + " (" + engine + "): streamed 302/303, rotation, expiry, path, HttpOnly, single POST");
    }

    // Do not keep an endless intermediate body alive when the engine closes.
    const closed = once(server, "message");
    const stream = await runScenario({ url: base + "/open-redirect", expect: { text: "Logged in" } }, { engine: "light" });
    assert.equal(stream.success, true, JSON.stringify(stream.failure));
    const timeout = new Promise(resolve => setTimeout(() => resolve(["timed out"]), 2000).unref());
    assert.equal((await Promise.race([closed, timeout]))[0], "redirect closed");
    assert.equal((await requests()).length, 2);
    console.log("ok   close releases a redirect whose body never ends");

    const e = new LightEngine();
    try {
      const s = new Session(e);
      const other = base.replace("127.0.0.1", "localhost");
      e.cookieJar.setCookieSync("sid=origin; Path=/", base);
      e.cookieJar.setCookieSync("sid=other; Path=/", other);
      await s.step({ goto: base + "/later" });
      const win = e.page.window;
      await win.fetch("/omit", { credentials: "omit" });
      const redirected = await win.fetch("/jump");
      assert.equal(redirected.headers.get("x-private"), null);
      assert.equal(redirected.headers.get("set-cookie"), null);
      await assert.rejects(win.fetch("/jump", { mode: "same-origin", credentials: "include" }));
      const hits = await requests();
      assert.deepEqual(hits.map(h => [h.url, h.cookie]), [
        ["/later", "sid=origin"], ["/omit", ""], ["/omitted", ""], ["/jump", "sid=origin"], ["/other", ""], ["/jump", "sid=origin"],
      ]);
      assert.equal(e.cookieJar.getCookieStringSync(base), "sid=origin");
      assert.equal(e.cookieJar.getCookieStringSync(other), "sid=other");
      console.log("ok   fetch respects credentials omitted and a redirect to another origin");
    } finally {
      await e.close();
    }
  } finally {
    await server.terminate();
  }
  console.log("cookies: all 6 cases passed");
}
if (isMainThread) test().catch(error => { console.error(error); process.exitCode = 1; });
else serve();
