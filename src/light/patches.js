"use strict";

// V8's script compilation cache keeps every compiled page script alive, and through Node's per-script
// import() registry that pins the whole page it ran in. Pages are compiled
// once per visit, so disable the cache to avoid retaining prior pages.
try {
  require("node:v8").setFlagsFromString("--no-compilation-cache");
} catch {
  /* not fatal: only long sessions are affected */
}
/*
 * Patches applied to jsdom internals. MUST be loaded before require("jsdom").
 *
 * jsdom deliberately leaves three things unimplemented that an agent browser cannot live without:
 *   1. navigation (link clicks, location.href, form submission)   -> reported to a per-window hook
 *   2. <script type="module"> and dynamic import()                -> real ES modules via node:vm
 *   3. target=_blank / window.open                                -> same-tab navigation, reported
 *
 * Everything here goes through jsdom's own prototypes/exports; no jsdom file is modified on disk.
 */
const path = require("node:path");
const url = require("node:url");
const vm = require("node:vm");

const jsdomRoot = path.dirname(require.resolve("jsdom/package.json"));
const lib = (p) => require(path.join(jsdomRoot, "lib/jsdom", p));
const dep = (name) => require(require.resolve(name, { paths: [jsdomRoot] }));

const whatwgURL = dep("whatwg-url");

// jsdom always appends undici's default decoder to its own resource
// dispatcher. It skips HTTP errors and preserves Content-Encoding even
// after decoding a successful response. Decode only the skipped bodies here
// so XHR (including the sync worker) never inflates a response twice.
const decodeHttpErrors = dep("undici").interceptors.decompress({
  preserveHeaders: true,
  skipErrorResponses: false,
  skipStatusCodes: Array.from({ length: 200 }, (_, i) => 200 + i),
});

// ---------------------------------------------------------------------------------------------------------
// Synchronous XMLHttpRequest. Use a worker that enforces the same file
// access restrictions, proxy and block list as asynchronous requests.
// This bridge must be installed before jsdom captures Worker at load time.
const workerThreads = require("node:worker_threads");
const JSDOM_SYNC_WORKER = path.join(jsdomRoot, "lib/jsdom/living/xhr/xhr-sync-worker.js");
const OUR_SYNC_WORKER = path.join(__dirname, "sync-xhr-worker.js");
// true only inside our own sync worker thread (there the request runs asynchronously and must not be re-routed)
const inSyncWorker = !workerThreads.isMainThread && Boolean(workerThreads.workerData && workerThreads.workerData.emetSyncWorker === true);
const SYNC_START_MS = 10000; // a worker that does not acknowledge within this time is replaced once, then the request fails
const SYNC_MAX_MS = 45000; // the longest one synchronous request may block the thread
const SYNC_IDLE = 0;
const SYNC_BUSY = 1;
const SYNC_CLOSED = 2;
const syncNetwork = { proxy: null, block: [] };
let syncWorker = null; // { worker, state: Int32Array (shared: idle / busy / closed) }
const OriginalWorker = workerThreads.Worker;

