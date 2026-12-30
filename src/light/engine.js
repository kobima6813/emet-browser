"use strict";
/*
 * Light engine: a browser tab without Chromium.
 *   V8 (Node)  +  jsdom (DOM, CSS cascade, XHR, cookies)  +  undici/OpenSSL (HTTP, TLS)
 * plus what jsdom leaves out and an agent needs: navigation, form submission, ES modules, fetch(),
 * virtual-time quiescence, and a fidelity audit that says when this engine is NOT good enough for a page.
 */
const http = require("node:http");
const vm = require("node:vm");
const { performance } = require("node:perf_hooks");
const patches = require("./patches");
const { jsdom, lib, dep, whatwgURL, setHooks, eventsHelper } = patches;
const { JSDOM, VirtualConsole, CookieJar } = jsdom;
const undici = dep("undici");
const { JSDOMDispatcher } = lib("browser/resources/jsdom-dispatcher.js");
const reportException = lib("living/helpers/runtime-script-errors.js");
const { Scheduler } = require("./scheduler");
const { redirectCookies } = require("./redirect-cookies");
const { ModuleLoader } = require("./modules");
const polyfills = require("./page-polyfills");
const agentLib = require("../inpage/agent");
// Compile the two immutable library programs once. Each invocation still
// creates fresh functions and state in the new window's own VM context.
const polyfillScript = new vm.Script(polyfills.source, { filename: "emet:page-polyfills" });
const agentScript = new vm.Script(agentLib.source, { filename: "emet:agent" });
const readerScript = new vm.Script(require("../inpage/readback").source, { filename: "emet:readback" });
const jsonResponse = require("../json-response");
const { telemetryEndpoint, pendingBackground, backgroundGraceMs } = require("../outcome");
const { withTimeout } = require("../timeout");
const input = require("./input");
const memory = require("./memory");

