"use strict";
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { Script } = require("node:vm");
const { parseEndpoint } = require("../src/chromium/cdp");
const { ChromiumEngine } = require("../src/chromium/engine");
const { Session } = require("../src/session");

// Use the real engine event listeners with an in-memory CDP transport.
async function tab(snapshotMode = false) {
  const calls = [];
  const engine = new ChromiumEngine({ cdp: "9222", snapshotMode });
  const cdp = engine.cdp = new EventEmitter();
  cdp.send = async (method, params, sid) => {
    calls.push({ method, params, sid });
    if (method === "Target.attachToTarget") return { sessionId: params.targetId === "owned" ? "main" : "second" };
    if (method === "Target.createBrowserContext") return { browserContextId: "private" };
    if (method === "Target.createTarget") return { targetId: "temporary" };
    if (method === "Network.getCookies") return { cookies: [{ name: "sid", value: "private-session", domain: "example.org", path: "/", httpOnly: true, secure: true, session: true }] };
    if (method === "DOMStorage.getDOMStorageItems") return { entries: [["display", "compact"]] };
    if (method === "Target.getTargets") return { targetInfos: [{ targetId: "owned" }] };
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "top" } } };
    if (method === "Browser.getVersion") return { userAgent: "Chrome" };
    if (method === "Page.addScriptToEvaluateOnNewDocument") new Script(params.source);
    if (method === "Page.navigate" && sid === "second") {
      const doc = { requestId: "document", request: { method: "GET", url: params.url }, resourceType: "Document", frameId: "top" };
      cdp.emit("event", "Fetch.requestPaused", doc, sid);
      cdp.emit("event", "Fetch.requestPaused", { ...doc, responseStatusCode: 200, responseHeaders: [] }, sid);
      cdp.emit("event", "Fetch.requestPaused", { ...doc, requestId: "child", frameId: "other" }, sid);
      for (const verb of ["GET", "POST"]) {
        cdp.emit("event", "Fetch.requestPaused", { requestId: verb, request: { method: verb } }, sid);
      }
      for (const type of ["Document", "Fetch"]) {
        const url = type === "Document" ? params.url : "https://example.org/data";
        const req = { requestId: type, type, frameId: "top", request: { method: "GET", url } };
        cdp.emit("event", "Network.requestWillBeSent", req, sid);
        cdp.emit("event", "Network.responseReceived", { ...req, response: { status: 200, url } }, sid);
        cdp.emit("event", "Network.loadingFinished", req, sid);
      }
      cdp.emit("event", "Page.loadEventFired", {}, sid);
    }
    if (method === "Runtime.evaluate") return { result: { value: { map: "Saved" } } };
    return {};
  };
  await engine._openTab("owned");
  return { engine, cdp, calls };
}

test("debugging connections default to loopback and allow explicit remote endpoints", () => {
  assert.equal(parseEndpoint("9222").host, "127.0.0.1:9222");
  const remote = "wss://remote.example.org/devtools/browser/test";
  assert.throws(() => parseEndpoint(remote), /not on this machine/);
  assert.equal(parseEndpoint(remote, { allowRemote: true }).kind, "ws");
});

test("browser error documents retain the attempted URL and transport failure", async () => {
  const { cdp, engine } = await tab();
  const session = new Session(engine);
  for (const [error, code] of [["TOO_MANY_REDIRECTS", "redirect_error"], ["CONNECTION_REFUSED", "connection_refused"], ["NAME_NOT_RESOLVED", "dns_error"]]) {
    const url = "https://example.invalid/" + error;
    const request = { type: "Document", frameId: "top", requestId: code, loaderId: code, request: { method: "GET", url } };
    cdp.emit("Network.requestWillBeSent", request, "main");
    cdp.emit("Network.loadingFailed", { requestId: code, errorText: "net::ERR_" + error }, "main");
    cdp.emit("Page.frameNavigated", { frame: { id: "top", loaderId: code, url: "chrome-error://chromewebdata/", unreachableUrl: url } }, "main");
    const page = await session.observe();
    assert.equal(page.url, url);
    assert.equal(page.http_status, 0);
    assert.equal(page.state.kind, "error");
    assert.equal(page.state.reason, code);
    assert.equal(page.map, "");
  }
  cdp.emit("Page.frameNavigated", { frame: { id: "top", loaderId: "ok", url: "https://example.org/" } }, "main");
  assert.equal((await engine.pageInfo()).navigationError, undefined);
});