function stopSyncWorker() {
  const w = syncWorker;
  syncWorker = null;
  if (w) Promise.resolve(w.worker.terminate()).catch(() => {});
}
/** The engine tells the sync worker which proxy and block list to use. A running worker with other settings is replaced. */
function configureSyncNetwork(cfg) {
  const proxy = (cfg && cfg.proxy) || null;
  const block = (cfg && Array.isArray(cfg.block) && cfg.block.slice(0, 400)) || [];
  const same = proxy === syncNetwork.proxy && block.length === syncNetwork.block.length && block.every((b, i) => b === syncNetwork.block[i]);
  syncNetwork.proxy = proxy;
  syncNetwork.block = block;
  if (!same) stopSyncWorker();
}
function startSyncWorker() {
  const state = new Int32Array(new SharedArrayBuffer(4));
  const env = { ...process.env };
  delete env.EMET_CLOUD_API_KEY;
  // throws ERR_ACCESS_DENIED when the process may not start workers (restricted mode); the caller reports that
  const worker = new OriginalWorker(OUR_SYNC_WORKER, { env, workerData: { emetSyncWorker: true, proxy: syncNetwork.proxy, block: syncNetwork.block, state: state.buffer } });
  const entry = { worker, state };
  worker.unref();
  const gone = () => {
    Atomics.store(state, 0, SYNC_CLOSED);
    if (syncWorker === entry) syncWorker = null;
  };
  worker.on("error", gone); // without a listener a worker error would be thrown in this thread
  worker.on("exit", gone);
  syncWorker = entry;
  return entry;
}
function syncFailure(message) {
  return { status: 0, statusText: "", responseURL: "", responseBytes: null, totalReceivedChunkSize: 0, responseHeaders: {}, filteredResponseHeaders: [], error: message, uploadComplete: true, cookieJar: null };
}
/** Run one request in the sync worker and block until it answers, fails, or the time limit passes. */
function syncExchange(config) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let entry = syncWorker;
    // claim the worker: it only exits (idle) from the "idle" state, so a claimed worker is alive and will read the message
    if (!entry || Atomics.compareExchange(entry.state, 0, SYNC_IDLE, SYNC_BUSY) !== SYNC_IDLE) {
      if (entry) stopSyncWorker();
      entry = startSyncWorker();
      Atomics.store(entry.state, 0, SYNC_BUSY);
    }
    const int32 = new Int32Array(new SharedArrayBuffer(8)); // [0] received, [1] answered
    const { port1, port2 } = new workerThreads.MessageChannel();
    try {
      entry.worker.postMessage({ sharedBuffer: int32.buffer, responsePort: port2, config }, [port2]);
      if (Atomics.wait(int32, 0, 0, SYNC_START_MS) === "timed-out") {
        stopSyncWorker();
        continue;
      }
      const limit = Number(config.timeout) > 0 ? Math.min(Number(config.timeout) + 2000, SYNC_MAX_MS) : SYNC_MAX_MS;
      if (Atomics.wait(int32, 1, 0, limit) === "timed-out") {
        stopSyncWorker();
        return syncFailure("the synchronous request did not finish in time");
      }
      const msg = workerThreads.receiveMessageOnPort(port1);
      return msg && msg.message ? msg.message : syncFailure("no answer from the synchronous request worker");
    } finally {
      port1.close();
    }
  }
  return syncFailure("the synchronous request worker did not start");
}
/** What jsdom gets instead of its own sync worker. Its postMessage does the whole exchange before it returns. */
class SyncBridge {
  unref() {}
  ref() {}
  on() {
    return this;
  }
  once() {
    return this;
  }
  terminate() {
    stopSyncWorker();
    return Promise.resolve(0);
  }
  postMessage(message) {
    const int32 = new Int32Array(message.sharedBuffer);
    let response;
    try {
      response = syncExchange(message.config);
    } catch (e) {
      if (e && e.code === "ERR_ACCESS_DENIED") throw e;
      response = syncFailure("synchronous request failed: " + String((e && e.message) || e));
    }
    message.responsePort.postMessage(response); // same thread: jsdom reads it right after its (now instant) waits
    Atomics.store(int32, 0, 1);
    Atomics.store(int32, 1, 1);
  }
}
if (!inSyncWorker && !workerThreads.Worker.__emet) {
  const SyncAwareWorker = class Worker extends OriginalWorker {
    constructor(filename, options) {
      let same = false;
      try {
        same = typeof filename === "string" && path.resolve(filename) === JSDOM_SYNC_WORKER;
      } catch {
        same = false;
      }
      if (same) return new SyncBridge(); // jsdom's own worker is never started
      super(filename, options);
    }
  };
  SyncAwareWorker.__emet = true;
  workerThreads.Worker = SyncAwareWorker;
}

/** window (global object) -> hooks { onNavigate(req), modules: ModuleLoader|null, onNotImplemented(msg) } */
const hooks = new WeakMap();
function setHooks(window, h) {
  hooks.set(window, h);
  if (window._globalProxy && window._globalProxy !== window) hooks.set(window._globalProxy, h);
}
function getHooks(window) {
  return window ? hooks.get(window) : undefined;
}

// ---------------------------------------------------------------------------------------------
// 0. not-implemented: swallow the ones we implement ourselves, forward the rest to the audit.
// ---------------------------------------------------------------------------------------------
const notImpl = lib("browser/not-implemented.js");
const origNotImplemented = notImpl.notImplemented;
const origNotImplementedMethod = notImpl.notImplementedMethod;
const submitStack = [];