const VERSION_TOKEN = String(require("../../package.json").version || "0").split(".").slice(0, 2).join(".");
const DEFAULT_UA_SUFFIX = `Emet/${VERSION_TOKEN} (+agent-browser; light)`;
const HTML_TYPES = /^(text\/html|application\/xhtml\+xml)\b/i;
const XML_TYPES = /^(text\/xml|application\/xml|application\/[a-z0-9.+-]+\+xml|image\/svg\+xml)\b/i;
const TEXT_TYPES = /^(text\/|application\/(json|javascript|x-javascript|ld\+json|x-ndjson|x-www-form-urlencoded|[a-z0-9.+-]+\+json)\b)/i;
const DEFAULT_BLOCK = [
  // analytics / ads / session replay: never needed to read or operate a page, often slow, and a privacy cost.
  "google-analytics.com", "googletagmanager.com", "doubleclick.net", "googlesyndication.com", "googleadservices.com",
  "facebook.net/", "connect.facebook.net", "hotjar.com", "clarity.ms", "segment.io", "segment.com/analytics.js",
  "mixpanel.com", "amplitude.com", "fullstory.com", "sentry-cdn.com", "newrelic.com", "nr-data.net", "scorecardresearch.com",
  "adservice.google.", "amazon-adsystem.com", "criteo.", "taboola.com", "outbrain.com", "quantserve.com", "bat.bing.com",
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = () => new Promise((r) => setImmediate(r));

function escapeHTML(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function headerValue(headers, name) {
  const v = headers ? headers[name] : undefined;
  return Array.isArray(v) ? v.join(", ") : v === undefined ? "" : String(v);
}

// jsdom does not apply Content-Security-Policy itself. Honor an explicit
// prohibition on script elements, including the HTTP fallback directives.
// Other CSP directives require a full browser.
function disallowScripts(header) {
  return String(header || "").toLowerCase().split(",").some(value => {
    const directives = value.split(";").map(d => d.trim().split(/\s+/));
    for (const name of ["script-src-elem", "script-src", "default-src"]) {
      const rule = directives.find(parts => parts[0] === name);
      if (rule) return rule.length === 2 && rule[1] === "'none'";
    }
    return false;
  });
}

// Keep the single-chunk case zero-copy. For a stream grow one bounded buffer
// rather than holding every network allocation alive until the body ends.
function appendReply(reply, chunk, total) {
  if (!reply.length) return chunk;
  if (reply.length < total) {
    const capacity = Math.min(jsonResponse.MAX_JSON_BYTES, Math.max(1024, total, reply.length * 2));
    const next = Buffer.allocUnsafe(capacity);
    next.set(reply);
    reply = next;
  }
  reply.set(chunk, total - chunk.length);
  return reply;
}

function stripFragment(url) {
  const i = url.indexOf("#");
  return i === -1 ? url : url.slice(0, i);
}

// Page scripts run inside this process. A promise a page leaves unhandled, or an exception thrown from a callback
// the page scheduled, must be recorded as a page error — never allowed to take the host process down.
// Errors of the embedding application are NOT ours to swallow: those keep Node's normal behaviour.
const liveEngines = new Set();
// A fetch abandoned by navigation can reject on a later event-loop turn.
// Its error belongs to the discarded document, never to the new one.
const discardedFetchErrors = new WeakSet();
let handlersInstalled = false;
const OUR_ROOTS = [require("node:path").join(__dirname, "..", "..") + require("node:path").sep, patches.jsdomRoot + require("node:path").sep];
function fromPageOrEngine(err) {
  if (!(err instanceof Error)) return true; // a value from a page realm (pages may reject with anything)
  const frames = String(err.stack || "").split("\n").slice(1);
  if (!frames.length) return true;
  return frames.some(
    (f) => /\b(https?|data|blob|about|emet):\S/.test(f) || /evalmachine|node_modules[\\/](jsdom|undici|parse5|tough-cookie|whatwg-url|ws)[\\/]/.test(f) || OUR_ROOTS.some((r) => f.includes(r)),
  );
}
function installErrorHandlers() {
  if (handlersInstalled) return;
  handlersInstalled = true;
  const record = (kind, event) => {
    const handler = (err) => {
      if (discardedFetchErrors.has(err)) return;
      if (fromPageOrEngine(err)) {
        // A page's own late failure (a request of a page that is already closed is refused, a promise nobody
        // awaits is rejected) must not end the process of whoever uses the engine as a library.
        const message = String((err && err.message) || err).slice(0, 500);
        let target = null;
        for (const e of liveEngines) target = e;
        if (target) target._log("jsErrors", { page: target.page ? target.page.id : 0, message, name: (err && err.name) || "Error", where: kind, async: true });
        if (process.env.EMET_DEBUG) process.stderr.write(`[emet] ${kind}: ${(err && err.stack) || err}\n`);
        return;
      }
      // Leave non-page errors to the embedding application.
      if (process.listenerCount(event) > 1) return; // the application has its own handler
      process.stderr.write(`${(err && err.stack) || err}\n`);
      process.exit(1);
    };
    return handler;
  };
  process.on("unhandledRejection", record("unhandled promise rejection", "unhandledRejection"));
  process.on("uncaughtException", record("uncaught exception", "uncaughtException"));
}

class LightPage {
  constructor(engine, id) {
    this.engine = engine;
    this.id = id;
    this.dom = null;
    this.window = null;
    this.api = null; // in-page agent library
    this.registry = null;
    this.scheduler = new Scheduler({
      onError: (e) => this._scriptError(e, "timer"),
      onTimer: (timer, now) => this._runTimer(timer, now),
    });
    this.status = 0;
    this.requestedURL = "";
    this.method = "GET";
    this.contentType = "";
    this.rawText = false;
    this.pendingNav = null;
    this.mutationSeq = 0;
    this.modulesPending = 0;
    this.loaded = false;
    this.disposed = false;
    this.stubsUsed = new Map();
    this.probed = new Set();
    this.crossFrames = new Set(); // origins of frames that were not loaded (see the request interceptor)
    this.notImplemented = new Map();
    this.transient = [];
    this.recording = false;
  }

  get url() {
    return this.window ? this.window.location.href : this.requestedURL;
  }

  _scriptError(error, where) {
    if (this.disposed || !this.window) return;
    try {
      reportException(this.window, error, where);
    } catch {
      this.engine._log("jsErrors", { page: this.id, message: String((error && error.message) || error), where });
    }
  }

  _mutations(records, background = false) {
    if (!records.length || this.disposed) return;
    this.mutationSeq += records.length;
    if (this.recording) this.api.captureChanges(records, this.transient, background);
  }

  _runTimer(timer, now) {
    // Even when we do not advance a countdown, it may tick in real time.
    // Separate its mutations from those already queued by the action.
    if (!this.recording || timer.root > this.actionTimerMark || (!timer.period && !timer.depth)) return timer.fn(now);
    const observer = this.observer;
    this._mutations(observer.takeRecords());
    try {
      return timer.fn(now);
    } finally {
      this._mutations(observer.takeRecords(), true);
    }
  }

  netPending(maxAgeMs, since = 0, backgroundUntil = Infinity, typeahead = false) {
    let n = 0;
    const now = performance.now();
    for (const rec of this.engine.netOpen) {
      if (rec.page !== this.id || rec.upgrade || rec.seq <= since) continue;
      if (now >= backgroundUntil && pendingBackground(rec, typeahead)) continue;
      if (maxAgeMs && now - rec.t0 > maxAgeMs) continue; // long-lived request (long-poll, stream): do not wait for it
      n++;
    }
    return n;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.recording = false;
    this.disconnectObserver?.();
    this.disconnectObserver = null;
    this.observer = null;
    try {
      this.engine._saveStorage(this);
    } catch {
      /* storage not accessible (opaque origin) */
    }
    this.scheduler.dispose();
    try {
      this.closeWindow?.();
    } catch {
      /* already closed */
    }
    this.closeWindow = null;
    this.modules?.cache.clear();
    this.modules = null;
    this.docImpl = null;
    this.transient = [];
    this.pendingNav = null;
    this.api = null;
    this.registry = null;
    this.window = null;
    this.dom = null;
  }
}

class LightEngine {
  constructor(options = {}) {
    this.kind = "light";
    this.options = {
      navTimeoutMs: 30000,
      loadBudgetMs: 3000, // virtual ms a page may fast-forward through its own timers while loading
      actionBudgetMs: 2300, // same, after each action
      settleTimeoutMs: 8000, // real-time cap for one settle
      longRequestMs: 4000, // requests pending longer than this stop holding back quiescence
      maxDocumentBytes: 30 * 1024 * 1024,
      javascript: true,
      blockTrackers: true,
      dialogs: "accept",
      promptText: null,
      ...options,
    };
    this.userAgent =
      this.options.userAgent ||
      `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) jsdom/${jsdom ? require("jsdom/package.json").version : ""} ${DEFAULT_UA_SUFFIX}`;
    // options.cookieJar: a jar handed in by the caller (the read-only twin of a session, see peek())
    this.cookieJar = this.options.cookieJar || new CookieJar();
    this.storage = new Map(); // origin -> { local: [[k,v]], session: [[k,v]] }
    this.page = null;
    this.pageSeq = 0;
    this.seq = 0;
    this.logs = { net: [], console: [], jsErrors: [], dialogs: [], invalid: [], notes: [] };
    this.netOpen = new Set();
    this.redirectBodies = new Map();
    this.history = [];
    this.historyIndex = -1;
    this.closed = false;
    this.stats = { navigations: 0, requests: 0, bytes: 0, blocked: 0, virtualMs: 0 };
    installErrorHandlers();
    liveEngines.add(this);

    const agentOpts = { connect: { timeout: 15000 }, headersTimeout: 30000, bodyTimeout: 30000, keepAliveTimeout: 4000 };
    const useEnvProxy = Boolean(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy);
    this.baseDispatcher = this.options.proxy
      ? new undici.ProxyAgent({ uri: this.options.proxy, ...agentOpts })
      : useEnvProxy
        ? new undici.EnvHttpProxyAgent(agentOpts)
        : new undici.Agent(agentOpts);
    this.blockList = this.options.blockTrackers ? DEFAULT_BLOCK.concat(this.options.block || []) : this.options.block || [];
    this.interceptors = [redirectCookies, this._netInterceptor()];
    // Unlike jsdom's resource dispatcher, these dispatchers have no built-in
    // decoder. Decode once, before inspection, for documents and fetch alike.
    const decode = undici.interceptors.decompress({ preserveHeaders: true, skipErrorResponses: false });
    patches.configureSyncNetwork({ proxy: this.options.proxy || null, block: this.blockList }); // for synchronous XMLHttpRequest
    // Used for top-level document requests (pages get their own JSDOMDispatcher over the same base + interceptors).
    this.docDispatcher = new JSDOMDispatcher({
      baseDispatcher: this.baseDispatcher,
      cookieJar: this.cookieJar,
      userAgent: this.userAgent,
      userInterceptors: [...this.interceptors, decode],
    });
    // Local files are read only through this second dispatcher, and only for requests the engine itself has
    // cleared (see _request). The ordinary dispatcher, and every page's own dispatcher, refuse file: URLs.
    this.fileDispatcher = new JSDOMDispatcher({
      baseDispatcher: this.baseDispatcher,
      cookieJar: this.cookieJar,
      userAgent: this.userAgent,
      userInterceptors: [...this.interceptors, decode],
    });
    patches.allowFileFor(this.fileDispatcher, true);
  }

  /** May the current page load this file: URL as a sub-resource? Only a local document may, and only when enabled. */
  _pageMayReadFiles(page) {
    return Boolean(this.options.allowFile && page && page.window && page.window.location.protocol === "file:");
  }

  // ------------------------------------------------------------------ logging
  _log(channel, entry) {
    // A write can start during load, a wait, a failed input, or even teardown. Keep this
    // independent of per-action windows and eviction from the bounded log.
    entry.seq = ++this.seq;
    if (channel === "net" && telemetryEndpoint(entry)) entry.telemetry = true;
    if (channel === "net" && !/^(GET|HEAD|OPTIONS)$/i.test(entry.method)) {
      this.sentNonGet = true;
      this.lastWriteSeq = entry.seq;
    }
    entry.t = Math.round(performance.now());
    const arr = this.logs[channel];
    arr.push(entry);
    if (arr.length > 2000) arr.splice(0, arr.length - 2000);
    return entry;
  }
  mark() {
    return this.seq;
  }
  logsSince(mark) {
    const out = {};
    for (const [k, arr] of Object.entries(this.logs)) out[k] = arr.filter((e) => e.seq > mark || (k === "net" && e.endSeq > mark));
    return out;
  }

  _netInterceptor() {
    const engine = this;
    return (dispatch) => (opts, handler) => {
      const opaque = opts.opaque || {};
      const url = opaque.url || String(opts.origin || "") + String(opts.path || "");
      const element = opaque.element || null;
      const kind = opaque.emetKind || (opts.upgrade ? "websocket" : element ? String(element.localName || "resource") : "xhr");
      const page = engine.page;
      const rec = engine._log("net", {
        page: opaque.emetPage || (page ? page.id : 0),
        kind,
        method: String(opts.method || "GET").toUpperCase(),
        url,
        status: 0,
        bytes: 0,
        error: null,
        done: false,
        upgrade: Boolean(opts.upgrade),
        t0: performance.now(),
        ms: 0,
        endSeq: 0,
      });
      if (opaque.emetWrite && opaque.emetWrite !== url) rec.redirected = true;
      if (opaque.emetWrite && rec.method === "GET") rec.redirectedWrite = true;
      engine.stats.requests++;
      // The dispatcher gives us decompressed chunks before forwarding them to
      // the original consumer (including XHR). Retain only a bounded reply.
      let reply = null;
      let kept = 0; // bytes of the reply that were retained
      const finish = (error) => {
        if (rec.done) return;
        if (reply && !error) jsonResponse.inspectBody(rec, reply.subarray(0, kept));
        reply = null;
        rec.done = true;
        rec.ms = Math.round(performance.now() - rec.t0);
        rec.endSeq = ++engine.seq;
        if (error) rec.error = String((error && error.message) || error);
        engine.netOpen.delete(rec);
        engine.redirectBodies.delete(rec);
        engine.stats.bytes += rec.bytes;
      };
      let refuse = null;
      if (kind !== "document" && engine.blockList.some((p) => url.includes(p))) refuse = "blocked (tracker/ads list)";
      // A GET that upgrades to a socket can carry writes after the handshake.
      else if (engine.options.readOnly && (rec.upgrade || !/^(GET|HEAD|OPTIONS)$/i.test(rec.method))) refuse = "refused during read-only check";
      else if (engine.options.readOnly && ((kind === "document" && engine.stats.requests > 1) || /^(iframe|frame)$/.test(kind)))
        refuse = "extra navigation during read-only check";
      else if (opaque.emetSameOrigin && opts.origin !== opaque.emetSameOrigin) refuse = "a same-origin request redirected to another origin";
      else if ((kind === "iframe" || kind === "frame") && element) {
        // jsdom has no wall between a page and the frames inside it: the embedding page could read a frame
        // from another site, logged-in content included. So frames from another origin are simply not loaded
        // here; the audit reports them, and the Chromium engine (which has that wall) can be used instead.
        try {
          const doc = element._ownerDocument || element.ownerDocument;
          const parentOrigin = new URL(doc.URL).origin;
          const frameOrigin = new URL(url).origin;
          if (parentOrigin !== frameOrigin) {
            refuse = "cross-origin frame (not loaded by the light engine)";
            if (page && page.crossFrames) page.crossFrames.add(frameOrigin);
          }
        } catch {
          refuse = "frame with an unreadable address";
        }
      }
      if (refuse) {
        rec.blocked = true;
        engine.stats.blocked++;
        finish(refuse);
        queueMicrotask(() => handler.onResponseError?.(null, new Error(refuse)));
        return false;
      }
      // RFC 6761 reserves .invalid for negative answers. Some proxies just
      // close the tunnel for these names, losing the actual DNS failure.
      // Handle it here on every hop, without a separate local DNS lookup.
      const hostname = URL.parse(opts.origin)?.hostname;
      if (hostname && /(?:^|\.)invalid\.?$/i.test(hostname)) {
        const error = Object.assign(new Error("DNS lookup failed for " + hostname + " (ENOTFOUND)"), { code: "ENOTFOUND", hostname });
        finish(error);
        queueMicrotask(() => handler.onResponseError?.(null, error));
        return false;
      }
      engine.netOpen.add(rec);
      return dispatch(opts, {
        onRequestStart: (controller, context) => handler.onRequestStart?.(controller, context),
        onRequestUpgrade: (controller, statusCode, headers, socket) => {
          rec.status = statusCode;
          finish();
          return handler.onRequestUpgrade?.(controller, statusCode, headers, socket);
        },
        onResponseStart: (controller, statusCode, headers, statusMessage) => {
          rec.status = statusCode;
          rec.contentType = headerValue(headers, "content-type");
          if (jsonResponse.wantsBody(rec)) reply = Buffer.alloc(0);
          if (statusCode >= 300 && statusCode < 400 && headers.location) engine.redirectBodies.set(rec, controller);
          return handler.onResponseStart?.(controller, statusCode, headers, statusMessage);
        },
        onResponseData: (controller, chunk) => {
          rec.bytes += chunk.length;
          if (reply) {
            if (rec.bytes > jsonResponse.MAX_JSON_BYTES) {
              // A page of HTML is only looked at for a sign-in form: its top is enough, the rest is not kept.
              if (!jsonResponse.htmlReply(rec)) {
                reply = null;
                jsonResponse.unchecked(rec, "JSON response exceeds the inspection limit");
              }
            } else if (chunk.length) {
              reply = appendReply(reply, chunk, rec.bytes);
              kept = rec.bytes;
            }
          }
          return handler.onResponseData?.(controller, chunk);
        },
        onResponseEnd: (controller, trailers) => {
          finish();
          return handler.onResponseEnd?.(controller, trailers);
        },
        onResponseError: (controller, error) => {
          if (controller?.aborted || error?.name === "AbortError") rec.canceled = true;
          finish(error || "network error");
          return handler.onResponseError?.(controller, error);
        },
      });
    };
  }

  // ------------------------------------------------------------------ low-level request through jsdom's pipeline
  async _request({ url, method = "GET", headers = {}, body = null, signal, kind, opaque = {}, localFile = false }) {
    const rec = whatwgURL.parseURL(url);
    if (rec === null) throw new TypeError(`Invalid URL: ${url}`);
    const path = whatwgURL.serializePath(rec) + (rec.query ? "?" + rec.query : "");
    if (rec.scheme === "file" && !localFile) {
      this._log("net", { page: this.page ? this.page.id : 0, kind: kind || "xhr", method, url, status: 0, bytes: 0, error: "file: URL requested from a web page", blocked: true, done: true, upgrade: false, ms: 0, endSeq: this.seq });
      this.stats.blocked++;
      throw new TypeError("file: URLs cannot be loaded from this page");
    }
    const res = await (rec.scheme === "file" ? this.fileDispatcher : this.docDispatcher).request({
      origin: whatwgURL.serializeURLOrigin(rec),
      path,
      method,
      headers,
      body: body === null || body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(body),
      signal,
      opaque: { element: null, url, emetKind: kind, ...opaque },
    });
    const bytes = await res.body.bytes();
    const finalURL = res.context && res.context.finalURL ? whatwgURL.serializeURL(res.context.finalURL) : url;
    return { status: res.statusCode, headers: res.headers, body: bytes, url: finalURL };
  }

  // page-initiated fetch()
  _hostFetch(page, req) {
    const ac = new AbortController();
    const promise = (async () => {
      const docOrigin = page.window.location.origin;
      const target = whatwgURL.parseURL(req.url);
      if (target === null) throw new TypeError("Invalid URL");
      const targetOrigin = whatwgURL.serializeURLOrigin(target);
      const local = target.scheme === "data" || target.scheme === "about";
      let cross = !local && docOrigin !== targetOrigin;
      const mode = req.mode || "cors";
      const method = String(req.method || "GET").toUpperCase();
      if (cross && mode === "same-origin") throw new TypeError("request mode is same-origin but the URL is on another origin");
      if (cross && mode === "no-cors" && method !== "GET" && method !== "HEAD" && method !== "POST") throw new TypeError("no-cors mode allows only GET, HEAD and POST");
      const headers = {};
      const allowedHeaders = req.headers.filter(([k]) => !/^cookie2?$/i.test(k));
      for (const [k, v] of allowedHeaders) headers[k] = v;
      const has = (n) => Object.keys(headers).some((k) => k.toLowerCase() === n);
      if (!has("accept")) headers.Accept = "*/*";
      if (!has("referer")) headers.Referer = stripFragment(req.referrer || page.url);
      if (cross || (method !== "GET" && method !== "HEAD")) headers.Origin = docOrigin;
      // The same rules a browser applies (https://fetch.spec.whatwg.org/#http-cors-protocol):
      //   another origin   -> cookies only with credentials:"include"; the answer is readable only if the server
      //                       allows this origin (and, with credentials, says so explicitly);
      //   not a "simple" request -> ask first (preflight), so nothing state-changing is sent without consent.
      const credentialed = req.credentials === "include";
      // An initially same-origin fetch can cross origins on a later hop.
      const opaque = { emetPage: page.id, origin: docOrigin, withCredentials: credentialed, emetOmitCookies: req.credentials === "omit" };
      if (mode === "same-origin" && !local) opaque.emetSameOrigin = docOrigin;
      if (cross && mode !== "no-cors") {
        const unsafe = allowedHeaders.filter(([k, v]) => !corsSafeHeader(k, v)).map(([k]) => k.toLowerCase());
        if ((method !== "GET" && method !== "HEAD" && method !== "POST") || unsafe.length) opaque.preflight = { unsafeHeaders: unsafe };
      }
      const opaqueAnswer = { status: 0, statusText: "", headers: [], url: "", redirected: false, body: new Uint8Array(0), type: "opaque" };
      let res;
      try {
        // Like jsdom's native XHR, abort page requests when the document is
        // destroyed. A stalled stream must not retain the old VM and DOM.
        const signal = AbortSignal.any([ac.signal, page.docImpl._fetchSignal]);
        res = await this._request({ url: req.url, method, headers, body: req.body, signal, kind: "fetch", opaque, localFile: this._pageMayReadFiles(page) });
      } catch (e) {
        // no-cors: the request was sent, the page just may not look at the answer
        if (mode === "no-cors" && /Cross origin|Credentials forbidden/i.test(String(e && e.message))) return opaqueAnswer;
        throw e;
      }
      if (!local && res.url !== req.url && new URL(res.url).origin !== docOrigin) cross = true;
      if (cross && mode === "no-cors") return opaqueAnswer;
      if (cross && credentialed && String(headerValue(res.headers, "access-control-allow-origin") || "").trim() === "*") {
        throw new TypeError(`Cross origin ${docOrigin} forbidden: a wildcard is not enough for a request with credentials`);
      }
      // another origin's answer shows only the safelisted headers plus those the server exposes
      let visible = null;
      if (cross) {
        const exposed = String(headerValue(res.headers, "access-control-expose-headers") || "").toLowerCase().split(",").map((x) => x.trim());
        visible = (k) => CORS_SAFE_RESPONSE.has(k) || (exposed.includes("*") && !credentialed) || exposed.includes(k);
      }
      const pairs = [];
      for (const [k, v] of Object.entries(res.headers)) {
        const name = k.toLowerCase();
        if (name === "set-cookie" || name === "set-cookie2") continue;
        if (visible && !visible(name)) continue;
        for (const one of Array.isArray(v) ? v : [v]) pairs.push([k, String(one)]);
      }
      return {
        status: res.status,
        statusText: http.STATUS_CODES[res.status] || "",
        headers: pairs,
        url: stripFragment(res.url),
        redirected: stripFragment(res.url) !== stripFragment(req.url),
        body: res.body,
        type: cross ? "cors" : "basic",
      };
    })();
    promise.catch(() => {});
    return { promise, abort: () => ac.abort() };
  }

  // ------------------------------------------------------------------ storage carried across documents
  _saveStorage(page) {
    const w = page.window;
    if (!w) return;
    const origin = w.location.origin;
    if (!origin || origin === "null") return;
    const dump = (s) => {
      const out = [];
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        out.push([k, s.getItem(k)]);
      }
      return out;
    };
    this.storage.set(origin, { local: dump(w.localStorage), session: dump(w.sessionStorage) });
  }
  _seedStorage(window) {
    try {
      const saved = this.storage.get(window.location.origin);
      if (!saved) return;
      for (const [k, v] of saved.local) window.localStorage.setItem(k, v);
      for (const [k, v] of saved.session) window.sessionStorage.setItem(k, v);
    } catch {
      /* opaque origin */
    }
  }

  // ------------------------------------------------------------------ document creation
  _beforeParse(page, window) {
    page.window = window;
    // Capture the original teardown before a page can replace window.close.
    page.closeWindow = window.close.bind(window);
    const engine = this;
    if (window._settings && window._settings.dispatcher) {
      patches.allowFileFor(window._settings.dispatcher, this._pageMayReadFiles(page), {
        onFileRefused: (u) => {
          engine._log("net", { page: page.id, kind: "resource", method: "GET", url: u, status: 0, bytes: 0, error: "file: URL requested from a web page", blocked: true, done: true, upgrade: false, ms: 0, endSeq: engine.seq });
          engine.stats.blocked++;
        },
      });
    }
    const modules =
      this.options.javascript && patches.modulesSupported
        ? new ModuleLoader({
            window,
            context: window,
            fetch: async (url, referrer) => {
              const res = await engine._request({
                url,
                headers: { Referer: stripFragment(referrer || page.url), Accept: "*/*" },
                signal: page.docImpl._fetchSignal,
                kind: "module",
                opaque: { emetPage: page.id },
                localFile: engine._pageMayReadFiles(page),
              });
              return { status: res.status, body: res.body, url: res.url, contentType: headerValue(res.headers, "content-type") };
            },
            onError: (err, where) => page._scriptError(err, where),
            onPending: (n) => {
              page.modulesPending += n;
            },
          })
        : null;
    page.modules = modules;
    setHooks(window, {
      blocksScriptElements: page.blocksScriptElements,
      onSkippedFrame: () => { page.skippedFrame = true; },
      onNavigate: (req) => {
        if (page.disposed) return;
        if (req.external) {
          engine._log("notes", { page: page.id, type: "external-protocol", text: req.url });
          return;
        }
        req.referrer = stripFragment(page.url);
        page.pendingNav = req;
      },
      modules,
      // synchronous XMLHttpRequest: same block list, same log as every other request (see patches.js)
      onSyncXHR: ({ method, url }) => {
        if (engine.options.readOnly && !/^(GET|HEAD|OPTIONS)$/.test(method))
          return { refuse: "read-only verifier" };
        if (engine.blockList.some((p) => url.includes(p))) return { refuse: "blocked (tracker/ads list)" };
        const rec = engine._log("net", { page: page.id, kind: "xhr", sync: true, method, url, status: 0, bytes: 0, error: null, done: false, upgrade: false, t0: performance.now(), ms: 0, endSeq: 0 });
        engine.stats.requests++;
        return {
          done: (status, error, contentType, bytes) => {
            rec.status = status;
            rec.error = error;
            rec.contentType = contentType;
            rec.bytes = bytes?.byteLength || 0;
            engine.stats.bytes += rec.bytes;
            if (!error && jsonResponse.wantsBody(rec)) jsonResponse.inspectBody(rec, bytes);
            rec.done = true;
            rec.ms = Math.round(performance.now() - rec.t0);
            rec.endSeq = engine.seq;
          },
        };
      },
      onSyncXHRUnavailable: () => {
        page.syncUnavailable = true; // the page needed a synchronous request and could not have it: fidelity is suspect
      },
      onSyncXHRRefused: ({ method, url }, reason) => {
        engine._log("net", { page: page.id, kind: "xhr", sync: true, method, url, status: 0, bytes: 0, error: reason, blocked: true, done: true, upgrade: false, ms: 0, endSeq: engine.seq });
        engine.stats.blocked++;
      },
      onNotImplemented: (what) => {
        page.notImplemented.set(what, (page.notImplemented.get(what) || 0) + 1);
      },
    });

    const docImpl = patches.idl.implForWrapper(window.document);
    page.docImpl = docImpl;
    const host = {
      stubsUsed: page.stubsUsed,
      domVersion: () => docImpl._version,
      timeOffset: () => page.scheduler.offset,
      timerAdd: (fn, delay, repeat, kind) => {
        // A clock that has just rendered its initial reading already has
        // something to show. Its recurring refresh should not consume a
        // second of the page's time merely to get through the first settle.
        let ticker = false;
        if (repeat && page.observer && page.api) {
          const records = page.observer.takeRecords();
          ticker = Boolean(records.length && page.api.clockInitialized(records.at(-1)));
          page._mutations(records);
        }
        return page.scheduler.add(fn, delay, { repeat, kind, ticker });
      },
      timerClear: (id) => page.scheduler.clear(id),
      fetch: (req) => engine._hostFetch(page, req),
      fetchFailure: (error) => {
        if (page.disposed) discardedFetchErrors.add(error);
        return error;
      },
      dialog: (kind, message, dflt) => {
        const dialogs = engine.options.dialogs;
        let result;
        if (kind === "alert") result = undefined;
        else if (kind === "confirm") result = dialogs !== "dismiss";
        else result = dialogs === "dismiss" ? null : engine.options.promptText !== null ? engine.options.promptText : dflt;
        engine._log("dialogs", { page: page.id, kind, message: String(message).slice(0, 2000), response: result === undefined ? null : result });
        return result;
      },
      open: (url, target) => {
        if (page.disposed) return;
        engine._log("notes", { page: page.id, type: "window.open", text: url });
        if (/^https?:/i.test(url)) page.pendingNav = { url, method: "GET", source: "window.open", newTab: true, referrer: stripFragment(page.url) };
      },
      note: (type, text) => engine._log("notes", { page: page.id, type, text: String(text).slice(0, 500) }),
      stub: (name) => page.stubsUsed.set(name, (page.stubsUsed.get(name) || 0) + 1),
      probe: (name) => page.probed.add(name),
      subtle: (method, args) => {
        const subtle = globalThis.crypto && globalThis.crypto.subtle;
        if (!subtle || typeof subtle[method] !== "function") return Promise.reject(new Error("not supported"));
        return subtle[method](...args);
      },
      globals: {
        ReadableStream: globalThis.ReadableStream,
        WritableStream: globalThis.WritableStream,
        TransformStream: globalThis.TransformStream,
        TextEncoderStream: globalThis.TextEncoderStream,
        TextDecoderStream: globalThis.TextDecoderStream,
        CompressionStream: globalThis.CompressionStream,
        DecompressionStream: globalThis.DecompressionStream,
        ByteLengthQueuingStrategy: globalThis.ByteLengthQueuingStrategy,
        CountQueuingStrategy: globalThis.CountQueuingStrategy,
      },
    };
    page.registry = polyfillScript.runInContext(window)(window, host);
    this._seedStorage(window);

    // DOM change bookkeeping (drives quiescence detection and "what did this action change?")
    const mo = new window.MutationObserver((records) => page._mutations(records));
    page.observer = mo;
    page.disconnectObserver = mo.disconnect.bind(mo);
    const observe = (root) => mo.observe(root, { subtree: true, childList: true, attributes: true, characterData: true, characterDataOldValue: true });
    observe(window.document);
    page.registry.observeShadow = observe;
    window.addEventListener(
      "invalid",
      (e) => {
        const el = e.target;
        engine._log("invalid", {
          page: page.id,
          name: (el && (el.getAttribute("name") || el.id)) || "",
          message: page.api ? page.api.validationMessage(el) : (el && el.validationMessage) || "invalid value",
          label: page.api ? page.api.nameOf(el) : "",
        });
      },
      true,
    );
    window.document.addEventListener("DOMContentLoaded", () => {
      page.domReady = true;
      page.registry?.nameForms?.();
    });
    window.addEventListener("load", () => {
      page.loaded = true;
    });

    page.api = agentScript.runInContext(window)(window, {
      layout: false,
      registry: page.registry,
    });
    if (this.options.readOnly) page.api.watchPersistence(readerScript.runInContext(window));
  }

  _virtualConsole(page) {
    const vc = new VirtualConsole();
    const engine = this;
    for (const level of ["error", "warn", "info", "log", "debug"]) {
      vc.on(level, (...args) => {
        if (level === "debug") return;
        let text;
        try {
          text = args.map((a) => (typeof a === "string" ? a : a && a.stack ? String(a.stack).split("\n")[0] : safeString(a))).join(" ");
        } catch {
          text = "[unprintable]";
        }
        engine._log("console", { page: page.id, level, text: text.slice(0, 500) });
      });
    }
    vc.on("jsdomError", (err) => {
      const type = err.type || "error";
      if (type === "unhandled-exception") {
        const cause = err.cause || err;
        engine._log("jsErrors", {
          page: page.id,
          message: String((cause && cause.message) || err.message || cause).slice(0, 500),
          name: (cause && cause.name) || "Error",
          where: firstFrame(cause),
        });
      } else if (type === "resource-loading") {
        engine._log("notes", { page: page.id, type: "resource-failed", text: `${err.url || ""} ${(err.cause && err.cause.message) || err.message || ""}`.trim().slice(0, 300) });
      } else if (type === "not-implemented") {
        page.notImplemented.set(err.message, (page.notImplemented.get(err.message) || 0) + 1);
      } else if (type === "css-parsing") {
        page.cssErrors = (page.cssErrors || 0) + 1;
      } else {
        engine._log("notes", { page: page.id, type: "jsdom-" + type, text: String(err.message).slice(0, 300) });
      }
    });
    return vc;
  }

  /** Fetch a document and, when it is renderable, make it the current page. */
  async _loadDocument(req, timeoutMs = this.options.navTimeoutMs) {
    const t0 = performance.now();
    const out = { url: req.url, method: req.method || "GET", status: 0, ok: false, error: null, download: null, redirected: false, ms: 0 };
    let res;
    const pageInitiated = Boolean(req.source && req.source !== "goto" && req.source !== "reload" && !req.historyNav);
    if (req.blob || /^blob:/i.test(req.url)) {
      // data the page built in memory and offered through a link: a download, the page stays
      const blob = this.page && this.page.registry && this.page.registry.blobs ? this.page.registry.blobs.get(req.url) : null;
      if (!blob) {
        out.error = { code: "invalid_url", message: "unknown blob: URL" };
      } else {
        out.ok = true;
        out.download = { url: req.url, contentType: blob.type || "application/octet-stream", bytes: blob.size, filename: req.downloadName || blob.name || "download" };
      }
      out.ms = Math.round(performance.now() - t0);
      return out;
    }
    if (/^data:/i.test(req.url) && pageInitiated && req.source !== "download-link") {
      // browsers refuse to open a data: URL in the tab when a page asks for it
      out.error = { code: "blocked_navigation", message: "the page tried to open a data: URL in the tab; browsers block this" };
      out.ms = Math.round(performance.now() - t0);
      return out;
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error(`navigation timeout after ${timeoutMs}ms`)), timeoutMs);
    try {
      const headers = { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" };
      if (req.referrer) headers.Referer = req.referrer;
      if (req.contentType) headers["Content-Type"] = req.contentType;
      if (req.method === "POST") {
        try {
          headers.Origin = new URL(req.referrer || req.url).origin;
        } catch {
          /* no origin */
        }
      }
      const scheme = req.url.slice(0, req.url.indexOf(":")).toLowerCase();
      if (scheme === "about") res = { status: 200, headers: { "content-type": "text/html" }, body: new Uint8Array(0), url: req.url };
      else if (scheme === "file" && !this.options.allowFile) throw new Error("file: URLs are disabled (pass allowFile to enable)");
      else if (scheme === "file" && !(!req.source || req.source === "goto" || req.source === "reload" || req.historyNav || this._pageMayReadFiles(this.page))) {
        // like a browser: a page from the network cannot send the tab to a local file
        throw new Error("a web page tried to open a local file; refused");
      } else res = await this._request({ url: req.url, method: req.method || "GET", headers, body: req.body || null, signal: ac.signal, kind: "document", localFile: scheme === "file" });
    } catch (e) {
      out.error = classifyNetError(ac.signal.aborted ? ac.signal.reason || e : e);
      out.ms = Math.round(performance.now() - t0);
      return out;
    } finally {
      clearTimeout(timer);
    }
    out.status = res.status;
    out.url = res.url;
    out.redirected = stripFragment(res.url) !== stripFragment(req.url);
    const ctype = headerValue(res.headers, "content-type") || "text/html";
    const disposition = headerValue(res.headers, "content-disposition");
    out.contentType = ctype;
    out.bytes = res.body.byteLength;

    const isHTML = HTML_TYPES.test(ctype);
    const isXML = !isHTML && XML_TYPES.test(ctype);
    const isText = !isHTML && !isXML && TEXT_TYPES.test(ctype);
    if (/^\s*attachment/i.test(disposition) || req.source === "download-link" || (!isHTML && !isXML && !isText) || res.status === 204 || res.status === 205) {
      if (res.status === 204 || res.status === 205) {
        out.ok = true;
        out.noContent = true;
      } else {
        const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
        const fromURL = /^data:/i.test(res.url) ? "download" : res.url.split("/").pop().split("?")[0];
        let named = "";
        try {
          named = m ? decodeURIComponent(m[1]) : "";
        } catch {
          named = m ? m[1] : "";
        }
        out.download = { url: res.url.slice(0, 2000), contentType: ctype, bytes: res.body.byteLength, filename: named || req.downloadName || fromURL };
        out.ok = res.status >= 200 && res.status < 400;
      }
      out.ms = Math.round(performance.now() - t0);
      return out; // the current page stays, exactly like a browser
    }
    if (res.body.byteLength > this.options.maxDocumentBytes) {
      out.error = { code: "document_too_large", message: `document is ${res.body.byteLength} bytes` };
      out.ms = Math.round(performance.now() - t0);
      return out;
    }

    // Commit: the old page goes away now.
    if (this.page) this.page.dispose();
    this.stats.navigations++;

    let source = Buffer.from(res.body.buffer, res.body.byteOffset, res.body.byteLength);
    let contentType = ctype;
    // When the document supplies no encoding, prefer valid UTF-8 to
    // jsdom's legacy single-byte default. Explicit declarations and BOMs win.
    if (!isText && /^text\/html\b/i.test(ctype) && !/charset\s*=/i.test(ctype) &&
        !/<meta\b[^>]*charset\s*=/i.test(source.subarray(0, 1024).toString("latin1")) &&
        require("node:buffer").isUtf8(source)) contentType = ctype + "; charset=utf-8";
    if (isText) {
      const text = source.toString("utf8");
      source = `<!doctype html><html><head><meta charset="utf-8"><title></title></head><body><pre>${escapeHTML(text)}</pre></body></html>`;
      contentType = "text/html; charset=utf-8";
    }
    // After POST -> 303 -> GET the displayed document is a GET editor.
    // Keep a direct POST classified as such, even at the same address.
    if (req.method === "POST") {
      const last = this.logs.net.findLast(n => n.kind === "document");
      if (last?.method === "GET" && stripFragment(last.url) === stripFragment(res.url)) out.method = "GET";
    }
    const make = (ct) => {
      const page = new LightPage(this, ++this.pageSeq);
      page.status = res.status;
      page.requestedURL = res.url;
      page.blocksScriptElements = disallowScripts(headerValue(res.headers, "content-security-policy"));
      page.method = out.method;
      page.contentType = ctype;
      page.rawText = isText;
      this.page = page;
      page.dom = new JSDOM(source, {
        url: res.url,
        referrer: req.referrer && /^https?:/i.test(req.referrer) ? req.referrer : undefined,
        contentType: ct,
        runScripts: this.options.javascript && !page.rawText ? "dangerously" : "outside-only",
        resources: { userAgent: this.userAgent, dispatcher: this.baseDispatcher, interceptors: [...this.interceptors, patches.decodeHttpErrors] },
        pretendToBeVisual: true,
        cookieJar: this.cookieJar,
        virtualConsole: this._virtualConsole(page),
        storageQuota: 10 * 1024 * 1024,
        beforeParse: (window) => this._beforeParse(page, window),
      });
      if (page.window.document.readyState === "complete") page.loaded = true;
    };
    try {
      make(contentType);
    } catch (e) {
      // Malformed XML can fail after beforeParse installed a complete
      // window. Retire that realm and its scheduler before the HTML retry.
      this.page.dispose();
      try {
        make("text/html");
      } catch (e2) {
        this.page.dispose();
        this.page = null;
        out.error = { code: "parse_failed", message: String(e2.message || e2) };
        out.ms = Math.round(performance.now() - t0);
        return out;
      }
    }
    out.ok = true;
    out.committed = true;
    out.ms = Math.round(performance.now() - t0);
    return out;
  }

  /** Navigate (follows HTTP, script and meta-refresh redirects). */
  async navigate(req, { timeoutMs = Infinity } = {}) {
    const chain = [];
    let current = { method: "GET", ...req };
    let last = null;
    const t0 = performance.now();
    for (let hop = 0; hop < 12; hop++) {
      const netMark = this.seq;
      const remaining = () => Math.max(0, timeoutMs - (performance.now() - t0));
      last = await this._loadDocument(current, Math.min(this.options.navTimeoutMs, remaining()));
      // HTTP redirects on the way to this document (the request log has one entry per hop)
      for (const n of this.logs.net) {
        if (n.seq > netMark && n.kind === "document" && n.status >= 300 && n.status < 400 && stripFragment(n.url) !== stripFragment(last.url)) chain.push({ url: n.url, status: n.status, via: "redirect" });
      }
      chain.push({ url: last.url, status: last.status, via: current.source || "goto" });
      if (!last.committed) break;
      const settle = await this.settle({ budgetMs: this.options.loadBudgetMs, load: true, timeoutMs: Math.min(this.options.settleTimeoutMs, remaining()) });
      last.settle = settle;
      const page = this.page;
      if (page.pendingNav) {
        current = page.pendingNav;
        page.pendingNav = null;
        continue;
      }
      const refresh = page.api ? page.api.metaRefresh() : null;
      if (refresh && refresh.seconds <= 5 && refresh.url && stripFragment(refresh.url) !== stripFragment(page.url)) {
        current = { url: refresh.url, method: "GET", source: "meta-refresh", referrer: stripFragment(page.url) };
        continue;
      }
      break;
    }
    if (last.committed) {
      // history: replace forward entries
      if (!req.historyNav) {
        this.history.splice(this.historyIndex + 1);
        this.history.push({ url: this.page.url, method: last.method });
        this.historyIndex = this.history.length - 1;
      }
    }
    if (last.committed) memory.pageClosed(); // the previous page is garbage now: keep long sessions bounded
    return {
      ok: Boolean(last.ok),
      committed: Boolean(last.committed),
      url: last.committed ? this.page.url : last.url,
      status: last.status,
      error: last.error,
      download: last.download,
      noContent: Boolean(last.noContent),
      chain,
      newTab: Boolean(req.newTab),
      source: req.source || "goto",
      settle: last.settle || null,
      ms: Math.round(performance.now() - t0),
    };
  }

  /** If the page asked to navigate (link, form, location.href, window.open), do it now. */
  async followPendingNavigation(options) {
    const page = this.page;
    if (!page || !page.pendingNav) return null;
    const req = page.pendingNav;
    page.pendingNav = null;
    return this.navigate(req, options);
  }

  // ------------------------------------------------------------------ quiescence
  /**
   * Wait until the page has nothing left to do: no network in flight, no module graph loading, no timers due
   * inside the virtual budget, and no DOM changes. Timers are fast-forwarded, never slept through.
   */
  async settle({ budgetMs = this.options.actionBudgetMs, timeoutMs = this.options.settleTimeoutMs, load = false, since = 0, typeahead = false, controlReady, includePrior = false } = {}) {
    const page = this.page;
    const t0 = performance.now();
    const info = { settled: false, reason: "", realMs: 0, virtualMs: 0, timersRun: 0 };
    if (!page || page.disposed) return { ...info, settled: true, reason: "no-page" };
    const sched = page.scheduler;
    // Use the same root boundary for quiescence as for the control probe.
    // Pre-existing timers still run in real time and during explicit waits.
    // They cannot spend another action budget on every unrelated click.
    const timerMark = page.recording && !includePrior ? page.actionTimerMark : 0;
    let budget = budgetMs;
    const repeatUntil = sched.now() + budgetMs;
    const backgroundUntil = since ? t0 + backgroundGraceMs(timeoutMs) : Infinity;
    let quietRounds = 0;
    let lastSeq = page.mutationSeq;
    let busyRounds = 0;
    for (;;) {
      if (page.disposed) {
        info.reason = "page-gone";
        break;
      }
      if (performance.now() - t0 > timeoutMs) {
        info.reason = "timeout";
        info.pending = { network: page.netPending(null, since), modules: page.modulesPending, timers: sched.pendingSummary(), loaded: page.loaded };
        break;
      }
      await tick();
      if (page.disposed) continue;
      const ran = sched.runDue();
      info.timersRun += ran;
      if (page.pendingNav) {
        info.settled = true;
        info.reason = "navigation";
        break;
      }
      const net = page.netPending(this.options.longRequestMs, since, backgroundUntil, typeahead);
      // The main response was fully read before creating the DOM. A deferred
      // asset can still hold DOMContentLoaded while a launcher already works.
      // Old timer chains keep running, but only new ones can delay the local
      // proof. Count real time as well as virtual time for repeated ticks so a
      // pending ad cannot keep moving their observation window forward.
      if (controlReady && performance.now() >= backgroundUntil && page.dom && !page.modulesPending) {
        const due = sched.nextRelevantDue(timerMark, repeatUntil, !includePrior);
        if (due === null || due - sched.now() > budget) {
          const control = await controlReady();
          if (control) {
            info.reason = "control-ready";
            info.control = control;
            break;
          }
        }
      }
      const busy = net > 0 || page.modulesPending > 0 || (load && !page.loaded && performance.now() - t0 < Math.min(timeoutMs, 6000));
      const mutated = page.mutationSeq !== lastSeq;
      lastSeq = page.mutationSeq;
      if (busy) {
        quietRounds = 0;
        // jsdom queues DOMContentLoaded and load via setImmediate. Let the
        // first few turns drain before polling longer-lived work.
        if (++busyRounds > 3) await sleep(1);
        continue;
      }
      busyRounds = 0;
      if (ran > 0 || mutated) {
        quietRounds = 0;
        continue;
      }
      const due = sched.nextRelevantDue(timerMark, repeatUntil, !includePrior);
      if (due !== null) {
        const wait = due - sched.now();
        if (wait <= 0) continue;
        if (wait <= budget) {
          budget -= wait;
          info.virtualMs += wait;
          sched.advance(wait); // jump the virtual clock to the next timer instead of sleeping
          quietRounds = 0;
          continue;
        }
      }
      // History traversal, links and redirects can enqueue further tasks.
      // Require consecutive quiet event-loop turns, without a fixed sleep.
      if (++quietRounds < 3) continue;
      info.settled = true;
      info.reason = "quiet";
      break;
    }
    info.realMs = Math.round(performance.now() - t0);
    info.virtualMs = Math.round(info.virtualMs);
    this.stats.virtualMs += info.virtualMs;
    return info;
  }

  /**
   * Let the next piece of work that the page has scheduled run, if it is due inside budgetMs of (virtual) time: the
   * clock is moved to the next timer, never past it, so the caller can look at the page before the one after that.
   * Requests in flight are awaited. { ran: false } when nothing is pending inside the budget.
   */
  async continuePending({ budgetMs = 1500, since = 0 } = {}) {
    const page = this.page;
    if (!page || page.disposed) return { ran: false };
    const sched = page.scheduler;
    const due = sched.nextRelevantDue();
    const net = page.netPending(this.options.longRequestMs, since, since ? 0 : Infinity) + page.modulesPending;
    const wait = due === null ? null : Math.max(0, due - sched.now());
    if (!net && (wait === null || wait > budgetMs)) return { ran: false };
    const step = net ? 0 : Math.max(wait, 1);
    // If the timer starts a request, its virtual delay and the request's real
    // duration share this budget. Do not grant another full wait at the timer.
    const timeoutMs = Math.min(this.options.settleTimeoutMs, Math.max(0, budgetMs - step));
    const settle = await this.settle({ budgetMs: step, timeoutMs, since, includePrior: true });
    return { ran: true, used_ms: Math.max(settle.virtualMs + settle.realMs, 1), settle };
  }

  /** Wait for an in-page condition; virtual time first, then real time for network-bound waits. */
  async waitFor(check, { timeoutMs = 10000 } = {}) {
    const t0 = performance.now();
    let virtualLeft = timeoutMs;
    let seenPage = null;
    let seenSeq = -1;
    let seenURL = "";
    for (;;) {
      const page = this.page;
      if (!page || page.disposed) return { ok: false, reason: "no-page", ms: Math.round(performance.now() - t0) };
      if (page.pendingNav) await this.followPendingNavigation();
      let r = false;
      const cur = this.page;
      if (cur !== seenPage || cur.mutationSeq !== seenSeq || cur.url !== seenURL) {
        // re-evaluate only when the page actually changed since the last check
        seenPage = cur;
        seenSeq = cur.mutationSeq;
        seenURL = cur.url;
        try {
          r = check(cur);
        } catch (e) {
          r = false;
        }
      }
      if (r) return { ok: true, ms: Math.round(performance.now() - t0), value: r };
      const real = performance.now() - t0;
      if (real > timeoutMs) return { ok: false, reason: "timeout", ms: Math.round(real) };
      const p = this.page;
      const sched = p.scheduler;
      await tick();
      if (p.disposed) continue;
      if (sched.runDue() > 0) continue;
      const net = p.netPending(this.options.longRequestMs);
      const due = sched.nextRelevantDue();
      if (net === 0 && p.modulesPending === 0 && due !== null) {
        const wait = due - sched.now();
        if (wait > 0 && wait <= virtualLeft) {
          virtualLeft -= wait;
          sched.advance(wait);
          this.stats.virtualMs += wait;
          continue;
        }
      }
      if (net === 0 && p.modulesPending === 0 && (due === null || due - sched.now() > virtualLeft)) {
        // Nothing the page is waiting for can make the condition true within the timeout.
        await sleep(3);
        if (this.page === p && p.netPending() === 0 && p.modulesPending === 0 && !p.pendingNav && sched.runDue() === 0) {
          let again = false;
          try {
            again = check(p);
          } catch {
            again = false;
          }
          if (again) return { ok: true, ms: Math.round(performance.now() - t0), value: again };
          return { ok: false, reason: "page-idle", ms: Math.round(performance.now() - t0) };
        }
        continue;
      }
      await sleep(2);
    }
  }

  /** Wait for a serializable condition (text / target present or gone, URL). */
  waitCondition(cond, opts) {
    const c = cond || {};
    return this.waitFor((page) => {
      const api = page.api;
      if (!api) return false;
      if (c.text !== undefined && !api.hasText(c.text, c.exact)) return false;
      if (c.text_gone !== undefined && api.hasText(c.text_gone)) return false;
      if (c.target !== undefined) {
        const r = api.resolve(c.target);
        if (!r.ok || r.hidden) return false;
      }
      if (c.target_gone !== undefined) {
        const r = api.resolve(c.target_gone);
        if (r.ok && !r.hidden) return false;
      }
      if (c.url_contains !== undefined && !page.url.includes(c.url_contains)) return false;
      if (c.url_matches !== undefined && !new RegExp(c.url_matches).test(page.url)) return false;
      return true;
    }, opts);
  }

  /** Advance page time by `ms` (timers run; costs real time only while the network is busy). */
  async advance(ms) {
    const page = this.page;
    if (!page) return { virtualMs: 0 };
    const sched = page.scheduler;
    const target = sched.now() + ms;
    const t0 = performance.now();
    let iterations = 0;
    while (sched.now() < target && iterations++ < 20000 && !page.disposed) {
      await tick();
      sched.runDue();
      if (page.netPending(this.options.longRequestMs) > 0 || page.modulesPending > 0) {
        await sleep(1);
        continue;
      }
      const due = sched.nextRelevantDue();
      const next = due === null ? target : Math.min(due, target);
      if (next > sched.now()) sched.advance(next - sched.now());
      sched.runDue();
      if (performance.now() - t0 > 15000) break;
    }
    this.stats.virtualMs += ms;
    return { virtualMs: ms, realMs: Math.round(performance.now() - t0) };
  }

  // ------------------------------------------------------------------ in-page calls and input
  call(name, ...args) {
    const page = this.page;
    if (!page || !page.api) throw new Error("no page");
    const result = page.api[name](...args);
    // An extraction is often kept across navigations. A page-realm object
    // would otherwise hold its entire window alive through its prototype.
    return name === "extract" ? structuredClone(result) : result;
  }
  has(name) {
    return Boolean(this.page && this.page.api && typeof this.page.api[name] === "function");
  }

  startRecording() {
    if (!this.page) return;
    this.page.recording = true;
    this.page.actionTimerMark = this.page.scheduler.seq;
    this.page.transient = [];
  }
  stopRecording() {
    if (!this.page) return [];
    this.page.recording = false;
    const entries = this.page.transient;
    this.page.transient = [];
    return this.page.api.finishChanges(entries);
  }

  /** Dispatch trusted input for an already-resolved element reference. */
  perform(kind, ref, args = {}) {
    const page = this.page;
    const el = ref === null || ref === undefined ? null : page.api.element(ref);
    if (ref !== null && ref !== undefined && !el) return { performed: false, error: "stale_reference" };
    if (kind === "focus") return { performed: true, focused: page.api.helper("focus", ref) };
    if (kind === "type") return input.typeInPage(page, ref, args);
    return input.perform(page.window, page.registry, kind, el, args);
  }

  async back() {
    const page = this.page;
    if (!page) return { ok: false, error: { code: "no_history", message: "no page" } };
    const sh = page.window._sessionHistory;
    if (sh && sh._currentIndex > 0) {
      page.window.history.back();
      const settle = await this.settle({});
      return { ok: true, committed: false, sameDocument: true, url: page.url, status: page.status, chain: [], settle };
    }
    if (this.historyIndex > 0) {
      this.historyIndex--;
      const entry = this.history[this.historyIndex];
      return this.navigate({ url: entry.url, method: "GET", source: "history-back", historyNav: true });
    }
    return { ok: false, error: { code: "no_history", message: "nothing to go back to" } };
  }
  async forward() {
    const page = this.page;
    if (page) {
      const sh = page.window._sessionHistory;
      if (sh && sh._entries && sh._currentIndex < sh._entries.length - 1) {
        page.window.history.forward();
        const settle = await this.settle({});
        return { ok: true, committed: false, sameDocument: true, url: page.url, status: page.status, chain: [], settle };
      }
    }
    if (this.historyIndex < this.history.length - 1) {
      this.historyIndex++;
      return this.navigate({ url: this.history[this.historyIndex].url, method: "GET", source: "history-forward", historyNav: true });
    }
    return { ok: false, error: { code: "no_history", message: "nothing to go forward to" } };
  }
  async reload() {
    if (!this.page) return { ok: false, error: { code: "no_page", message: "no page" } };
    return this.navigate({ url: this.page.url, method: "GET", source: "reload", historyNav: true });
  }

  // ------------------------------------------------------------------ introspection
  pageInfo() {
    const page = this.page;
    if (!page) return null;
    return {
      url: page.url,
      status: page.status,
      title: page.window.document.title || "",
      contentType: page.contentType,
      rawText: page.rawText,
      method: page.method,
    };
  }

  frameIssue() {
    const page = this.page;
    if (!page?.api || (!page.skippedFrame && !page.crossFrames.size)) return null;
    const kind = page.api.skippedFrame();
    return kind ? { code: "frame_inaccessible", message: "the light engine cannot inspect a visible " + kind + " frame on this page. Chromium is required to check its contents" } : null;
  }

  /** Why this engine may not have rendered the page faithfully. Feeds the decision to escalate to Chromium. */
  audit(content = null) {
    const page = this.page;
    if (!page) return { level: "ok", issues: [] };
    const issues = [];
    const errors = this.logs.jsErrors.filter((e) => e.page === page.id);
    const gaps = errors.filter((e) => /is not a function|is not defined|is not a constructor|Cannot read propert|undefined is not|not implemented|Unexpected token|Cannot use import/i.test(e.message));
    if (errors.length) issues.push({ kind: "script_errors", count: errors.length, sample: errors.slice(0, 3).map((e) => e.message) });
    const failedScripts = this.logs.net.filter((n) => n.page === page.id && (n.kind === "script" || n.kind === "module") && !n.blocked && (n.error || n.status >= 400));
    if (failedScripts.length) issues.push({ kind: "script_load_failed", count: failedScripts.length, sample: failedScripts.slice(0, 3).map((n) => `${n.url} → ${n.error || n.status}`) });
    if (page.modules && page.modules.stats.failed) issues.push({ kind: "module_failed", count: page.modules.stats.failed });
    if (!page.blocksScriptElements && !patches.modulesSupported && page.window.document.querySelector('script[type="module"]')) issues.push({ kind: "modules_unsupported", detail: "run node with --experimental-vm-modules" });
    if (page.probed.size) issues.push({ kind: "unsupported_api_probed", apis: [...page.probed] });
    if (page.stubsUsed.size) issues.push({ kind: "stubbed_api_used", apis: [...page.stubsUsed.keys()] });
    if (page.notImplemented.size) issues.push({ kind: "not_implemented", apis: [...page.notImplemented.keys()].slice(0, 8) });
    if (page.skippedFrame) issues.push({ kind: "sandbox_or_srcdoc_frame_not_loaded" });
    if (page.crossFrames.size) issues.push({ kind: "cross_origin_frames_not_loaded", origins: [...page.crossFrames].slice(0, 8) });
    if (page.syncUnavailable) issues.push({ kind: "sync_xhr_unavailable", detail: "synchronous requests are not available in restricted mode" });
    try {
      content ||= page.api.contentAudit();
    } catch {
      content = null;
    }
    if (content) {
      if (content.emptyRoots.length) issues.push({ kind: "empty_app_root", roots: content.emptyRoots });
      if (content.jsRequiredNotice) issues.push({ kind: "js_required_notice", text: content.jsRequiredNotice });
      if (content.loadingOnly) issues.push({ kind: "stuck_loading", text: content.loadingOnly });
    }
    let level = "ok";
    const broken =
      (content && (content.emptyRoots.length > 0 || content.loadingOnly || (content.textLength < 40 && content.scripts > 0))) ||
      issues.some((i) => i.kind === "module_failed" || i.kind === "modules_unsupported");
    const suspect = page.skippedFrame || gaps.length > 0 || failedScripts.length > 0 || page.crossFrames.size > 0 || Boolean(page.syncUnavailable) || page.stubsUsed.has("EventSource") || [...page.probed].some((p) => p === "Worker" || p === "indexedDB") || page.stubsUsed.has("canvas.getContext(webgl)") || page.stubsUsed.has("canvas.getContext(webgl2)");
    if (broken && (errors.length > 0 || failedScripts.length > 0 || issues.some((i) => /module|empty_app_root|stuck_loading/.test(i.kind)))) level = "broken";
    else if (broken || suspect) level = "suspect";
    return { level, issues, textLength: content ? content.textLength : 0 };
  }

  /**
   * A read-only second look at an address: a twin of this engine with a copy of its cookies and of its local
   * storage loads the address with GET, is read and is closed. The twin refuses every request other than
   * GET/HEAD/OPTIONS and discards its own cookies and storage on close.
   * @returns {Promise<{ ok: boolean, url: string, status: number, title: string, map: string, signals?: object, refused?: number, error?: string }>}
   */
  async peek(url, { timeoutMs = 10000, notBefore = 0, fieldsOnly = false, collections = false } = {}) {
    if (!/^https?:/i.test(String(url))) return { ok: false, url: String(url), status: 0, title: "", map: "", error: "only http(s) addresses can be looked at" };
    const deadline = performance.now() + timeoutMs;
    const state = this.exportState();
    const jar = new CookieJar();
    try {
      // Restore the cookie records directly to keep their original expiry,
      // path and host-only flags without treating them as fresh Set-Cookie.
      CookieJar.deserializeSync({ cookies: state.cookies }, jar.store);
    } catch {
      return { ok: false, error: "could not copy session cookies" };
    }
    const twin = new LightEngine({ ...this.options, cookieJar: jar, readOnly: true, dialogs: "dismiss", navTimeoutMs: Math.min(this.options.navTimeoutMs || 30000, timeoutMs) });
    // a new tab of the same browser sees the same localStorage, and starts with an empty sessionStorage
    for (const s of state.storage) twin.storage.set(s.origin, { local: (s.local || []).map((kv) => [...kv]), session: [] });
    const out = { ok: false, url: String(url), status: 0, title: "", map: "" };
    try {
      if (notBefore > performance.now()) await sleep(notBefore - performance.now());
      const remaining = deadline - performance.now();
      if (remaining <= 0) return { ...out, error: "the read-only visit timed out" };
      const nav = await twin.navigate({ url: String(url), method: "GET", source: "peek" }, { timeoutMs: remaining });
      const info = await twin.pageInfo();
      if (info) {
        out.url = info.url;
        out.status = info.status;
        out.title = info.title;
      }
      if (nav && nav.error) out.error = nav.error.code || String(nav.error.message || nav.error);
      if (nav.settle?.settled === false) out.error = "read did not settle";
      if (twin.page && twin.page.api) {
        if (!fieldsOnly) out.map = twin.call("snapshot", { mode: "full", maxChars: 200000, links: "auto" }).text || "";
        out.fields = structuredClone(twin.call("persistenceFields"));
        if (collections) out.collections = structuredClone(twin.call("persistenceCollections"));
        try {
          out.signals = twin.call("pageSignals", { workflow: false, reply: false, checkLoading: false });
        } catch {
          if (fieldsOnly) out.error = "could not check the fresh page state";
        }
        out.ok = !out.error;
      }
      out.refused = twin.logs.net.filter(n => n.blocked && (n.upgrade || !/^(GET|HEAD|OPTIONS)$/i.test(n.method))).length;
      const reads = twin.logs.net.filter(n => /^(fetch|xhr|script|module)$/.test(n.kind) && n.method === "GET");
      out.readFailed = twin.logs.jsErrors.length > 0 || reads.some(n => !n.done || n.error || n.status >= 400);
      out.reads = reads.filter(n => /^(fetch|xhr)$/.test(n.kind) && n.status >= 200 && n.status < 300).map(n => n.url);
    } catch (e) {
      out.error = String((e && e.message) || e);
    } finally {
      await twin.close();
    }
    return out;
  }

  exportState() {
    const page = this.page;
    if (page) {
      try {
        this._saveStorage(page);
      } catch {
        /* ignore */
      }
    }
    let cookies = [];
    try {
      cookies = this.cookieJar.toJSON().cookies || [];
    } catch {
      cookies = [];
    }
    return {
      url: page ? page.url : null,
      method: page ? page.method : "GET",
      cookies,
      storage: [...this.storage.entries()].map(([origin, s]) => ({ origin, local: s.local, session: s.session })),
    };
  }

  memory() {
    const m = process.memoryUsage();
    return { rss_mb: +(m.rss / 1048576).toFixed(1), heap_used_mb: +(m.heapUsed / 1048576).toFixed(1), peak_rss_mb: +(process.resourceUsage().maxRSS / 1024).toFixed(1) };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    liveEngines.delete(this);
    if (this.page) this.page.dispose();
    this.page = null;
    // A redirect body can still be streaming after the final response was read.
    // Release it before the dispatcher closes its pools. Leave other requests alone.
    for (const controller of this.redirectBodies.values()) {
      try {
        if (!controller.aborted) controller.abort();
      } catch {
        /* the underlying connection already closed */
      }
    }
    this.redirectBodies.clear();
    try {
      await withTimeout(this.baseDispatcher.close(), 300);
    } catch {
      /* ignore */
    }
    try {
      this.baseDispatcher.destroy();
    } catch {
      /* ignore */
    }
    memory.pageClosed();
  }
}

function safeString(v) {
  try {
    if (v === null || v === undefined) return String(v);
    if (typeof v === "object") return JSON.stringify(v).slice(0, 200);
    return String(v);
  } catch {
    return "[object]";
  }
}
function firstFrame(err) {
  const stack = err && err.stack ? String(err.stack).split("\n") : [];
  for (const line of stack.slice(1, 6)) {
    const m = /\(?((?:https?|file):\/\/[^\s)]+)\)?/.exec(line);
    if (m) return m[1];
  }
  return "";
}
const CORS_SAFE_RESPONSE = new Set(["cache-control", "content-language", "content-length", "content-type", "expires", "last-modified", "pragma"]);
/** Is this request header one a page may send to another origin without asking first? (CORS-safelisted) */
function corsSafeHeader(name, value) {
  const n = String(name).toLowerCase();
  const v = String(value);
  if (v.length > 128) return false;
  if (n === "accept" || n === "accept-language" || n === "content-language") return true;
  if (n === "content-type") return /^(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)\s*(;|$)/i.test(v.trim());
  if (n === "range") return /^bytes=\d+-\d*$/.test(v.trim());
  return false;
}
function classifyNetError(e) {
  const msg = String((e && e.message) || e);
  // A proxy, TLS connector or dual-stack dial may wrap the resolver's
  // original error. Prefer positive DNS evidence over generic socket text.
  const pending = [e];
  for (let i = 0; i < pending.length && i < 16; i++) {
    const err = pending[i];
    if (!err) continue;
    const dns = /\b(ENOTFOUND|EAI_AGAIN|EAI_NONAME|EAI_NODATA|EAI_FAIL|ERR_NAME_NOT_RESOLVED|NXDOMAIN)\b/i.exec([err.code, err.message].join(" "));
    if (dns) {
      const detail = err.hostname ? "for " + err.hostname + " (" + dns[1] + ")" : err.message || dns[1];
      return { code: "dns_error", message: ("DNS lookup failed " + detail).slice(0, 300) };
    }
    if (err.cause) pending.push(err.cause);
    if (Array.isArray(err.errors)) pending.push(...err.errors.slice(0, 16));
  }
  const cause = e && e.cause ? String(e.cause.code || e.cause.message || "") : "";
  const code = String((e && e.code) || cause || "");
  let kind = "network_error";
  if (/timeout|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT/i.test(msg + code)) kind = "timeout";
  else if (/ECONNREFUSED/i.test(msg + code)) kind = "connection_refused";
  else if (/ECONNRESET|socket hang up|other side closed/i.test(msg + code)) kind = "connection_reset";
  else if (/certificate|CERT_|self.signed|SSL|TLS/i.test(msg + code)) kind = "tls_error";
  else if (/redirect/i.test(msg)) kind = "redirect_error";
  else if (/disabled|Invalid URL|disallowed port/i.test(msg)) kind = "invalid_url";
  return { code: kind, message: (msg + (cause && !msg.includes(cause) ? ` (${cause})` : "")).slice(0, 300) };
}

module.exports = { LightEngine, modulesSupported: patches.modulesSupported };
