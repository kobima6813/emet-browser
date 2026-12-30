"use strict";
/*
 * Worker thread for synchronous XMLHttpRequest in the light engine. jsdom's own worker is never started;
 * patches.js routes every synchronous request here.
 *
 * The page's thread blocks until this thread has done the request. Protocol per request: a shared buffer
 * with a "received" and an "answered" slot, and a message port for the answer. A third shared word
 * (workerData.state: idle / busy / closed) lets the page's thread claim this worker, so it never posts to
 * a worker that is exiting.
 *
 * What differs from jsdom's worker:
 *   - patches.js is loaded first, so every dispatcher in this thread refuses file: URLs (also after a
 *     redirect) and nothing in this thread may read local files for a page;
 *   - only http:, https: and data: are requested at all;
 *   - the request goes through the engine's proxy (or the proxy from the environment), not around it;
 *   - the engine's block list applies;
 *   - the request carries the page's cookies and user agent, and cookies set by the answer go back to the
 *     page (jsdom 31's own worker sends neither: its dispatcher uses the worker's empty cookie jar).
 */
const { parentPort, workerData } = require("node:worker_threads");
const path = require("node:path");
const patches = require("./patches");
const { redirectCookies } = require("./redirect-cookies");
const { JSDOM, CookieJar } = patches.jsdom;
const undici = patches.dep("undici");
const tough = patches.dep("tough-cookie");
const webidl2js = require(path.join(patches.jsdomRoot, "lib/generated/idl/webidl2js-api.js"));

const IDLE = 0;
const CLOSED = 2;
const cfg = workerData || {};
const state = cfg.state ? new Int32Array(cfg.state) : new Int32Array(new SharedArrayBuffer(4));
const agentOpts = { connect: { timeout: 15000 }, headersTimeout: 30000, bodyTimeout: 30000, keepAliveTimeout: 4000 };
const envProxy = Boolean(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy);
const base = cfg.proxy ? new undici.ProxyAgent({ uri: cfg.proxy, ...agentOpts }) : envProxy ? new undici.EnvHttpProxyAgent(agentOpts) : new undici.Agent(agentOpts);
const block = Array.isArray(cfg.block) ? cfg.block : [];
// The main thread is blocked until the worker returns. Enforce same-origin
// redirects here so a worker cannot forward a request to another site.
let authorizedOrigin;
const restrictRedirects = (dispatch) => (opts, handler) => {
  const url = (opts.opaque && opts.opaque.url) || String(opts.origin || "") + String(opts.path || "");
  if (!authorizedOrigin || URL.parse(url)?.origin !== authorizedOrigin) {
    queueMicrotask(() => handler.onResponseError?.(null, new Error("cross-origin synchronous redirect denied")));
    return false;
  }
  if (block.some((p) => url.includes(p))) {
    queueMicrotask(() => handler.onResponseError?.(null, new Error("blocked (tracker/ads list)")));
    return false;
  }
  return dispatch(opts, handler);
};

// one window per user agent string (in practice one); its cookie jar is refilled from the page's jar for every request
const windows = new Map();
function windowFor(userAgent) {
  let entry = windows.get(userAgent);
  if (!entry) {
    if (windows.size >= 4) windows.clear();
    const jar = new CookieJar();
    const dom = new JSDOM("", { cookieJar: jar, resources: { userAgent: userAgent || undefined, dispatcher: base, interceptors: [restrictRedirects, redirectCookies, patches.decodeHttpErrors] } });
    entry = { dom, jar };
    windows.set(userAgent, entry);
  }
  return entry;
}
const IDLE_TIMEOUT_MS = 5000;
let idleTimer = null;
function armIdle() {
  idleTimer = setTimeout(() => {
    // exit only if the page's thread has not claimed this worker in the meantime
    if (Atomics.compareExchange(state, 0, IDLE, CLOSED) === IDLE) process.exit(0);
  }, IDLE_TIMEOUT_MS);
  idleTimer.unref();
}
armIdle();

parentPort.on("message", ({ sharedBuffer, responsePort, config }) => {
  clearTimeout(idleTimer);
  const int32 = new Int32Array(sharedBuffer);
  Atomics.store(int32, 0, 1); // received
  Atomics.notify(int32, 0);

  const { dom, jar } = windowFor(String((config && config.userAgent) || ""));
  const xhr = new dom.window.XMLHttpRequest();
  const xhrImpl = webidl2js.implForWrapper(xhr);
  let answered = false;
  function done() {
    if (answered) return;
    answered = true;
    const response = xhrImpl._serializeResponse();
    try {
      response.cookieJar = jar.serializeSync(); // cookies the answer set go back to the page
      // jsdom merges these cookies into the page's existing store. A redirect
      // may have expired an old cookie and the next hop already evicted it.
      // Include that deletion so the page cannot revive the old session.
      if (config.cookieJar?.cookies?.length) {
        const key = c => JSON.stringify([c.domain, c.path, c.key]);
        const current = new Set(response.cookieJar.cookies.map(key));
        for (const old of config.cookieJar.cookies) {
          if (!current.has(key(old))) response.cookieJar.cookies.push({ ...old, value: "", maxAge: 0 });
        }
      }
    } catch {
      response.cookieJar = null;
    }
    const transfer = response.responseBytes ? [response.responseBytes.buffer] : [];
    responsePort.postMessage(response, transfer);
    Atomics.store(state, 0, IDLE);
    Atomics.store(int32, 1, 1); // answered
    Atomics.notify(int32, 1);
    armIdle();
  }

  try {
    jar.removeAllCookiesSync();
    if (config.cookieJar) tough.CookieJar.deserializeSync(config.cookieJar, jar.store); // the page's cookies, for this request only
    xhrImpl._adoptSerializedRequest(config);
    const record = patches.whatwgURL.parseURL(String(config.url || ""));
    const scheme = record ? record.scheme : "";
    if (scheme !== "http" && scheme !== "https" && scheme !== "data") throw new Error(`a synchronous request to a ${scheme || "non-web"}: URL is not allowed`);
    authorizedOrigin = URL.parse(String(config.url))?.origin;
    xhr.addEventListener("loadend", done, false);
    xhr.send(xhrImpl._body);
  } catch (error) {
    xhrImpl._error = String((error && error.message) || error);
    done();
  }
});