notImpl.notImplementedMethod = function (window, className, methodName, special) {
  if (className === "HTMLFormElement" && methodName === "requestSubmit" && submitStack.length > 0) {
    submitStack[submitStack.length - 1].reached = true;
    return;
  }
  const h = getHooks(window);
  if (h && h.onNotImplemented) {
    h.onNotImplemented(`${className}.${methodName}()`);
    return;
  }
  origNotImplementedMethod(window, className, methodName, special);
};
notImpl.notImplemented = function (window, message) {
  const h = getHooks(window);
  if (h && h.onNotImplemented) {
    h.onNotImplemented(message);
    return;
  }
  origNotImplemented(window, message);
};

// ---------------------------------------------------------------------------------------------
// 1. navigation
// ---------------------------------------------------------------------------------------------
const navigation = lib("living/window/navigation.js");
const origNavigate = navigation.navigate;
navigation.navigate = function (window, newURL, flags) {
  const h = getHooks(window);
  if (!h || !h.onNavigate) return origNavigate(window, newURL, flags);
  const document = window._document;
  if (document._isDestroyed) return undefined;
  const cur = whatwgURL.serializeURL(document._URL, true);
  const next = whatwgURL.serializeURL(newURL, true);
  if ((!flags.reloadTriggered && cur === next) || newURL.scheme === "javascript") {
    return origNavigate(window, newURL, flags);
  }
  if (newURL.scheme === "blob") {
    // a blob: link is a download of data the page built itself; the engine reports it as one
    h.onNavigate({ url: whatwgURL.serializeURL(newURL), method: "GET", source: flags.__source || "script", downloadName: flags.__downloadName || "", blob: true });
    return undefined;
  }
  if (newURL.scheme !== "http" && newURL.scheme !== "https" && newURL.scheme !== "file" && newURL.scheme !== "data" && newURL.scheme !== "about") {
    // mailto:, tel:, custom schemes: a real browser hands these to the OS. Report, do not navigate.
    h.onNavigate({ url: whatwgURL.serializeURL(newURL), method: "GET", external: true, source: flags.__source || "script" });
    return undefined;
  }
  h.onNavigate({
    url: whatwgURL.serializeURL(newURL),
    method: "GET",
    replace: Boolean(flags.replacement),
    reload: Boolean(flags.reloadTriggered),
    source: flags.__source || "script",
    newTab: Boolean(flags.__newTab),
    downloadName: flags.__downloadName || "",
  });
  return undefined;
};

// ---------------------------------------------------------------------------------------------
// Load jsdom now: every module that destructures `navigate` / `notImplemented*` gets our versions.
// ---------------------------------------------------------------------------------------------
const jsdom = require("jsdom");
const idl = require(path.join(jsdomRoot, "lib/generated/idl/webidl2js-api.js"));
const eventsHelper = lib("living/helpers/events.js");

// jsdom does not enforce iframe sandbox tokens, and ignores srcdoc in
// favour of src. Do not fetch the fallback URL or execute sandboxed code
// with the parent page's privileges. Auto mode can use Chromium instead.
const FrameImpl = lib("living/nodes/HTMLFrameElement-impl.js").implementation;
for (const method of ["_htmlElementPostConnectionSteps", "_htmlElementAttributeChangeSteps"]) {
  const original = FrameImpl.prototype[method];
  FrameImpl.prototype[method] = function (...args) {
    const view = this._ownerDocument?._defaultView;
    const hook = getHooks(view)?.onSkippedFrame || getHooks(view?.top)?.onSkippedFrame;
    if (hook && (this.hasAttribute("sandbox") || this.hasAttribute("srcdoc"))) {
      if (this.isConnected) hook();
      // Keep the normal same-origin about:blank document available for
      // parents that populate it themselves. Chromium renders srcdoc itself.
      if (this.hasAttribute("sandbox") || this.getAttribute("src")) return;
    }
    return original.apply(this, args);
  };
}

