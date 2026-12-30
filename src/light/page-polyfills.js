"use strict";
/*
 * Page-realm compatibility layer for the light engine.
 *
 * `install` is serialized with toString() and evaluated INSIDE the jsdom window, so everything it creates
 * (Promises, Errors, Responses, parsed JSON...) belongs to the page realm, exactly as in a browser.
 * It must not reference anything from this module's scope.
 */
function install(window, host) {
  const document = window.document;
  const registry = {
    listeners: new WeakMap(), // EventTarget -> Set(type)
    closedShadow: new WeakMap(), // host element -> closed ShadowRoot
    shadowHosts: new Set(), // elements that got a shadow root from script (their text is not part of textContent)
    modal: new Set(), // dialogs opened with showModal()
    popoverOpen: new WeakSet(),
    io: new Set(), // live IntersectionObservers
    scroll: { x: 0, y: 0 },
    stubsUsed: host.stubsUsed,
    blobs: new Map(), // blob: URL -> { size, type } (see URL.createObjectURL below)
    motionListeners: 0, // listeners for transition*/animation* events
    cssTouched: new WeakSet(), // style sheets changed through their object (insertRule…): their rules are not in the <style> text
  };
  const def = (obj, name, value) => {
    try {
      Object.defineProperty(obj, name, { value, writable: true, configurable: true, enumerable: false });
    } catch (e) {
      /* frozen or non-configurable: leave as is */
    }
  };
  const defGlobal = (name, value) => Object.defineProperty(window, name, { value, writable: true, configurable: true, enumerable: true });
  const missing = (name) => !(name in window) || window[name] === undefined;

  // ---------------------------------------------------------------- virtual time
  const RealDate = window.Date;
  const realPerfNow = window.performance.now.bind(window.performance);
  const off = () => host.timeOffset();
  function VDate(...args) {
    if (!new.target) return new RealDate(RealDate.now() + off()).toString();
    const d = args.length === 0 ? new RealDate(RealDate.now() + off()) : new RealDate(...args);
    Object.setPrototypeOf(d, new.target.prototype);
    return d;
  }
  VDate.prototype = RealDate.prototype;
  Object.defineProperty(RealDate.prototype, "constructor", { value: VDate, writable: true, configurable: true });
  VDate.now = () => RealDate.now() + off();
  VDate.parse = RealDate.parse;
  VDate.UTC = RealDate.UTC;
  Object.setPrototypeOf(VDate, Function.prototype);
  Object.defineProperty(VDate, "name", { value: "Date", configurable: true });
  Object.defineProperty(VDate, "toString", { value: () => "function Date() { [native code] }", configurable: true, writable: true });
  defGlobal("Date", VDate);
  def(window.performance, "now", () => realPerfNow() + off());

  const toFn = (cb) => (typeof cb === "function" ? cb : () => window.eval(String(cb)));
  defGlobal("setTimeout", function setTimeout(cb, delay, ...args) {
    const fn = toFn(cb);
    return host.timerAdd(() => fn.apply(window, args), delay, false, "timeout");
  });
  defGlobal("setInterval", function setInterval(cb, delay, ...args) {
    const fn = toFn(cb);
    return host.timerAdd(() => fn.apply(window, args), delay, true, "interval");
  });
  defGlobal("clearTimeout", function clearTimeout(id) {
    host.timerClear(id);
  });
  defGlobal("clearInterval", function clearInterval(id) {
    host.timerClear(id);
  });
  defGlobal("requestAnimationFrame", function requestAnimationFrame(cb) {
    return host.timerAdd(() => cb(window.performance.now()), 16, false, "raf");
  });
  defGlobal("cancelAnimationFrame", function cancelAnimationFrame(id) {
    host.timerClear(id);
  });
  defGlobal("requestIdleCallback", function requestIdleCallback(cb, opts) {
    return host.timerAdd(() => cb({ didTimeout: false, timeRemaining: () => 50 }), 1, false, "idle");
  });
  defGlobal("cancelIdleCallback", function cancelIdleCallback(id) {
    host.timerClear(id);
  });

  // ---------------------------------------------------------------- listener bookkeeping (for "is this clickable?")
  const ET = window.EventTarget.prototype;
  const origAdd = ET.addEventListener;
  const origRemove = ET.removeEventListener;
  def(ET, "addEventListener", function addEventListener(type, listener, options) {
    if (listener && this && typeof type === "string") {
      let set = registry.listeners.get(this);
      if (!set) registry.listeners.set(this, (set = new Set()));
      set.add(type);
      if (/^(webkit)?(transition|animation)/i.test(type)) registry.motionListeners++;
    }
    return origAdd.call(this, type, listener, options);
  });
  def(ET, "removeEventListener", function removeEventListener(type, listener, options) {
    return origRemove.call(this, type, listener, options);
  });

  // ---------------------------------------------------------------- style sheets changed through script (CSS-in-JS)
  if (window.CSSStyleSheet && window.CSSStyleSheet.prototype) {
    for (const name of ["insertRule", "deleteRule", "addRule", "removeRule", "replaceSync"]) {
      const orig = window.CSSStyleSheet.prototype[name];
      if (typeof orig !== "function") continue;
      def(window.CSSStyleSheet.prototype, name, function (...args) {
        registry.cssTouched.add(this);
        return orig.apply(this, args);
      });
    }
  }

  // ---------------------------------------------------------------- streams and misc JS-level APIs
  for (const name of Object.keys(host.globals)) if (missing(name)) defGlobal(name, host.globals[name]);

  if (missing("structuredClone")) {
    defGlobal("structuredClone", function structuredClone(value) {
      const seen = new Map();
      const clone = (v) => {
        if (v === null || typeof v !== "object") {
          if (typeof v === "function" || typeof v === "symbol") throw new window.DOMException("could not be cloned", "DataCloneError");
          return v;
        }
        if (seen.has(v)) return seen.get(v);
        const tag = Object.prototype.toString.call(v);
        let out;
        if (tag === "[object Date]") return new Date(v.getTime());
        if (tag === "[object RegExp]") return new RegExp(v.source, v.flags);
        if (tag === "[object ArrayBuffer]") return v.slice(0);
        if (ArrayBuffer.isView(v)) return new v.constructor(v);
        if (tag === "[object Map]") {
          out = new Map();
          seen.set(v, out);
          for (const [k, val] of v) out.set(clone(k), clone(val));
          return out;
        }
        if (tag === "[object Set]") {
          out = new Set();
          seen.set(v, out);
          for (const val of v) out.add(clone(val));
          return out;
        }
        if (tag === "[object Error]") {
          out = new v.constructor(v.message);
          return out;
        }
        if (typeof v.nodeType === "number" && typeof v.nodeName === "string") throw new window.DOMException("could not be cloned", "DataCloneError");
        out = Array.isArray(v) ? [] : {};
        seen.set(v, out);
        for (const k of Object.keys(v)) out[k] = clone(v[k]);
        return out;
      };
      return clone(value);
    });
  }

  if (missing("MessageChannel")) {
    class MessagePort extends window.EventTarget {
      constructor() {
        super();
        this._other = null;
        this._onmessage = null;
        this._closed = false;
      }
      postMessage(data) {
        const other = this._other;
        if (!other || other._closed || this._closed) return;
        const payload = window.structuredClone(data);
        window.setTimeout(() => {
          if (other._closed) return;
          const ev = new window.MessageEvent("message", { data: payload });
          other.dispatchEvent(ev);
        }, 0);
      }
      start() {}
      close() {
        this._closed = true;
      }
      get onmessage() {
        return this._onmessage;
      }
      set onmessage(fn) {
        if (this._onmessage) this.removeEventListener("message", this._onmessage);
        this._onmessage = typeof fn === "function" ? fn : null;
        if (this._onmessage) this.addEventListener("message", this._onmessage);
      }
    }
    class MessageChannel {
      constructor() {
        this.port1 = new MessagePort();
        this.port2 = new MessagePort();
        this.port1._other = this.port2;
        this.port2._other = this.port1;
      }
    }
    defGlobal("MessagePort", MessagePort);
    defGlobal("MessageChannel", MessageChannel);
  }
  if (missing("BroadcastChannel")) {
    const channels = new Map();
    defGlobal(
      "BroadcastChannel",
      class BroadcastChannel extends window.EventTarget {
        constructor(name) {
          super();
          this.name = String(name);
          this.onmessage = null;
          if (!channels.has(this.name)) channels.set(this.name, new Set());
          channels.get(this.name).add(this);
        }
        postMessage(data) {
          for (const ch of channels.get(this.name) || []) {
            if (ch === this) continue;
            window.setTimeout(() => {
              const ev = new window.MessageEvent("message", { data });
              ch.dispatchEvent(ev);
              if (typeof ch.onmessage === "function") ch.onmessage(ev);
            }, 0);
          }
        }
        close() {
          const set = channels.get(this.name);
          if (set) set.delete(this);
        }
      },
    );
  }

  // ---------------------------------------------------------------- fetch / Request / Response
  const Headers = window.Headers;
  const enc = new window.TextEncoder();
  const dec = new window.TextDecoder();
  const abortError = () => new window.DOMException("The operation was aborted.", "AbortError");

  async function bodyToBytes(body, headers) {
    if (body === null || body === undefined) return null;
    if (typeof body === "string") {
      if (!headers.has("content-type")) headers.set("content-type", "text/plain;charset=UTF-8");
      return enc.encode(body);
    }
    if (body instanceof window.URLSearchParams) {
      if (!headers.has("content-type")) headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
      return enc.encode(body.toString());
    }
    if (body instanceof window.FormData) {
      const boundary = "----emetFormBoundary" + Math.random().toString(36).slice(2);
      const parts = [];
      for (const [name, value] of body.entries()) {
        const n = String(name).replace(/"/g, "%22");
        if (typeof value === "string") {
          parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${value}\r\n`));
        } else {
          parts.push(
            enc.encode(
              `--${boundary}\r\nContent-Disposition: form-data; name="${n}"; filename="${String(value.name || "blob").replace(/"/g, "%22")}"\r\nContent-Type: ${value.type || "application/octet-stream"}\r\n\r\n`,
            ),
          );
          parts.push(new Uint8Array(await value.arrayBuffer()));
          parts.push(enc.encode("\r\n"));
        }
      }
      parts.push(enc.encode(`--${boundary}--\r\n`));
      let len = 0;
      for (const p of parts) len += p.byteLength;
      const out = new Uint8Array(len);
      let o = 0;
      for (const p of parts) {
        out.set(p, o);
        o += p.byteLength;
      }
      headers.set("content-type", `multipart/form-data; boundary=${boundary}`);
      return out;
    }
    if (body instanceof window.Blob) {
      if (!headers.has("content-type") && body.type) headers.set("content-type", body.type);
      return new Uint8Array(await body.arrayBuffer());
    }
    if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    if (Object.prototype.toString.call(body) === "[object ArrayBuffer]") return new Uint8Array(body);
    if (body && typeof body.getReader === "function") {
      const reader = body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const u = typeof value === "string" ? enc.encode(value) : new Uint8Array(value.buffer || value, value.byteOffset || 0, value.byteLength);
        chunks.push(u);
        total += u.byteLength;
      }
      const out = new Uint8Array(total);
      let o = 0;
      for (const c of chunks) {
        out.set(c, o);
        o += c.byteLength;
      }
      return out;
    }
    if (!headers.has("content-type")) headers.set("content-type", "text/plain;charset=UTF-8");
    return enc.encode(String(body));
  }

  class Body {
    _initBody(bytes) {
      this._bytes = bytes === null || bytes === undefined ? null : bytes;
      this._used = false;
      this._stream = null;
    }
    get bodyUsed() {
      return this._used;
    }
    get body() {
      if (this._bytes === null) return null;
      if (!this._stream && window.ReadableStream) {
        const bytes = this._bytes;
        const self = this;
        this._stream = new window.ReadableStream({
          start(controller) {
            self._used = true;
            if (bytes.byteLength) controller.enqueue(new Uint8Array(bytes));
            controller.close();
          },
        });
      }
      return this._stream;
    }
    _consume() {
      if (this._used) return Promise.reject(new TypeError("Body has already been consumed."));
      this._used = true;
      return Promise.resolve(this._bytes === null ? new Uint8Array(0) : this._bytes);
    }
    arrayBuffer() {
      return this._consume().then((b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    }
    bytes() {
      return this._consume().then((b) => new Uint8Array(b));
    }
    text() {
      return this._consume().then((b) => dec.decode(b));
    }
    json() {
      return this.text().then((t) => JSON.parse(t));
    }
    blob() {
      const type = (this.headers && this.headers.get("content-type")) || "";
      return this._consume().then((b) => new window.Blob([b], { type }));
    }
    formData() {
      return this.text().then((t) => {
        const fd = new window.FormData();
        for (const [k, v] of new window.URLSearchParams(t)) fd.append(k, v);
        return fd;
      });
    }
  }

  class Request extends Body {
    constructor(input, init = {}) {
      super();
      const src = input instanceof Request ? input : null;
      const urlString = src ? src.url : String(input && typeof input === "object" && "href" in input ? input.href : input);
      this.url = new window.URL(urlString, document.baseURI).href;
      this.method = String(init.method || (src && src.method) || "GET").toUpperCase();
      this.headers = new Headers(init.headers || (src && src.headers) || undefined);
      this.credentials = init.credentials || (src && src.credentials) || "same-origin";
      this.mode = init.mode || (src && src.mode) || "cors";
      this.cache = init.cache || (src && src.cache) || "default";
      this.redirect = init.redirect || (src && src.redirect) || "follow";
      this.referrer = init.referrer !== undefined ? init.referrer : src ? src.referrer : "about:client";
      this.referrerPolicy = init.referrerPolicy || (src && src.referrerPolicy) || "";
      this.integrity = init.integrity || "";
      this.keepalive = Boolean(init.keepalive);
      this.signal = init.signal || (src && src.signal) || new window.AbortController().signal;
      this.destination = "";
      this._rawBody = init.body !== undefined ? init.body : src ? src._rawBody : null;
      if ((this.method === "GET" || this.method === "HEAD") && this._rawBody !== null && this._rawBody !== undefined) {
        throw new TypeError("Request with GET/HEAD method cannot have body.");
      }
      this._initBody(null);
    }
    clone() {
      return new Request(this);
    }
    _consume() {
      if (this._used) return Promise.reject(new TypeError("Body has already been consumed."));
      this._used = true;
      return bodyToBytes(this._rawBody, this.headers).then((b) => b || new Uint8Array(0));
    }
  }

  class Response extends Body {
    constructor(body = null, init = {}) {
      super();
      this.status = init.status === undefined ? 200 : init.status;
      this.statusText = init.statusText === undefined ? "" : String(init.statusText);
      this.headers = new Headers(init.headers || undefined);
      this.url = init.url || "";
      this.redirected = Boolean(init.redirected);
      this.type = init.type || "default";
      let bytes = null;
      if (body !== null && body !== undefined) {
        if (typeof body === "string") {
          bytes = enc.encode(body);
          if (!this.headers.has("content-type")) this.headers.set("content-type", "text/plain;charset=UTF-8");
        } else if (ArrayBuffer.isView(body)) bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
        else if (Object.prototype.toString.call(body) === "[object ArrayBuffer]") bytes = new Uint8Array(body);
        else if (body instanceof window.URLSearchParams) bytes = enc.encode(body.toString());
        else bytes = enc.encode(String(body));
      }
      this._initBody(bytes);
    }
    get ok() {
      return this.status >= 200 && this.status < 300;
    }
    clone() {
      if (this._used) throw new TypeError("Response body is already used");
      return new Response(this._bytes, { status: this.status, statusText: this.statusText, headers: this.headers, url: this.url, redirected: this.redirected, type: this.type });
    }
    static error() {
      const r = new Response(null, { status: 0, statusText: "" });
      r.type = "error";
      return r;
    }
    static redirect(url, status = 302) {
      return new Response(null, { status, headers: { Location: new window.URL(url, document.baseURI).href } });
    }
    static json(data, init = {}) {
      const headers = new Headers(init.headers || undefined);
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
      return new Response(JSON.stringify(data), { ...init, headers });
    }
  }

  function fetch(input, init) {
    let request;
    try {
      request = new Request(input, init);
    } catch (e) {
      return Promise.reject(e);
    }
    const signal = request.signal;
    if (signal && signal.aborted) return Promise.reject(signal.reason || abortError());
    // Capture the initiating document before any asynchronous body read.
    // A same-turn history change cannot replace the referrer being checked.
    const referrer = document.URL;
    return bodyToBytes(request._rawBody, request.headers).then(
      (bodyBytes) =>
        new Promise((resolve, reject) => {
          // the caller may have aborted while the body was being read
          if (signal && signal.aborted) {
            reject(signal.reason || abortError());
            return;
          }
          const headerPairs = [];
          request.headers.forEach((v, k) => headerPairs.push([k, v]));
          const handle = host.fetch({
            url: request.url,
            method: request.method,
            headers: headerPairs,
            body: bodyBytes,
            credentials: request.credentials,
            mode: request.mode,
            redirect: request.redirect,
            referrer,
          });
          const onAbort = () => {
            handle.abort();
            reject(signal.reason || abortError());
          };
          if (signal) signal.addEventListener("abort", onAbort, { once: true });
          handle.promise.then(
            (r) => {
              if (signal) signal.removeEventListener("abort", onAbort);
              const nullBody = request.method === "HEAD" || r.status === 204 || r.status === 205 || r.status === 304;
              const res = new Response(nullBody ? null : new Uint8Array(r.body), {
                status: r.status,
                statusText: r.statusText,
                headers: r.headers,
                url: r.url,
                redirected: r.redirected,
                type: r.type || "basic",
              });
              resolve(res);
            },
            (e) => {
              if (signal) signal.removeEventListener("abort", onAbort);
              reject(host.fetchFailure(new TypeError("Failed to fetch" + (e && e.message ? ": " + e.message : ""))));
            },
          );
        }),
    );
  }
  defGlobal("Request", Request);
  defGlobal("Response", Response);
  defGlobal("fetch", fetch);

  def(window.navigator, "sendBeacon", function sendBeacon(url) {
    host.note("beacon", String(url));
    return true;
  });
  if (!window.navigator.clipboard) {
    let clip = "";
    def(window.navigator, "clipboard", {
      writeText: (t) => {
        clip = String(t);
        return Promise.resolve();
      },
      readText: () => Promise.resolve(clip),
    });
  }

  // ---------------------------------------------------------------- observers
  class IntersectionObserver {
    constructor(callback, options = {}) {
      this._cb = callback;
      this._targets = new Set();
      this.root = options.root || null;
      this.rootMargin = options.rootMargin || "0px";
      this.thresholds = Array.isArray(options.threshold) ? options.threshold : [options.threshold || 0];
      this._scheduled = false;
      registry.io.add(this);
    }
    _entries() {
      const now = window.performance.now();
      const out = [];
      for (const target of this._targets) {
        if (!target.isConnected) continue;
        const rect = target.getBoundingClientRect();
        out.push({ target, isIntersecting: true, intersectionRatio: 1, time: now, boundingClientRect: rect, intersectionRect: rect, rootBounds: null });
      }
      return out;
    }
    // Without layout, every observed element is reported as visible. That makes lazy content and
    // infinite-scroll sentinels load instead of staying hidden forever.
    _notify() {
      if (this._scheduled) return;
      this._scheduled = true;
      window.setTimeout(() => {
        this._scheduled = false;
        const entries = this._entries();
        if (entries.length) this._cb(entries, this);
      }, 0);
    }
    observe(target) {
      this._targets.add(target);
      this._notify();
    }
    unobserve(target) {
      this._targets.delete(target);
    }
    disconnect() {
      this._targets.clear();
      registry.io.delete(this);
    }
    takeRecords() {
      return [];
    }
  }
  if (missing("IntersectionObserver")) defGlobal("IntersectionObserver", IntersectionObserver);
  if (missing("IntersectionObserverEntry")) defGlobal("IntersectionObserverEntry", function IntersectionObserverEntry() {});
  if (missing("ResizeObserver")) {
    defGlobal(
      "ResizeObserver",
      class ResizeObserver {
        constructor(cb) {
          this._cb = cb;
          this._targets = new Set();
        }
        observe(target) {
          this._targets.add(target);
          window.setTimeout(() => {
            if (!this._targets.has(target)) return;
            const rect = { x: 0, y: 0, top: 0, left: 0, right: 1024, bottom: 768, width: 1024, height: 768 };
            const size = [{ inlineSize: 1024, blockSize: 768 }];
            this._cb([{ target, contentRect: rect, borderBoxSize: size, contentBoxSize: size, devicePixelContentBoxSize: size }], this);
          }, 0);
        }
        unobserve(target) {
          this._targets.delete(target);
        }
        disconnect() {
          this._targets.clear();
        }
      },
    );
  }
  if (missing("PerformanceObserver")) {
    const PO = class PerformanceObserver {
      constructor() {}
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    };
    PO.supportedEntryTypes = [];
    defGlobal("PerformanceObserver", PO);
  }
  for (const m of ["mark", "measure"]) {
    if (typeof window.performance[m] !== "function") {
      def(window.performance, m, (name) => ({ name: String(name), entryType: m, startTime: window.performance.now(), duration: 0, detail: null, toJSON() { return { name: this.name, entryType: this.entryType, startTime: this.startTime, duration: this.duration }; } }));
    }
  }
  for (const m of ["clearMarks", "clearMeasures", "clearResourceTimings", "setResourceTimingBufferSize"]) if (typeof window.performance[m] !== "function") def(window.performance, m, () => undefined);
  if (window.performance.timing === undefined) {
    // legacy Navigation Timing: analytics snippets read it without checking
    const start = Math.round(window.performance.timeOrigin || Date.now());
    const timing = {};
    for (const k of ["navigationStart", "fetchStart", "domainLookupStart", "domainLookupEnd", "connectStart", "connectEnd", "requestStart", "responseStart", "responseEnd", "domLoading", "domInteractive", "domContentLoadedEventStart", "domContentLoadedEventEnd", "domComplete", "loadEventStart", "loadEventEnd"]) timing[k] = start;
    for (const k of ["unloadEventStart", "unloadEventEnd", "redirectStart", "redirectEnd", "secureConnectionStart"]) timing[k] = 0;
    def(window.performance, "timing", timing);
  }
  for (const m of ["getEntries", "getEntriesByName", "getEntriesByType"]) if (typeof window.performance[m] !== "function") def(window.performance, m, () => []);

  // ---------------------------------------------------------------- scrolling (no layout: tracked, evented, never throws)
  const fireScroll = (target) => {
    window.setTimeout(() => {
      target.dispatchEvent(new window.Event("scroll", { bubbles: target === document }));
      for (const io of registry.io) io._notify();
    }, 0);
  };
  const scrollWindow = (x, y) => {
    const opt = x !== null && typeof x === "object" ? x : { left: x, top: y };
    if (opt.left !== undefined && Number.isFinite(Number(opt.left))) registry.scroll.x = Math.max(0, Number(opt.left));
    if (opt.top !== undefined && Number.isFinite(Number(opt.top))) registry.scroll.y = Math.max(0, Number(opt.top));
    fireScroll(document);
  };
  defGlobal("scrollTo", scrollWindow);
  defGlobal("scroll", scrollWindow);
  defGlobal("scrollBy", (x, y) => {
    const opt = x !== null && typeof x === "object" ? x : { left: x, top: y };
    scrollWindow({ left: registry.scroll.x + (Number(opt.left) || 0), top: registry.scroll.y + (Number(opt.top) || 0) });
  });
  for (const [name, axis] of [["scrollX", "x"], ["pageXOffset", "x"], ["scrollY", "y"], ["pageYOffset", "y"]]) {
    Object.defineProperty(window, name, { get: () => registry.scroll[axis], configurable: true, enumerable: true });
  }
  const EP = window.Element.prototype;
  def(EP, "scrollIntoView", function scrollIntoView() {});
  def(EP, "scrollIntoViewIfNeeded", function scrollIntoViewIfNeeded() {});
  for (const m of ["scrollTo", "scroll", "scrollBy"]) {
    def(EP, m, function (x, y) {
      const opt = x !== null && typeof x === "object" ? x : { left: x, top: y };
      try {
        if (opt.top !== undefined) this.scrollTop = m === "scrollBy" ? this.scrollTop + Number(opt.top) : Number(opt.top);
        if (opt.left !== undefined) this.scrollLeft = m === "scrollBy" ? this.scrollLeft + Number(opt.left) : Number(opt.left);
      } catch (e) {
        /* read-only in jsdom */
      }
      fireScroll(this);
    });
  }

  // ---------------------------------------------------------------- pseudo-layout
  // There is no layout engine here. Scripts that ask "does this element have a size?" (jQuery :visible, lazy
  // initialisers, virtual lists) must still get a truthful yes/no, so sizes are derived from the CSS cascade:
  // rendered elements report a plausible non-zero box at the origin, display:none subtrees report zero.
  let boxEpoch = -1;
  let boxCache = new WeakMap();
  const rendered = (el) => {
    const ep = host.domVersion();
    if (ep !== boxEpoch) {
      boxEpoch = ep;
      boxCache = new WeakMap();
    }
    const hit = boxCache.get(el);
    if (hit !== undefined) return hit;
    let v = Boolean(el.isConnected);
    const chain = [];
    for (let n = el; v && n && n.nodeType === 1; n = n.parentElement) {
      const c = boxCache.get(n);
      if (c !== undefined) {
        v = c;
        break;
      }
      chain.push(n);
      let display = "";
      try {
        display = window.getComputedStyle(n).display;
      } catch (e) {
        display = "";
      }
      if (display === "none") v = false;
      else if (n.localName === "dialog" && !n.hasAttribute("open")) v = false;
      else if (n.parentElement && n.parentElement.localName === "details" && !n.parentElement.hasAttribute("open") && n.localName !== "summary") v = false;
    }
    for (const n of chain) boxCache.set(n, v);
    boxCache.set(el, v);
    return v;
  };
  const px = (v) => {
    const m = /^(-?\d+(?:\.\d+)?)px$/.exec(v || "");
    return m ? Number(m[1]) : null;
  };
  const boxOf = (el) => {
    if (!rendered(el)) return { w: 0, h: 0 };
    const tag = el.localName;
    if (tag === "html" || tag === "body") return { w: 1024, h: 768 };
    let cs = null;
    try {
      cs = window.getComputedStyle(el);
    } catch (e) {
      cs = null;
    }
    let w = cs ? px(cs.width) : null;
    let h = cs ? px(cs.height) : null;
    if (w === null && el.hasAttribute("width") && /^\d+$/.test(el.getAttribute("width"))) w = Number(el.getAttribute("width"));
    if (h === null && el.hasAttribute("height") && /^\d+$/.test(el.getAttribute("height"))) h = Number(el.getAttribute("height"));
    const inlineBox = cs ? /^inline/.test(cs.display) : false;
    const len = (el.textContent || "").length;
    const empty = len === 0 && !el.firstElementChild && !/^(img|input|select|textarea|button|canvas|video|iframe|svg|hr)$/.test(tag);
    if (w === null) w = inlineBox ? Math.min(1024, Math.max(empty ? 0 : 8, len * 8)) : 1024;
    if (h === null) h = empty ? 0 : inlineBox ? 18 : Math.max(18, Math.ceil(len / 120) * 18);
    return { w, h };
  };
  const rectOf = (el) => {
    const b = boxOf(el);
    return new window.DOMRect(0, 0, b.w, b.h);
  };
  const EPL = window.Element.prototype;
  const HPL = window.HTMLElement.prototype;
  const getter = (proto, name, fn) => {
    try {
      Object.defineProperty(proto, name, { get: fn, configurable: true, enumerable: true });
    } catch (e) {
      /* leave jsdom's version */
    }
  };
  getter(HPL, "offsetWidth", function () { return boxOf(this).w; });
  getter(HPL, "offsetHeight", function () { return boxOf(this).h; });
  getter(HPL, "offsetTop", function () { return 0; });
  getter(HPL, "offsetLeft", function () { return 0; });
  getter(HPL, "offsetParent", function () {
    if (!rendered(this) || this.localName === "body" || this.localName === "html") return null;
    return this.ownerDocument.body;
  });
  getter(EPL, "clientWidth", function () { return boxOf(this).w; });
  getter(EPL, "clientHeight", function () { return boxOf(this).h; });
  getter(EPL, "scrollWidth", function () { return boxOf(this).w; });
  getter(EPL, "scrollHeight", function () { return boxOf(this).h; });
  def(EPL, "getBoundingClientRect", function getBoundingClientRect() { return rectOf(this); });
  def(EPL, "getClientRects", function getClientRects() {
    const b = boxOf(this);
    return b.w || b.h ? [new window.DOMRect(0, 0, b.w, b.h)] : [];
  });
  const SVGP = window.SVGElement && window.SVGElement.prototype;
  if (SVGP) {
    if (typeof SVGP.getBBox !== "function") def(SVGP, "getBBox", function getBBox() { host.stub("svg.getBBox"); return { x: 0, y: 0, width: Math.max(1, (this.textContent || "").length * 7), height: 16 }; });
    if (typeof SVGP.getComputedTextLength !== "function") def(SVGP, "getComputedTextLength", function () { return (this.textContent || "").length * 7; });
    if (typeof SVGP.getScreenCTM !== "function") def(SVGP, "getScreenCTM", () => null);
    if (typeof SVGP.getTotalLength !== "function") def(SVGP, "getTotalLength", () => 0);
  }

  // ---------------------------------------------------------------- element-level gaps
  const HP = window.HTMLElement.prototype;
  const BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DETAILS|DIALOG|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TR|UL|SUMMARY|OPTION|TBODY|THEAD|TFOOT)$/;
  const SKIP = /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|HEAD)$/;
  function renderedText(root) {
    let out = "";
    const hidden = (el) => {
      try {
        const cs = window.getComputedStyle(el);
        return cs.display === "none" || cs.visibility === "hidden";
      } catch (e) {
        return false;
      }
    };
    const walk = (node) => {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          out += c.data.replace(/[ \t\r\n\f]+/g, " ");
        } else if (c.nodeType === 1) {
          if (SKIP.test(c.tagName) || hidden(c)) continue;
          if (c.tagName === "BR") {
            out += "\n";
            continue;
          }
          const block = BLOCK.test(c.tagName);
          if (block && out && !out.endsWith("\n")) out += "\n";
          walk(c);
          if (block && out && !out.endsWith("\n")) out += "\n";
          else if (c.tagName === "TD" || c.tagName === "TH") out += "\t";
        }
      }
    };
    walk(root);
    return out.replace(/ *\n */g, "\n").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  }
  const setText = function (value) {
    const text = value === null || value === undefined ? "" : String(value);
    while (this.firstChild) this.removeChild(this.firstChild);
    const lines = text.split(/\r\n|\r|\n/);
    lines.forEach((line, i) => {
      if (i > 0) this.appendChild(document.createElement("br"));
      if (line) this.appendChild(document.createTextNode(line));
    });
  };
  if (!("innerText" in HP)) {
    Object.defineProperty(HP, "innerText", {
      get() {
        return this.isConnected ? renderedText(this) : this.textContent;
      },
      set: setText,
      configurable: true,
      enumerable: true,
    });
  }
  if (!("outerText" in HP)) {
    Object.defineProperty(HP, "outerText", {
      get() {
        return this.innerText;
      },
      set(v) {
        this.replaceWith(document.createTextNode(String(v)));
      },
      configurable: true,
      enumerable: true,
    });
  }
  if (!("isContentEditable" in HP)) {
    Object.defineProperty(HP, "isContentEditable", {
      get() {
        for (let el = this; el && el.nodeType === 1; el = el.parentElement) {
          const v = el.getAttribute("contenteditable");
          if (v === null) continue;
          return v.toLowerCase() !== "false";
        }
        return false;
      },
      configurable: true,
    });
  }
  if (!("inert" in HP)) {
    Object.defineProperty(HP, "inert", {
      get() {
        return this.hasAttribute("inert");
      },
      set(v) {
        this.toggleAttribute("inert", Boolean(v));
      },
      configurable: true,
    });
  }
  if (!("checkVisibility" in EP)) {
    def(EP, "checkVisibility", function checkVisibility(opts = {}) {
      for (let el = this; el && el.nodeType === 1; el = el.parentElement) {
        const cs = window.getComputedStyle(el);
        if (cs.display === "none") return false;
        if (el === this && (opts.checkVisibilityCSS || opts.visibilityProperty) && cs.visibility !== "visible") return false;
      }
      return this.isConnected;
    });
  }
  if (!("animate" in EP)) {
    def(EP, "animate", function animate(keyframes, options) {
      host.stub("Element.animate");
      const handlers = {};
      const anim = new window.EventTarget();
      let resolveFinished;
      const finished = new Promise((r) => (resolveFinished = r));
      Object.assign(anim, {
        currentTime: 0,
        playState: "running",
        playbackRate: 1,
        effect: null,
        pending: false,
        finished,
        ready: Promise.resolve(anim),
        cancel() {
          anim.playState = "idle";
        },
        finish() {
          done();
        },
        play() {},
        pause() {},
        reverse() {},
        commitStyles() {},
        persist() {},
      });
      for (const n of ["onfinish", "oncancel", "onremove"]) {
        Object.defineProperty(anim, n, { get: () => handlers[n] || null, set: (f) => (handlers[n] = f), configurable: true });
      }
      const done = () => {
        if (anim.playState === "finished") return;
        anim.playState = "finished";
        const ev = new window.Event("finish");
        anim.dispatchEvent(ev);
        if (typeof handlers.onfinish === "function") handlers.onfinish.call(anim, ev);
        resolveFinished(anim);
      };
      const duration = typeof options === "number" ? options : Number((options && options.duration) || 0) + Number((options && options.delay) || 0);
      window.setTimeout(done, Number.isFinite(duration) ? Math.max(0, duration) : 0);
      return anim;
    });
  }
  if (!("getAnimations" in EP)) def(EP, "getAnimations", () => []);
  if (!("getAnimations" in document)) def(document, "getAnimations", () => []);
  if (typeof document.elementFromPoint !== "function") def(document, "elementFromPoint", () => null);
  if (typeof document.elementsFromPoint !== "function") def(document, "elementsFromPoint", () => []);
  if (typeof document.execCommand !== "function") def(document, "execCommand", () => false);
  if (window.Range && typeof window.Range.prototype.getBoundingClientRect !== "function") {
    const zero = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} });
    def(window.Range.prototype, "getBoundingClientRect", zero);
    def(window.Range.prototype, "getClientRects", () => []);
  }

  // popover
  if (!("showPopover" in HP)) {
    const toggle = (el, open) => {
      const was = registry.popoverOpen.has(el);
      if (was === open) return;
      const init = { oldState: was ? "open" : "closed", newState: open ? "open" : "closed", cancelable: open };
      const before = new window.Event("beforetoggle", { cancelable: open });
      Object.assign(before, init);
      if (!el.dispatchEvent(before) && open) return;
      if (open) registry.popoverOpen.add(el);
      else registry.popoverOpen.delete(el);
      const after = new window.Event("toggle");
      Object.assign(after, init);
      el.dispatchEvent(after);
    };
    def(HP, "showPopover", function () {
      toggle(this, true);
    });
    def(HP, "hidePopover", function () {
      toggle(this, false);
    });
    def(HP, "togglePopover", function (force) {
      const open = force === undefined ? !registry.popoverOpen.has(this) : Boolean(force);
      toggle(this, open);
      return registry.popoverOpen.has(this);
    });
    origAdd.call(
      document,
      "click",
      (e) => {
        const btn = e.target && e.target.closest ? e.target.closest("[popovertarget]") : null;
        if (!btn || e.defaultPrevented) return;
        const target = document.getElementById(btn.getAttribute("popovertarget"));
        if (!target) return;
        const action = (btn.getAttribute("popovertargetaction") || "toggle").toLowerCase();
        if (action === "show") target.showPopover();
        else if (action === "hide") target.hidePopover();
        else target.togglePopover();
      },
      false,
    );
  }

  // <dialog>
  const DP = window.HTMLDialogElement && window.HTMLDialogElement.prototype;
  if (DP && typeof DP.showModal !== "function") {
    def(DP, "show", function show() {
      this.setAttribute("open", "");
    });
    def(DP, "showModal", function showModal() {
      if (this.hasAttribute("open")) throw new window.DOMException("The dialog is already open.", "InvalidStateError");
      this.setAttribute("open", "");
      registry.modal.add(this);
    });
    def(DP, "close", function close(returnValue) {
      if (!this.hasAttribute("open")) return;
      if (returnValue !== undefined) this.returnValue = String(returnValue);
      this.removeAttribute("open");
      registry.modal.delete(this);
      this.dispatchEvent(new window.Event("close"));
    });
    if (!("returnValue" in DP)) Object.defineProperty(DP, "returnValue", { value: "", writable: true, configurable: true });
  }

  // closed shadow roots stay reachable for the agent map (a user can see their content, so the agent must too)
  const origAttach = EP.attachShadow;
  if (typeof origAttach === "function") {
    def(EP, "attachShadow", function attachShadow(init) {
      const root = origAttach.call(this, init);
      if (init && init.mode === "closed") registry.closedShadow.set(this, root);
      registry.shadowHosts.add(this);
      registry.observeShadow?.(root);
      return root;
    });
  }

  // legacy named access on forms: form.email, form.q
  const nameForm = (form) => {
    try {
      for (const el of form.elements) {
        for (const key of [el.getAttribute("name"), el.id]) {
          if (!key || key in form) continue;
          Object.defineProperty(form, key, { get: () => form.elements.namedItem(key), configurable: true, enumerable: false });
        }
      }
    } catch (e) {
      /* ignore */
    }
  };
  registry.nameForms = () => {
    for (const f of document.forms) nameForm(f);
  };

  // canvas: drawing is a no-op, but nothing crashes
  const CP = window.HTMLCanvasElement && window.HTMLCanvasElement.prototype;
  if (CP) {
    const contexts = new WeakMap();
    def(CP, "getContext", function getContext(type) {
      host.stub("canvas.getContext(" + type + ")");
      if (type !== "2d") return null;
      if (contexts.has(this)) return contexts.get(this);
      const canvas = this;
      const state = { canvas };
      const ctx = new Proxy(state, {
        get(target, prop) {
          if (prop in target) return target[prop];
          if (prop === "measureText") return (t) => ({ width: String(t).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
          if (prop === "getImageData" || prop === "createImageData") {
            return (a, b, c, d) => {
              const w = Math.max(1, Math.abs(Number(c === undefined ? a : c)) || 1);
              const h = Math.max(1, Math.abs(Number(d === undefined ? b : d)) || 1);
              return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
            };
          }
          if (prop === "createLinearGradient" || prop === "createRadialGradient" || prop === "createConicGradient" || prop === "createPattern") {
            return () => ({ addColorStop() {}, setTransform() {} });
          }
          if (prop === "getLineDash") return () => [];
          if (prop === "getTransform") return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
          if (prop === "isPointInPath" || prop === "isPointInStroke") return () => false;
          if (typeof prop === "symbol") return undefined;
          return () => undefined;
        },
        set(target, prop, value) {
          target[prop] = value;
          return true;
        },
      });
      contexts.set(this, ctx);
      return ctx;
    });
    def(CP, "toDataURL", () => "data:,");
    def(CP, "toBlob", function toBlob(cb) {
      window.setTimeout(() => cb(null), 0);
    });
  }
  const MP = window.HTMLMediaElement && window.HTMLMediaElement.prototype;
  if (MP) {
    def(MP, "play", function play() {
      host.stub("media.play");
      return Promise.reject(new window.DOMException("play() is not supported in this engine", "NotSupportedError"));
    });
    def(MP, "pause", function pause() {});
    def(MP, "load", function load() {});
    def(MP, "canPlayType", () => "");
  }

  // ---------------------------------------------------------------- window-level stubs
  defGlobal("alert", (msg) => {
    host.dialog("alert", msg === undefined ? "" : String(msg));
  });
  defGlobal("confirm", (msg) => host.dialog("confirm", msg === undefined ? "" : String(msg)));
  defGlobal("prompt", (msg, dflt) => host.dialog("prompt", msg === undefined ? "" : String(msg), dflt === undefined ? "" : String(dflt)));
  defGlobal("print", () => host.note("print", ""));
  defGlobal("focus", () => {});
  defGlobal("blur", () => {});
  for (const m of ["moveTo", "moveBy", "resizeTo", "resizeBy", "stop"]) defGlobal(m, () => {});
  defGlobal("open", function open(url, target, features) {
    let href = "about:blank";
    try {
      href = new window.URL(url === undefined || url === "" ? "about:blank" : String(url), document.baseURI).href;
    } catch (e) {
      /* keep about:blank */
    }
    host.open(href, target === undefined ? "_blank" : String(target));
    const stub = {
      closed: false,
      opener: window,
      close() {
        stub.closed = true;
      },
      focus() {},
      blur() {},
      postMessage() {},
      document: { write() {}, close() {}, open() {} },
    };
    Object.defineProperty(stub, "location", {
      get: () => ({ href, assign: (u) => host.open(new window.URL(String(u), document.baseURI).href, "_blank"), replace: (u) => host.open(new window.URL(String(u), document.baseURI).href, "_blank") }),
      set: (u) => host.open(new window.URL(String(u), document.baseURI).href, "_blank"),
    });
    return stub;
  });
  if (missing("EventSource")) {
    const ES = class EventSource extends window.EventTarget {
      constructor(url) {
        super();
        host.stub("EventSource");
        this.url = String(url);
        this.readyState = 0;
        this.withCredentials = false;
        this.onopen = this.onmessage = this.onerror = null;
      }
      close() {
        this.readyState = 2;
      }
    };
    ES.CONNECTING = 0;
    ES.OPEN = 1;
    ES.CLOSED = 2;
    defGlobal("EventSource", ES);
  }
  // APIs that pages feature-detect: stay undefined, but note when a page *reads* them so the fidelity audit can say why.
  for (const name of ["Worker", "SharedWorker", "indexedDB", "Notification", "caches", "RTCPeerConnection", "AudioContext", "webkitAudioContext", "OffscreenCanvas"]) {
    if (!missing(name)) continue;
    let value;
    Object.defineProperty(window, name, {
      get() {
        host.probe(name);
        return value;
      },
      set(v) {
        value = v;
      },
      configurable: true,
      enumerable: false,
    });
  }

  // ---------------------------------------------------------------- browser APIs commonly used without a feature check
  const tryDef = (obj, name, value) => {
    if (obj && obj[name] === undefined) def(obj, name, value);
  };
  // Blob URLs: creating one must not throw. The engine reports a click on a blob download link as a download.
  let blobSeq = 0;
  def(window.URL, "createObjectURL", function createObjectURL(obj) {
    const id = "blob:" + window.location.origin + "/" + (window.crypto && typeof window.crypto.randomUUID === "function" ? window.crypto.randomUUID() : "emet-" + ++blobSeq);
    registry.blobs.set(id, { size: obj && typeof obj.size === "number" ? obj.size : 0, type: (obj && obj.type) || "", name: (obj && obj.name) || "" });
    if (registry.blobs.size > 300) registry.blobs.delete(registry.blobs.keys().next().value);
    return id;
  });
  // pages revoke right after clicking the link; the entry is kept so the click can still be reported
  def(window.URL, "revokeObjectURL", function revokeObjectURL() {});

  if (document.scrollingElement === null || document.scrollingElement === undefined) {
    try {
      Object.defineProperty(window.Document.prototype, "scrollingElement", { get() { return this.documentElement; }, configurable: true });
    } catch (e) {
      /* leave as is */
    }
  }
  if (window.isSecureContext === undefined) {
    const h = window.location.hostname;
    defGlobal("isSecureContext", window.location.protocol === "https:" || window.location.protocol === "file:" || h === "localhost" || h === "127.0.0.1" || h === "[::1]" || /\.localhost$/.test(h));
  }
  tryDef(window.navigator, "maxTouchPoints", 0);
  // A desktop browser has no touch handlers. jsdom defines them, and pages then decide "this is a touch device".
  for (const holder of [window, window.Window && window.Window.prototype, window.Document.prototype, window.HTMLElement.prototype, window.Element.prototype, window.SVGElement && window.SVGElement.prototype]) {
    if (!holder) continue;
    for (const name of ["ontouchstart", "ontouchend", "ontouchmove", "ontouchcancel"]) {
      try {
        if (Object.prototype.hasOwnProperty.call(holder, name)) delete holder[name];
      } catch (e) {
        /* not configurable */
      }
    }
  }
  if (document.fonts === undefined) {
    const fonts = new window.EventTarget();
    Object.assign(fonts, { status: "loaded", size: 0, ready: Promise.resolve(fonts), load: () => Promise.resolve([]), check: () => true, forEach() {}, add() { return fonts; }, delete() { return false; }, clear() {}, has: () => false, values: () => [][Symbol.iterator](), keys: () => [][Symbol.iterator](), entries: () => [][Symbol.iterator]() });
    try {
      Object.defineProperty(window.Document.prototype, "fonts", { get() { return fonts; }, configurable: true });
    } catch (e) {
      /* leave as is */
    }
  }
  if (window.visualViewport === undefined) {
    const vv = new window.EventTarget();
    Object.defineProperties(vv, {
      width: { get: () => window.innerWidth }, height: { get: () => window.innerHeight }, scale: { value: 1 },
      offsetLeft: { value: 0 }, offsetTop: { value: 0 }, pageLeft: { get: () => registry.scroll.x }, pageTop: { get: () => registry.scroll.y },
    });
    defGlobal("visualViewport", vv);
  }
  tryDef(window.HTMLImageElement.prototype, "decode", function decode() { return Promise.resolve(); });
  if (missing("AnimationEvent")) {
    defGlobal("AnimationEvent", class AnimationEvent extends window.Event {
      constructor(type, init = {}) { super(type, init); this.animationName = init.animationName || ""; this.elapsedTime = init.elapsedTime || 0; this.pseudoElement = init.pseudoElement || ""; }
    });
  }
  if (missing("TransitionEvent")) {
    defGlobal("TransitionEvent", class TransitionEvent extends window.Event {
      constructor(type, init = {}) { super(type, init); this.propertyName = init.propertyName || ""; this.elapsedTime = init.elapsedTime || 0; this.pseudoElement = init.pseudoElement || ""; }
    });
  }
  if (missing("DataTransfer")) {
    defGlobal("DataTransfer", class DataTransfer {
      constructor() { this.dropEffect = "none"; this.effectAllowed = "uninitialized"; this.files = []; this.items = []; this.types = []; this._data = new Map(); }
      setData(type, value) { this._data.set(String(type), String(value)); if (!this.types.includes(String(type))) this.types.push(String(type)); }
      getData(type) { return this._data.get(String(type)) || ""; }
      clearData(type) { if (type === undefined) { this._data.clear(); this.types.length = 0; } else { this._data.delete(String(type)); this.types = this.types.filter((t) => t !== String(type)); } }
      setDragImage() {}
    });
  }
  if (missing("DragEvent")) {
    defGlobal("DragEvent", class DragEvent extends window.MouseEvent {
      constructor(type, init = {}) { super(type, init); this.dataTransfer = init.dataTransfer || null; }
    });
  }
  if (missing("ClipboardEvent")) {
    defGlobal("ClipboardEvent", class ClipboardEvent extends window.Event {
      constructor(type, init = {}) { super(type, init); this.clipboardData = init.clipboardData || null; }
    });
  }
  // Web Crypto: hashing and signing are done by Node's own implementation; answers are copied into this realm.
  if (window.crypto && window.crypto.subtle === undefined && typeof host.subtle === "function" && window.isSecureContext) {
    const subtle = {};
    for (const m of ["digest", "generateKey", "importKey", "exportKey", "sign", "verify", "encrypt", "decrypt", "deriveBits", "deriveKey", "wrapKey", "unwrapKey"]) {
      subtle[m] = (...a) =>
        new Promise((resolve, reject) => {
          let p;
          try {
            p = host.subtle(m, a);
          } catch (e) {
            reject(new TypeError(String((e && e.message) || e)));
            return;
          }
          p.then(
            (r) => {
              if (Object.prototype.toString.call(r) === "[object ArrayBuffer]") {
                const copy = new Uint8Array(r.byteLength);
                copy.set(new Uint8Array(r));
                resolve(copy.buffer);
              } else resolve(r);
            },
            (e) => reject(new window.DOMException(String((e && e.message) || e), (e && e.name) || "OperationError")),
          );
        });
    }
    def(window.crypto, "subtle", subtle);
  }
  // autofocus: the first element that asks for focus gets it once the document is parsed
  origAdd.call(document, "DOMContentLoaded", () => {
    try {
      if (document.activeElement && document.activeElement !== document.body) return;
      const el = document.querySelector("[autofocus]");
      if (el && typeof el.focus === "function" && !el.disabled) el.focus();
    } catch (e) {
      /* ignore */
    }
  }, { once: true });

  // transitionend / animationend. There is no rendering here, so nothing ever "finishes" by itself; code that
  // waits for these events (closing a modal, removing a toast) would wait forever. When the page listens for
  // them, an element whose class/style just changed and whose CSS declares a duration gets the event after
  // that duration (in virtual time). Pages without such listeners pay nothing.
  const timeList = (text) => (String(text || "").match(/(\d*\.?\d+)(ms|s)\b/g) || []).map((t) => (t.endsWith("ms") ? parseFloat(t) : parseFloat(t) * 1000));
  const motionPending = new WeakMap();
  const motionFor = (el) => {
    if (!el || el.nodeType !== 1 || !el.isConnected) return;
    let cs;
    try {
      cs = window.getComputedStyle(el);
    } catch (e) {
      return;
    }
    const pending = motionPending.get(el) || {};
    // transitions: longest duration + delay of the declared list
    let tTimes = timeList(cs.transitionDuration);
    let tDelay = timeList(cs.transitionDelay);
    let tProp = String(cs.transitionProperty || "").split(",")[0].trim();
    if (!tTimes.length && cs.transition) {
      for (const part of String(cs.transition).split(",")) {
        const t = timeList(part);
        if (t.length) tTimes.push(t[0]);
        if (t.length > 1) tDelay.push(t[1]);
        if (!tProp) tProp = (part.trim().split(/\s+/).find((w) => /^[a-z-]+$/i.test(w) && !/^(ease|linear|step|cubic|all|none|allow-discrete|normal)/i.test(w)) || "");
      }
    }
    const tTotal = Math.max(0, ...tTimes) + Math.max(0, ...tDelay);
    if (tTotal > 0 && String(cs.transitionProperty || "") !== "none" && !pending.t) {
      pending.t = window.setTimeout(() => {
        pending.t = 0;
        if (el.isConnected) el.dispatchEvent(new window.TransitionEvent("transitionend", { bubbles: true, cancelable: true, propertyName: tProp || "all", elapsedTime: Math.max(0, ...tTimes) / 1000 }));
      }, tTotal + 1);
    }
    // animations: start now, end after duration x iterations (finite only)
    let aName = String(cs.animationName || "").split(",")[0].trim();
    let aTimes = timeList(cs.animationDuration);
    let aDelay = timeList(cs.animationDelay);
    let aCount = String(cs.animationIterationCount || "1").split(",")[0].trim();
    if ((!aName || aName === "none") && cs.animation && cs.animation !== "none") {
      const first = String(cs.animation).split(",")[0];
      const t = timeList(first);
      aTimes = t.slice(0, 1);
      aDelay = t.slice(1, 2);
      if (/\binfinite\b/.test(first)) aCount = "infinite";
      aName = first.trim().split(/\s+/).find((w) => /^[a-z_][\w-]*$/i.test(w) && !/^(ease|linear|step|cubic|infinite|normal|reverse|alternate|forwards|backwards|both|none|running|paused|ease-in|ease-out|ease-in-out)/i.test(w)) || "";
    }
    if (aName && aName !== "none" && aTimes.length && aTimes[0] > 0 && pending.a !== aName) {
      pending.a = aName;
      const iterations = aCount === "infinite" ? Infinity : Math.max(1, parseFloat(aCount) || 1);
      window.setTimeout(() => {
        if (el.isConnected) el.dispatchEvent(new window.AnimationEvent("animationstart", { bubbles: true, cancelable: true, animationName: aName, elapsedTime: 0 }));
      }, (aDelay[0] || 0) + 0);
      if (Number.isFinite(iterations)) {
        window.setTimeout(() => {
          if (pending.a === aName) pending.a = "";
          if (el.isConnected) el.dispatchEvent(new window.AnimationEvent("animationend", { bubbles: true, cancelable: true, animationName: aName, elapsedTime: (aTimes[0] * iterations) / 1000 }));
        }, (aDelay[0] || 0) + aTimes[0] * iterations + 1);
      }
    }
    motionPending.set(el, pending);
  };
  try {
    new window.MutationObserver((records) => {
      if (!registry.motionListeners) return;
      const seen = new Set();
      for (const r of records) {
        if (seen.size >= 40) break;
        if (r.type === "attributes") seen.add(r.target);
        else for (const n of r.addedNodes) if (n.nodeType === 1 && seen.size < 40) seen.add(n);
      }
      for (const el of seen) motionFor(el);
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open", "aria-hidden", "aria-expanded", "data-state", "data-open", "data-show"] });
  } catch (e) {
    /* no observer: no emulation */
  }

  return registry;
}

module.exports = { install, source: "(" + install.toString() + ")" };