test("an uncommitted connection failure or timeout cannot expose the last good page as a success", async () => {
  const { cdp, engine } = await tab();
  const session = new Session(engine);
  const prior = "https://example.org/previous";
  const url = "https://example.invalid/";
  const commit = () => cdp.emit("Page.frameNavigated", { frame: { id: "top", loaderId: "ok", url: prior } }, "main");
  commit();
  engine.options.navTimeoutMs = 5;
  for (const code of ["connection_refused", "timeout"]) {
    engine.send = async method => method === "Page.navigate" && code === "timeout" ?
      new Promise(() => {}) : { errorText: "net::ERR_CONNECTION_REFUSED" };
    const nav = await engine.navigate({ url });
    assert.equal(nav.error.code, code);
    const page = await session.observe();
    assert.equal(page.url, url);
    assert.equal(page.state.kind, "error");
    assert.equal(page.state.reason, code);
    assert.equal(page.map, "");
    commit();
    assert.equal((await engine.pageInfo()).url, prior);
  }
});

test("the recording script tracks pending confirmations separately from an older countdown", async () => {
  const { calls } = await tab();
  const { JSDOM } = require("jsdom");
  const dom = new JSDOM('<span role="timer"></span>', { runScripts: "outside-only" });
  const w = dom.window;
  try {
    const source = calls.find(c => c.method === "Page.addScriptToEvaluateOnNewDocument").params.source;
    new Script(source).runInContext(dom.getInternalVMContext());
    const rec = w.__emet_a.rec;
    const clock = w.document.querySelector("span");
    rec.start();
    clock.textContent = "10 / 10sec";
    w.setInterval(() => { clock.textContent = "9 / 10sec"; }, 1000);
    assert.equal(rec.dueOwn(), -1);
    w.setTimeout(() => {}, 10000);
    rec.stop();
    rec.start();
    assert.equal(rec.dueOwn(), -1);
    const confirmation = w.setTimeout(() => {}, 1000);
    assert.ok(rec.dueOwn() >= 0);
    w.clearTimeout(confirmation);
    const delayed = w.setInterval(() => {}, 1000);
    assert.ok(rec.dueOwn() >= 0);
    w.clearInterval(delayed);
    assert.equal(rec.dueOwn(), -1);
    rec.stop();
  } finally {
    w.close();
  }
});

test("renderer quiet cannot finish a queued form navigation before it commits", async () => {
  const { cdp, engine } = await tab();
  let samples = 0;
  engine._rec = async () => {
    if (++samples === 3) {
      cdp.emit("Page.frameNavigated", { frame: { id: "top", loaderId: "next", url: "https://example.org/receipt" } }, "main");
      cdp.emit("Page.lifecycleEvent", { frameId: "top", loaderId: "next", name: "load" }, "main");
    }
    return { seq: "1|complete", due: -1 };
  };
  cdp.emit("Page.frameRequestedNavigation", { frameId: "top", reason: "formSubmissionPost" }, "main");
  const settled = await engine.settleAfterAction({ timeoutMs: 1000 });
  assert.ok(settled.settled);
  assert.equal((await engine.followPendingNavigation()).url, "https://example.org/receipt");
});

test("attached tabs leave unrelated targets alone and track writes from owned workers", async () => {
  const { cdp, calls, engine } = await tab();
  assert.ok(calls.some(c => c.method === "Page.setDownloadBehavior" && c.params.behavior === "deny" && c.sid === "main"));
  assert.ok(!calls.some(c => c.method === "Browser.setDownloadBehavior" || c.method === "Fetch.enable"));
  const worker = { sessionId: "worker", targetInfo: { type: "worker" } };
  const request = { requestId: "w", type: "Fetch", request: { method: "POST", url: "https://example.org/save" } };
  cdp.emit("Target.attachedToTarget", worker, "another-tab");
  cdp.emit("Network.requestWillBeSent", request, "worker");
  assert.equal(engine.requests.size, 0);
  cdp.emit("Browser.downloadWillBegin", { frameId: "another-tab", url: "https://example.org/download" });
  assert.equal(engine.download, null);
  cdp.emit("Network.responseReceivedExtraInfo", { requestId: "w", statusCode: 500 }, "another-tab");
  cdp.emit("Target.attachedToTarget", worker, "main");
  cdp.emit("Network.requestWillBeSent", request, "worker");
  assert.equal(engine.sentNonGet, true);
  assert.equal(engine.requests.size, 1);
  assert.equal(engine.requests.get("w").status, 0);
  cdp.emit("Network.loadingFailed", { requestId: "w" }, "worker");
  cdp.emit("Target.detachedFromTarget", worker);
  cdp.emit("Network.requestWillBeSent", request, "worker");
  assert.equal(engine.requests.size, 0);
  cdp.emit("Target.attachedToTarget", { sessionId: "frame", targetInfo: { type: "iframe" } }, "main");
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.some(c => c.method === "Runtime.runIfWaitingForDebugger" && c.sid === "frame"));
  assert.equal((await engine.frames.call("checkAction", [1000001, "click"])).check.code, "frame_inaccessible");
  engine.started = true;
  await engine.close();
  assert.equal(calls.at(-1).method, "Target.detachFromTarget");
  assert.ok(!calls.some(c => c.method === "Target.closeTarget" || c.method === "Browser.close"));
});