// 1b. target=_blank and named targets open in the same tab (single-tab agent browser), flagged.
for (const implPath of ["living/nodes/HTMLAnchorElement-impl.js", "living/nodes/HTMLAreaElement-impl.js"]) {
  let Impl;
  try {
    Impl = lib(implPath).implementation;
  } catch {
    continue;
  }
  const proto = Impl.prototype;
  proto._followAHyperlink = function () {
    if (this._cannotNavigate()) return;
    const source = this._ownerDocument._defaultView;
    const targetAttr = this._getAnElementsTarget ? this._getAnElementsTarget() : "";
    let target = source;
    let newTab = false;
    const t = String(targetAttr || "").toLowerCase();
    if (t === "_parent") target = source.parent || source;
    else if (t === "_top") target = source.top || source;
    else if (t !== "" && t !== "_self") newTab = true; // _blank or a named window
    const url = this._ownerDocument.encodingParseAURL(this.href);
    if (url === null) return;
    const download = this.hasAttributeNS(null, "download");
    target._document._queueATask(() => {
      navigation.navigate(target, url, { __source: download ? "download-link" : "link", __newTab: newTab, __downloadName: download ? this.getAttributeNS(null, "download") || "" : "" });
    });
  };
}

// 1c. form submission
const FormImpl = lib("living/nodes/HTMLFormElement-impl.js").implementation;
const origRequestSubmit = FormImpl.prototype.requestSubmit;
FormImpl.prototype.submit = function () {
  if (!this.isConnected) return;
  submitForm(this, null);
};
FormImpl.prototype.requestSubmit = function (submitter = null) {
  const ctx = { reached: false };
  submitStack.push(ctx);
  try {
    origRequestSubmit.call(this, submitter);
  } finally {
    submitStack.pop();
  }
  if (ctx.reached && this.isConnected) submitForm(this, submitter);
};

function attr(impl, name) {
  return impl && impl.hasAttributeNS(null, name) ? impl.getAttributeNS(null, name) : null;
}

function submitForm(formImpl, submitterImpl) {
  const document = formImpl._ownerDocument;
  const window = document._defaultView;
  const h = getHooks(window);
  if (!h || !h.onNavigate) {
    origNotImplementedMethod(window, "HTMLFormElement", "submit");
    return;
  }
  const form = idl.wrapperForImpl(formImpl);
  const submitter = submitterImpl ? idl.wrapperForImpl(submitterImpl) : null;

  let method = (attr(submitterImpl, "formmethod") || attr(formImpl, "method") || "get").toLowerCase();
  if (method !== "post" && method !== "dialog") method = "get";
  let enctype = (attr(submitterImpl, "formenctype") || attr(formImpl, "enctype") || "application/x-www-form-urlencoded").toLowerCase();
  if (enctype !== "multipart/form-data" && enctype !== "text/plain") enctype = "application/x-www-form-urlencoded";
  const target = (attr(submitterImpl, "formtarget") || attr(formImpl, "target") || "").toLowerCase();
  let action = attr(submitterImpl, "formaction");
  if (action === null) action = attr(formImpl, "action");
  if (action === null || action === "") action = document.URL;
  const actionURL = whatwgURL.parseURL(action, { baseURL: document.baseURL() });
  if (actionURL === null) return;

  let entries;
  try {
    const fd = submitter ? new window.FormData(form, submitter) : new window.FormData(form);
    entries = [...fd.entries()];
  } catch (e) {
    entries = [];
  }

  if (method === "dialog") {
    const dialog = form.closest ? form.closest("dialog") : null;
    if (dialog && typeof dialog.close === "function") dialog.close(submitter ? submitter.value : undefined);
    return;
  }

  const pairs = entries.map(([k, v]) => [String(k), typeof v === "string" ? v : (v && v.name) || ""]);
  const req = { source: "form", newTab: target !== "" && target !== "_self" && target !== "_parent" && target !== "_top" };

  if (method === "get") {
    actionURL.query = new URLSearchParams(pairs).toString();
    actionURL.fragment = null;
    req.url = whatwgURL.serializeURL(actionURL);
    req.method = "GET";
  } else {
    req.url = whatwgURL.serializeURL(actionURL);
    req.method = "POST";
    if (enctype === "multipart/form-data") {
      const boundary = "----emetFormBoundary" + Math.random().toString(36).slice(2) + Date.now().toString(36);
      const chunks = [];
      for (const [k, v] of entries) {
        const name = String(k).replace(/"/g, "%22").replace(/\r?\n/g, "%0D%0A");
        if (typeof v === "string") {
          chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${v.replace(/\r?\n/g, "\r\n")}\r\n`));
        } else {
          const fname = String((v && v.name) || "").replace(/"/g, "%22");
          const type = (v && v.type) || "application/octet-stream";
          chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${fname}"\r\nContent-Type: ${type}\r\n\r\n`));
          chunks.push(v && v.__emetBytes ? Buffer.from(v.__emetBytes) : Buffer.alloc(0));
          chunks.push(Buffer.from("\r\n"));
        }
      }
      chunks.push(Buffer.from(`--${boundary}--\r\n`));
      req.body = Buffer.concat(chunks);
      req.contentType = `multipart/form-data; boundary=${boundary}`;
    } else if (enctype === "text/plain") {
      req.body = Buffer.from(pairs.map(([k, v]) => `${k}=${v}`).join("\r\n") + "\r\n");
      req.contentType = "text/plain";
    } else {
      req.body = Buffer.from(new URLSearchParams(pairs).toString());
      req.contentType = "application/x-www-form-urlencoded";
    }
  }
  req.fields = pairs.length;
  h.onNavigate(req);
}

// ---------------------------------------------------------------------------------------------
// 2. ES modules: <script type="module">, importmap, nomodule, dynamic import()
// ---------------------------------------------------------------------------------------------
const ScriptImpl = lib("living/nodes/HTMLScriptElement-impl.js").implementation;
const origPrepare = ScriptImpl.prototype._prepare;
const origInitFromParser = ScriptImpl.prototype._initializeFromParser;
const parserDocOf = new WeakMap();
const moduleStarted = new WeakSet();

ScriptImpl.prototype._initializeFromParser = function (document) {
  parserDocOf.set(this, document);
  return origInitFromParser.call(this, document);
};

function scriptText(impl) {
  let s = "";
  for (const child of impl._children()) if (child.nodeType === 3) s += child.data;
  return s;
}

ScriptImpl.prototype._prepare = function (parserSignal) {
  const typeAttr = this.getAttributeNS(null, "type");
  const type = typeAttr === null ? "" : typeAttr.trim().toLowerCase();
  const document = this._ownerDocument;
  const window = document && document._defaultView;
  const h = getHooks(window);
  // Classic and module elements both pass through this preparation hook.
  if (h?.blocksScriptElements) return undefined;
  if (!h || !h.modules) return origPrepare.call(this, parserSignal);

  if (type === "importmap") {
    if (!moduleStarted.has(this) && this.isConnected) {
      moduleStarted.add(this);
      h.modules.addImportMap(scriptText(this), document.baseURL ? whatwgURL.serializeURL(document.baseURL()) : document.URL);
    }
    return undefined;
  }
  if (type !== "module") {
    // We support modules, so `nomodule` classic scripts must not run (otherwise both bundles execute).
    if (this.hasAttributeNS(null, "nomodule")) return undefined;
    return origPrepare.call(this, parserSignal);
  }

  if (moduleStarted.has(this)) return undefined;
  const hasSrc = this.hasAttributeNS(null, "src");
  const inline = hasSrc ? "" : scriptText(this);
  if (!hasSrc && inline === "") return undefined;
  if (!this.isConnected) return undefined;
  if (!window || document._isDestroyed || window._settings.runScripts !== "dangerously" || window._document !== document) return undefined;
  moduleStarted.add(this);

  const self = this;
  const baseURL = document.baseURL ? whatwgURL.serializeURL(document.baseURL()) : document.URL;
  let entry;
  if (hasSrc) {
    const u = document.encodingParseAURL(this.getAttributeNS(null, "src"));
    if (u === null) {
      document._queueATask(() => eventsHelper.fireAnEvent("error", self));
      return undefined;
    }
    entry = h.modules.loadEntry({ url: whatwgURL.serializeURL(u) });
  } else {
    entry = h.modules.loadEntry({ source: inline, url: baseURL, inline: true });
  }
  // `ready` never rejects: a failed graph is reported and then skipped, exactly like a failed classic script.
  const ready = entry.then(
    (mod) => mod,
    (err) => {
      h.modules.report(err, hasSrc ? this.getAttributeNS(null, "src") : "inline module");
      return null;
    },
  );
  const execute = async () => {
    const mod = await ready;
    if (document._isDestroyed) return;
    if (mod === null) {
      eventsHelper.fireAnEvent("error", self);
      return;
    }
    const ok = await h.modules.evaluate(mod);
    if (document._isDestroyed) return;
    if (hasSrc) eventsHelper.fireAnEvent(ok ? "load" : "error", self);
  };

  const parserDoc = parserDocOf.get(this) || null;
  const isAsync = this.hasAttributeNS(null, "async");
  if (parserDoc !== null && parserDoc === document && !isAsync && document.readyState === "loading") {
    document._scriptsToExecuteAfterParsing.push({ ready, execute });
  } else {
    const stop = document._delayLoadEvent();
    ready.then(execute).then(stop, stop);
  }
  return undefined;
};