test("a rejected save closes its prepared reader without loading the page or copying credentials", async () => {
  const { engine, calls, cdp } = await tab();
  const session = new Session(engine);
  session._dispatch = async (step, rec, evidence) => {
    evidence.reader = engine.preparePeek();
    rec.status = "failed";
    rec.reason = { code: "request_failed" };
  };
  assert.equal((await session.step({ click: "button" })).reason.code, "request_failed");
  assert.ok(calls.some(c => c.method === "Target.createTarget" && c.params.url === "about:blank"));
  assert.ok(!calls.some(c => ["Page.navigate", "Network.getCookies", "DOMStorage.getDOMStorageItems"].includes(c.method)));
  assert.ok(calls.some(c => c.method === "Target.disposeBrowserContext" && c.params.browserContextId === "private"));
  assert.equal(cdp.listenerCount("event"), 0);
});

test("persistence checks refuse writes in a temporary tab and then close only that tab", async () => {
  const { engine, calls, cdp } = await tab();
  engine.page.url = "https://example.org/account";
  const result = await engine.peek(engine.page.url, { timeoutMs: 1000 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.map, "Saved");
  assert.equal(result.refused, 2);
  assert.deepEqual(result.reads, ["https://example.org/data"]);
  assert.equal(result.readFailed, false);
  assert.equal(calls.find(c => c.method === "Target.createTarget").params.browserContextId, "private");
  assert.ok(calls.some(c => c.method === "Network.getCookies" && c.sid === "main" && c.params.urls[0] === engine.page.url));
  assert.ok(calls.some(c => c.method === "Network.setCookies" && c.sid === "second" && c.params.cookies[0].httpOnly));
  assert.ok(calls.some(c => c.method === "Page.addScriptToEvaluateOnNewDocument" && c.sid === "second" && c.params.worldName && c.params.source.includes("compact")));
  assert.ok(!JSON.stringify(result).includes("private-session"));
  assert.ok(calls.some(c => c.method === "Fetch.continueResponse" && c.params.responseHeaders.some(h => h.value.includes("worker-src 'none'"))));
  assert.ok(calls.some(c => c.method === "Fetch.continueRequest" && c.params.requestId === "GET" && c.sid === "second"));
  assert.ok(calls.some(c => c.method === "Fetch.failRequest" && c.params.requestId === "POST" && c.sid === "second"));
  assert.ok(calls.some(c => c.method === "Fetch.failRequest" && c.params.requestId === "child" && c.sid === "second"));
  assert.deepEqual(calls.filter(c => c.method === "Target.closeTarget").map(c => c.params.targetId), ["temporary"]);
  assert.deepEqual(calls.filter(c => c.method === "Target.disposeBrowserContext").map(c => c.params.browserContextId), ["private"]);
  assert.equal(cdp.listenerCount("event"), 0);
});

test("a read-only visit cannot fall back to the user's context or trust an incomplete load", async () => {
  const { engine, calls, cdp } = await tab();
  const send = cdp.send;
  cdp.send = (method, ...args) => method === "Target.createBrowserContext" ? Promise.resolve({}) : send(method, ...args);
  const refused = await engine.peek("https://example.org/account");
  assert.equal(refused.ok, false);
  assert.ok(!calls.some(c => c.method === "Target.createTarget"));
  cdp.send = (method, ...args) => method === "Page.navigate" ? Promise.resolve({}) : send(method, ...args);
  const incomplete = await engine.peek("https://example.org/account", { timeoutMs: 5 });
  assert.equal(incomplete.ok, false);
  assert.match(incomplete.error, /timed out/);
  assert.ok(calls.some(c => c.method === "Target.disposeBrowserContext" && c.params.browserContextId === "private"));
  assert.equal(cdp.listenerCount("event"), 0);
});

test("layout snapshots supply one document and allow only read-only style resources", async () => {
  const { engine, cdp, calls } = await tab(true);
  const html = "<h1>Sample</h1>";
  engine._snapshot = { html, used: false };
  const pause = (resourceType, method = "GET") => {
    const before = calls.length;
    cdp.emit("Fetch.requestPaused", { requestId: "id", frameId: "top", resourceType, request: { method } }, "main");
    assert.equal(calls.length, before + 1);
    return calls.at(-1);
  };
  const doc = pause("Document");
  assert.equal(doc.method, "Fetch.fulfillRequest");
  assert.equal(Buffer.from(doc.params.body, "base64").toString(), html);
  assert.ok(doc.params.responseHeaders.some(h => h.name === "content-security-policy" && h.value.includes("script-src 'none'")));
  assert.equal(pause("Document").params.body, "");
  assert.equal(pause("Stylesheet").method, "Fetch.continueRequest");
  assert.equal(pause("Script").method, "Fetch.failRequest");
  assert.equal(pause("Image", "POST").method, "Fetch.failRequest");
});