// ---------------------------------------------------------------------------------------------------------
// Security: import() must never reach Node's own module loader.
//
// When HOST code compiles page text (jsdom does this for javascript: URLs and for inline on*= handlers), V8
// attributes an import() inside that text to the host module that made the call. Node would then happily load
// `node:fs` or any file for the page. emet and jsdom never use import() themselves, so every import() that is
// attributed to one of their files is page code, and is refused here.
const blockedImportRoots = [url.pathToFileURL(jsdomRoot + path.sep).href, url.pathToFileURL(path.join(__dirname, "..") + path.sep).href];
let importGuard = "unavailable";
try {
  const nodeModule = require("node:module");
  if (typeof nodeModule.registerHooks === "function") {
    nodeModule.registerHooks({
      resolve(specifier, context, nextResolve) {
        const parent = context && typeof context.parentURL === "string" ? context.parentURL : "";
        const isImport = context && Array.isArray(context.conditions) && context.conditions.includes("import");
        if (isImport && blockedImportRoots.some((root) => parent.startsWith(root))) {
          const err = new TypeError(`Failed to resolve module specifier "${String(specifier).slice(0, 80)}": import() is not available here`);
          err.code = "ERR_EMET_IMPORT_BLOCKED";
          throw err;
        }
        return nextResolve(specifier, context);
      },
    });
    importGuard = "active";
  }
} catch {
  importGuard = "unavailable";
}

// ---------------------------------------------------------------------------------------------------------
// Security: a web page must not read local files.
//
// jsdom's dispatcher serves file: URLs straight from disk, for every kind of request (fetch, XHR, <script>,
// <iframe>, <link>, import). That is right for a document that is itself a local file, and a hole for a page
// that came from the network. Here it is refused unless the engine marked the dispatcher as local.
const { JSDOMDispatcher } = lib("browser/resources/jsdom-dispatcher.js");
const fileAllowed = new WeakSet();
const origDispatch = JSDOMDispatcher.prototype.dispatch;
JSDOMDispatcher.prototype.dispatch = function (opts, handler) {
  const urlString = (opts && opts.opaque && opts.opaque.url) || String((opts && opts.origin) || "") + String((opts && opts.path) || "");
  const record = whatwgURL.parseURL(urlString);
  if (record !== null && record.scheme === "file" && !fileAllowed.has(this)) {
    const h = dispatchHooks.get(this);
    if (h && h.onFileRefused) h.onFileRefused(urlString);
    queueMicrotask(() => handler.onResponseError?.(null, new TypeError("file: URLs cannot be loaded from this page")));
    return false;
  }
  // Cross-site XMLHttpRequest: jsdom asks first (preflight) only for unusual header NAMES. A browser also asks when
  // Content-Type has a value a plain form could not send (application/json, …). Without this a page could post JSON
  // to another site, with that site's cookies, without the site ever agreeing.
  const opaque = opts && opts.opaque;
  if (opaque && opaque.corsMode && !opaque.preflight) {
    let type = null;
    const h = opts.headers;
    try {
      if (h && typeof h.get === "function") type = h.get("content-type");
      else if (Array.isArray(h)) {
        for (let i = 0; i + 1 < h.length; i += 2) if (String(h[i]).toLowerCase() === "content-type") type = String(h[i + 1]);
      } else if (h && typeof h === "object") {
        for (const k of Object.keys(h)) if (k.toLowerCase() === "content-type") type = String(h[k]);
      }
    } catch {
      type = null;
    }
    if (type !== null && type !== undefined && !/^(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)\s*(;|$)/i.test(String(type).trim())) {
      opts = { ...opts, opaque: { ...opaque, preflight: { unsafeHeaders: ["content-type"] } } };
    }
  }
  // jsdom copies the opaque metadata across HTTP redirects. A 303 can turn
  // a POST into a GET whose response is still the answer to that write.
  if (opaque && !/^(GET|HEAD|OPTIONS)$/i.test(opts.method || "GET"))
    opts = { ...opts, opaque: { ...opts.opaque, emetWrite: urlString } };
  return origDispatch.call(this, opts, handler);
};
const dispatchHooks = new WeakMap();
/** Allow (or stop allowing) a dispatcher to read file: URLs; `hooks.onFileRefused(url)` is told about refusals. */
function allowFileFor(dispatcher, allowed, hooks) {
  if (allowed) fileAllowed.add(dispatcher);
  else fileAllowed.delete(dispatcher);
  if (hooks) dispatchHooks.set(dispatcher, hooks);
}

// ---------------------------------------------------------------------------------------------------------
// Security: a synchronous XMLHttpRequest is checked here, on the main thread, before it is handed to the worker.
// Only http:, https: and data: may be requested this way. The page's hooks may refuse it (block list) and are
// told about it, so the request shows up in the network log like any other (the replay-safety rule needs that).
const XHRImpl = lib("living/xhr/XMLHttpRequest-impl.js").implementation;
const DOMExceptionIDL = require(path.join(jsdomRoot, "lib/generated/idl/DOMException.js"));
const origXHRSend = XHRImpl.prototype.send;
XHRImpl.prototype.send = function (body) {
  if (!this._synchronous || this.readyState !== 1 || inSyncWorker) return origXHRSend.call(this, body);
  const window = this._globalObject;
  const h = getHooks(window) || (window && getHooks(window.top));
  const record = whatwgURL.parseURL(String(this._url || ""));
  const scheme = record ? record.scheme : "";
  const info = { method: String(this._method || "GET").toUpperCase(), url: String(this._url || "") };
  let refuse = null;
  if (scheme !== "http" && scheme !== "https" && scheme !== "data") refuse = `a synchronous request to a ${scheme || "non-web"}: URL is not allowed`;
  let handle = null;
  if (!refuse && h && h.onSyncXHR) {
    const request = h.onSyncXHR(info);
    if (request?.refuse) refuse = request.refuse;
    else handle = request;
  }
  if (refuse) {
    if (h && h.onSyncXHRRefused) h.onSyncXHRRefused(info, refuse);
    throw DOMExceptionIDL.create(window, [refuse, "NetworkError"]);
  }
  try {
    const out = origXHRSend.call(this, body);
    if (handle && handle.done) handle.done(Number(this.status) || 0, null, this._responseHeaders?.get("content-type"), this._responseBytes);
    return out;
  } catch (e) {
    if (handle && handle.done) handle.done(0, String((e && e.message) || e));
    if (e && e.code === "ERR_ACCESS_DENIED") {
      // Restricted processes may be unable to start worker threads.
      if (h && h.onSyncXHRUnavailable) h.onSyncXHRUnavailable(info);
      throw DOMExceptionIDL.create(window, ["synchronous requests are not available in restricted mode", "NetworkError"]);
    }
    throw e;
  }
};

// dynamic import() from classic scripts, inline handlers and eval'd code
const weakLoaders = new WeakMap();
function dynamicImportVia(loader, referrer) {
  let weak = weakLoaders.get(loader);
  if (!weak) weakLoaders.set(loader, (weak = new WeakRef(loader)));
  return (specifier, _ref, attributes) => {
    const live = weak.deref();
    if (!live) return Promise.reject(new Error("import() called after its page was closed"));
    return live.dynamicImport(specifier, referrer, attributes);
  };
}
const origRunInContext = vm.runInContext;
vm.runInContext = function (code, contextifiedObject, options) {
  const h = getHooks(contextifiedObject);
  if (h && h.modules && options && typeof options === "object" && !options.importModuleDynamically && vm.SourceTextModule) {
    // The callback must not keep the page alive: V8 can keep a compiled script (and with it this callback)
    // in its compilation cache long after the page is gone. So it only holds a weak reference to the loader.
    options = { ...options, importModuleDynamically: dynamicImportVia(h.modules, options.filename) };
  }
  return origRunInContext.call(this, code, contextifiedObject, options);
};

module.exports = {
  jsdom,
  jsdomRoot,
  lib,
  dep,
  idl,
  eventsHelper,
  whatwgURL,
  setHooks,
  getHooks,
  modulesSupported: typeof vm.SourceTextModule === "function",
  allowFileFor,
  importGuard,
  configureSyncNetwork,
  decodeHttpErrors,
};
