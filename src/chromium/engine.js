"use strict";
/*
 * Chromium engine: the same Session pipeline, on a real browser.
 * Used when the light engine reports that it cannot render a page faithfully (or when asked for explicitly).
 * Talks CDP over a pipe; input goes through Chromium's own input pipeline (trusted events, real hit-testing).
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { launch } = require("./cdp");
const { findChromium } = require("./find");
const agentLib = require("../inpage/agent");
const { typeText } = require("../typing");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VERSION_TOKEN = String(require("../../package.json").version || "0").split(".").slice(0, 2).join(".");
const DEFAULT_BLOCK = ["*google-analytics.com*", "*googletagmanager.com*", "*doubleclick.net*", "*googlesyndication.com*", "*connect.facebook.net*", "*hotjar.com*", "*clarity.ms*", "*segment.io*", "*mixpanel.com*", "*amplitude.com*", "*fullstory.com*", "*scorecardresearch.com*", "*amazon-adsystem.com*", "*taboola.com*", "*outbrain.com*", "*bat.bing.com*"];

/** Runs in every document before its scripts: bookkeeping the agent library needs + the library itself. */
function pageInit(AGENT) {
  if (window.__emet_a) return;
  const registry = { listeners: new WeakMap(), closedShadow: new WeakMap(), shadowHosts: new Set(), modal: new Set(), popoverOpen: new WeakSet(), scroll: { x: 0, y: 0 } };
  const ET = EventTarget.prototype;
  const add = ET.addEventListener;
  ET.addEventListener = function addEventListener(type, listener, options) {
    try {
      if (listener && this && typeof this === "object" && typeof type === "string") {
        let set = registry.listeners.get(this);
        if (!set) registry.listeners.set(this, (set = new Set()));
        set.add(type);
      }
    } catch (e) {
      /* never interfere with the page */
    }
    return add.call(this, type, listener, options);
  };
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function attachShadow(init) {
    const root = attach.call(this, init);
    if (init && init.mode === "closed") registry.closedShadow.set(this, root);
    registry.shadowHosts.add(this);
    return root;
  };
  const DP = HTMLDialogElement.prototype;
  const showModal = DP.showModal;
  DP.showModal = function () {
    const r = showModal.apply(this, arguments);
    registry.modal.add(this);
    return r;
  };
  addEventListener("close", (e) => registry.modal.delete(e.target), true);
  // Timers the page has scheduled for the near future. After a click that has shown no effect yet, the engine waits
  // only as long as such a timer (or animation frame) is pending: a page with nothing scheduled cannot react later.
  // Every timer also remembers when the chain of timers it belongs to was started, so that "this action scheduled
  // something" can be told from a loop that has been ticking since the page loaded.
  const pending = new Map(); // timer id -> { at: time it is due, root: start of its chain }
  let chain = 0; // while a timer callback runs: the start of its chain
  let frames = 0;
  try {
    const st = window.setTimeout, ct = window.clearTimeout, si = window.setInterval, raf = window.requestAnimationFrame, caf = window.cancelAnimationFrame;
    const inChain = (fn, root, before) =>
      function () {
        if (before) before();
        const outer = chain;
        chain = root;
        try {
          return fn.apply(this, arguments);
        } finally {
          chain = outer;
        }
      };
    window.setTimeout = function setTimeout(fn, delay, ...args) {
      const d = Number(delay) || 0;
      const root = chain || Date.now();
      let id = 0;
      const run = typeof fn === "function" ? inChain(fn, root, () => pending.delete(id)) : fn;
      id = st.call(window, run, delay, ...args);
      if (d <= 12000) pending.set(id, { at: Date.now() + d, root });
      return id;
    };
    window.clearTimeout = function clearTimeout(id) {
      pending.delete(id);
      return ct.call(window, id);
    };
    window.setInterval = function setInterval(fn, delay, ...args) {
      // what an interval schedules belongs to the interval, not to whatever the user did in the meantime
      return si.call(window, typeof fn === "function" ? inChain(fn, chain || Date.now()) : fn, delay, ...args);
    };
    if (typeof raf === "function") {
      const live = new Set();
      window.requestAnimationFrame = function requestAnimationFrame(cb) {
        let id = 0;
        const run = typeof cb === "function" ? inChain(cb, chain || Date.now()) : cb;
        id = raf.call(window, function (t) { live.delete(id); frames = live.size; return run(t); });
        live.add(id);
        frames = live.size;
        return id;
      };
      window.cancelAnimationFrame = function cancelAnimationFrame(id) {
        live.delete(id);
        frames = live.size;
        return caf.call(window, id);
      };
    }
  } catch (e) {
    /* leave the page's timers alone */
  }
  const rec = { seq: 0, on: false, texts: [], invalid: [], muts: 0, t0: 0 };
  const mo = new MutationObserver((records) => {
    rec.seq += records.length;
    if (!rec.on) return;
    rec.muts += records.length;
    for (const r of records) {
      if (rec.texts.length >= 60) break;
      if (r.type === "childList") {
        for (const n of r.addedNodes) {
          const t = ((n.nodeType === 3 ? n.data : n.nodeType === 1 && !/^(SCRIPT|STYLE|TEMPLATE)$/.test(n.nodeName) ? n.textContent : "") || "").replace(/\s+/g, " ").trim();
          if (t) rec.texts.push({ node: n, text: t.slice(0, 200) });
        }
      } else if (r.type === "characterData") {
        const t = String(r.target.data || "").replace(/\s+/g, " ").trim();
        if (t) rec.texts.push({ node: r.target, text: t.slice(0, 200), data: true });
      }
    }
  });
  mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const api = AGENT(window, { layout: true, registry });
  addEventListener(
    "invalid",
    (e) => {
      const el = e.target;
      try {
        rec.invalid.push({ name: (el.getAttribute && (el.getAttribute("name") || el.id)) || "", message: api.validationMessage(el), label: api.nameOf(el) });
      } catch (err) {
        rec.invalid.push({ name: "", message: "invalid value", label: "" });
      }
    },
    true,
  );
  api.rec = {
    seq: () => rec.seq + "|" + document.readyState,
    texts: () => rec.muts, // DOM changes seen since recording started
    // ms until the next timer of the page is due (0 = an animation frame is pending, -1 = nothing is scheduled)
    due: () => {
      const now = Date.now();
      let next = -1;
      for (const [id, t] of pending) {
        if (t.at < now - 250) pending.delete(id); // a string handler that already ran
        else if (t.at - now <= 5000 && (next === -1 || t.at - now < next)) next = Math.max(0, t.at - now);
      }
      return frames > 0 ? 0 : next;
    },
    // ms until the next timer that was scheduled since recording started (by the action itself), -1 = none
    dueOwn: () => {
      const now = Date.now();
      let next = -1;
      for (const [id, t] of pending) {
        if (t.at < now - 250) pending.delete(id);
        else if (t.root >= rec.t0 && (next === -1 || t.at - now < next)) next = Math.max(0, t.at - now);
      }
      return next;
    },
    start: () => {
      rec.on = true;
      rec.texts = [];
      rec.invalid = [];
      rec.muts = 0;
      rec.t0 = Date.now();
      return true;
    },
    stop: () => {
      rec.on = false;
      // "gone": text that was put on the page during the action and is not shown any more (a toast, a flash message)
      const texts = [];
      const gone = [];
      for (const e of rec.texts) {
        texts.push(e.text);
        let there = false;
        try {
          there = e.node.isConnected && (!e.data || String(e.node.data || "").replace(/\s+/g, " ").trim().slice(0, 200) === e.text) && api.nodeVisible(e.node);
        } catch (err) {
          there = false;
        }
        if (!there && gone.indexOf(e.text) === -1) gone.push(e.text);
      }
      let notices = [];
      try {
        notices = api.noticesIn(rec.texts.map((e) => e.node));
      } catch (e) {
        notices = [];
      }
      const out = { texts, gone, notices, invalid: rec.invalid };
      rec.texts = [];
      rec.invalid = [];
      return out;
    },
  };
  Object.defineProperty(window, "__emet_a", { value: api, enumerable: false, configurable: false, writable: false });
}
const INIT_SOURCE = `(${pageInit.toString()})(${agentLib.source});`;

const KEYS = {
  Enter: [13, "Enter", "\r"], Tab: [9, "Tab", ""], Escape: [27, "Escape", ""], Backspace: [8, "Backspace", ""], Delete: [46, "Delete", ""],
  ArrowUp: [38, "ArrowUp", ""], ArrowDown: [40, "ArrowDown", ""], ArrowLeft: [37, "ArrowLeft", ""], ArrowRight: [39, "ArrowRight", ""],
  Home: [36, "Home", ""], End: [35, "End", ""], PageUp: [33, "PageUp", ""], PageDown: [34, "PageDown", ""], " ": [32, "Space", " "],
  Shift: [16, "ShiftLeft", ""], Control: [17, "ControlLeft", ""], Alt: [18, "AltLeft", ""], Meta: [91, "MetaLeft", ""],
};
const KEY_ALIASES = { Space: " ", Spacebar: " ", Esc: "Escape", Return: "Enter", Del: "Delete", Up: "ArrowUp", Down: "ArrowDown", Left: "ArrowLeft", Right: "ArrowRight", Ctrl: "Control", Cmd: "Meta", Command: "Meta", Option: "Alt" };
const MOD_BITS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

function netErrorCode(text) {
  const t = String(text || "");
  if (/TIMED_OUT|timeout/i.test(t)) return "timeout";
  if (/NAME_NOT_RESOLVED/i.test(t)) return "dns_error";
  if (/CONNECTION_REFUSED/i.test(t)) return "connection_refused";
  if (/CONNECTION_RESET|EMPTY_RESPONSE|CONNECTION_CLOSED/i.test(t)) return "connection_reset";
  if (/CERT|SSL/i.test(t)) return "tls_error";
  if (/TOO_MANY_REDIRECTS/i.test(t)) return "redirect_error";
  return "network_error";
}

class ChromiumEngine {
  constructor(options = {}) {
    this.kind = "chromium";
    this.options = { navTimeoutMs: 30000, settleTimeoutMs: 8000, longRequestMs: 4000, quietMs: 60, dialogs: "accept", promptText: null, blockTrackers: true, headless: true, ...options };
    this.executable = findChromium(options.chromePath);
    this.seq = 0;
    this.logs = { net: [], console: [], jsErrors: [], dialogs: [], invalid: [], notes: [] };
    this.requests = new Map();
    this.docs = new Map(); // loaderId -> { url, method, status, chain, error }
    this.stats = { navigations: 0, requests: 0, bytes: 0, blocked: 0, virtualMs: 0 };
    this.page = { url: "about:blank", status: 0, loaderId: null, method: "GET", contentType: "" };
    this.navSeq = 0; // increments on every committed cross-document navigation
    this.navStarted = 0;
    this.loadSeq = 0;
    this.sameDocSeq = 0;
    this.download = null;
    this.pendingNav = null;
    this.trail = []; // committed main-frame documents: { seq, loaderId, url }
    this._snapshot = null; // snapshot mode (layout checks): the document to answer the next navigation with
    this.peakPss = 0;
    this.closed = false;
    this.started = false;
  }

  _log(channel, entry) {
    entry.seq = ++this.seq;
    if (channel === "net" && !/^(GET|HEAD|OPTIONS)$/i.test(entry.method)) {
      this.sentNonGet = true;
      this.lastWriteSeq = entry.seq;
    }
    this.logs[channel].push(entry);
    if (this.logs[channel].length > 2000) this.logs[channel].splice(0, 500);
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

  async start() {
    if (this.started) return;
    if (!this.executable) throw new Error("no Chromium/Chrome binary found (set EMET_CHROME)");
    this.profile = fs.mkdtempSync(path.join(os.tmpdir(), "emet-chrome-"));
    // A fresh profile with the browser's own background services turned off. Without this, typing into a
    // text field makes Chrome download a spell-check dictionary from a Google host (seen in its network log).
    try {
      fs.mkdirSync(path.join(this.profile, "Default"), { recursive: true });
      fs.writeFileSync(
        path.join(this.profile, "Default", "Preferences"),
        JSON.stringify({
          browser: { enable_spellchecking: false, check_default_browser: false },
          spellcheck: { dictionaries: [], dictionary: "", use_spelling_service: false },
          translate: { enabled: false },
          credentials_enable_service: false,
          credentials_enable_autosignin: false,
          // password_manager_leak_detection: submitting a login form must never send anything to a leak-check service
          profile: { password_manager_enabled: false, password_manager_leak_detection: false, default_content_setting_values: { notifications: 2, geolocation: 2 } },
          safebrowsing: { enabled: false },
          search: { suggest_enabled: false },
          alternate_error_pages: { enabled: false },
          dns_prefetching: { enabled: false },
          net: { network_prediction_options: 2 },
          autofill: { profile_enabled: false, credit_card_enabled: false },
          signin: { allowed: false },
        }),
      );
    } catch {
      /* the flags below still apply */
    }
    const isShell = /headless[-_]shell/.test(this.executable);
    const args = [
      this.options.headless ? (isShell ? "--headless" : "--headless=new") : "",
      "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-component-update", "--disable-default-apps",
      "--disable-extensions", "--disable-sync", "--metrics-recording-only", "--mute-audio", "--no-pings", "--disable-domain-reliability", "--disable-client-side-phishing-detection", "--safebrowsing-disable-auto-update", "--disable-gpu", "--hide-scrollbars", "--disable-dev-shm-usage",
      "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,CalculateNativeWinOcclusion,PasswordLeakDetection,PasswordManagerOnboarding,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater", "--disable-popup-blocking",
      "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
      "--blink-settings=imagesEnabled=false", `--user-data-dir=${this.profile}`,
      `--window-size=${(this.options.viewport && this.options.viewport.width) || 1280},${(this.options.viewport && this.options.viewport.height) || 800}`,
      "about:blank",
    ].filter(Boolean);
    // Chromium's own sandbox stays on unless we are root, where Chromium refuses to start with it.
    if (typeof process.getuid === "function" && process.getuid() === 0) args.unshift("--no-sandbox");
    if (this.options.proxy) args.push(`--proxy-server=${this.options.proxy}`);
    // extra flags for debugging, e.g. EMET_CHROME_ARGS="--log-net-log=/tmp/net.json"
    if (process.env.EMET_CHROME_ARGS) args.push(...process.env.EMET_CHROME_ARGS.split(/\s+/).filter(Boolean));
    const { child, cdp } = launch(this.executable, args);
    this.child = child;
    this.cdp = cdp;
    this.started = true;
    cdp.on("close", () => {
      this.closed = true;
    });
    const { targetInfos } = await cdp.send("Target.getTargets");
    let target = targetInfos.find((t) => t.type === "page");
    if (!target) target = { targetId: (await cdp.send("Target.createTarget", { url: "about:blank" })).targetId };
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    this.sid = sessionId;
    this._wire();
    const S = (m, p) => this.send(m, p);
    await Promise.all([S("Page.enable"), S("Runtime.enable"), S("Network.enable"), S("Page.setLifecycleEventsEnabled", { enabled: true })]);
    const tree = await S("Page.getFrameTree");
    this.mainFrame = tree.frameTree.frame.id;
    await S("Page.addScriptToEvaluateOnNewDocument", { source: INIT_SOURCE, runImmediately: true });
    await S("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
    const ua = (await cdp.send("Browser.getVersion")).userAgent.replace(/HeadlessChrome/, "Chrome");
    this.userAgent = this.options.userAgent || ua + ` Emet/${VERSION_TOKEN} (+agent-browser; chromium)`;
    await S("Emulation.setUserAgentOverride", { userAgent: this.userAgent });
    if (this.options.blockTrackers) await S("Network.setBlockedURLs", { urls: DEFAULT_BLOCK.concat((this.options.block || []).map((b) => `*${b}*`)) });
    try {
      await cdp.send("Browser.setDownloadBehavior", { behavior: "deny", eventsEnabled: true });
    } catch {
      /* older builds */
    }
    if (this.options.snapshotMode) {
      await S("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
      if (this.options.viewport && this.options.viewport.width) {
        await S("Emulation.setDeviceMetricsOverride", { width: this.options.viewport.width, height: this.options.viewport.height || 800, deviceScaleFactor: 1, mobile: false }).catch(() => {});
      }
    }
    this.sampler = setInterval(() => this._samplePss(), 200);
    this.sampler.unref();
  }

  /**
   * Snapshot mode (used for layout checks): show the given HTML as the document at `url`, without asking the server
   * for it. Only style sheets, fonts and images are fetched (GET); scripts, frames and every other request are refused.
   */
  async loadSnapshot(url, html) {
    if (!this.options.snapshotMode) throw new Error("loadSnapshot needs snapshotMode");
    if (!/^https?:/i.test(url)) return { ok: false, committed: false, url, error: { code: "unsupported_url", message: "only http(s) pages can be checked" } };
    // the same address with only another #fragment would not load a new document: step aside first
    const bare = (u) => String(u || "").split("#")[0];
    if (bare(this.page.url) === bare(url) && this.page.url !== url) await this.send("Page.navigate", { url: "about:blank" }).catch(() => {});
    this._snapshot = { html, used: false };
    try {
      return await this.navigate({ url, method: "GET", source: "snapshot" });
    } finally {
      this._snapshot = null;
    }
  }

  send(method, params) {
    return this.cdp.send(method, params, this.sid);
  }

  _wire() {
    const cdp = this.cdp;
    const mine = (sid) => sid === this.sid;
    cdp.on("Fetch.requestPaused", (p, sid) => {
      if (!mine(sid)) return;
      const reply = (method, params) => this.send(method, { requestId: p.requestId, ...params }).catch(() => {});
      if (p.resourceType === "Document") {
        const snap = this._snapshot;
        if (p.frameId === this.mainFrame && snap && !snap.used) {
          snap.used = true;
          return void reply("Fetch.fulfillRequest", {
            responseCode: 200,
            responseHeaders: [
              { name: "content-type", value: "text/html; charset=utf-8" },
              { name: "cache-control", value: "no-store" },
              { name: "content-security-policy", value: "script-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'" },
            ],
            body: Buffer.from(snap.html, "utf8").toString("base64"),
          });
        }
        // frames, or anything the snapshot tries to navigate to: an empty document, nothing is fetched
        return void reply("Fetch.fulfillRequest", { responseCode: 200, responseHeaders: [{ name: "content-type", value: "text/html" }], body: "" });
      }
      const method = String((p.request && p.request.method) || "GET").toUpperCase();
      if (method === "GET" && /^(Stylesheet|Font|Image)$/.test(p.resourceType)) return void reply("Fetch.continueRequest", {});
      return void reply("Fetch.failRequest", { errorReason: "BlockedByClient" });
    });
    cdp.on("Network.requestWillBeSent", (p, sid) => {
      if (!mine(sid)) return;
      const isDoc = p.type === "Document" && p.frameId === this.mainFrame;
      if (p.redirectResponse) {
        const prev = this.requests.get(p.requestId);
        if (prev) this._finish(prev, null, p.redirectResponse.status);
        if (isDoc) {
          const d = this.docs.get(p.loaderId) || { chain: [] };
          d.chain.push({ url: p.redirectResponse.url, status: p.redirectResponse.status, via: "redirect" });
          this.docs.set(p.loaderId, d);
        }
      }
      const kind = p.type === "XHR" ? "xhr" : p.type === "Fetch" ? "fetch" : isDoc ? "document" : String(p.type || "other").toLowerCase();
      const rec = this._log("net", { kind, rtype: p.type || "Other", method: p.request.method, url: p.request.url, status: 0, error: null, done: false, t0: performance.now(), tResp: 0, endSeq: 0, bytes: 0, requestId: p.requestId, stream: p.type === "EventSource" || p.type === "WebSocket" });
      this.requests.set(p.requestId, rec);
      this.stats.requests++;
      if (isDoc) {
        const d = this.docs.get(p.loaderId) || { chain: [] };
        d.url = p.request.url;
        d.method = p.request.method;
        this.docs.set(p.loaderId, d);
        this.navStarted++;
      }
    });
    // completion events may arrive on a worker's session: match them by request id, not by session
    cdp.on("Network.responseReceived", (p, sid) => {
      const rec = this.requests.get(p.requestId);
      if (!rec && !mine(sid)) return;
      if (rec) {
        rec.status = p.response.status;
        rec.contentType = p.response.mimeType;
        rec.tResp = performance.now();
      }
      if (p.type === "Document" && p.frameId === this.mainFrame) {
        const d = this.docs.get(p.loaderId) || { chain: [] };
        d.status = p.response.status;
        d.url = p.response.url;
        d.contentType = p.response.mimeType;
        this.docs.set(p.loaderId, d);
      }
    });
    cdp.on("Network.loadingFinished", (p) => {
      const rec = this.requests.get(p.requestId);
      if (rec) {
        rec.bytes = p.encodedDataLength || 0;
        this.stats.bytes += rec.bytes;
        this._finish(rec);
      }
    });
    cdp.on("Network.loadingFailed", (p) => {
      const rec = this.requests.get(p.requestId);
      if (rec) {
        if (p.blockedReason) {
          rec.blocked = true;
          this.stats.blocked++;
        }
        this._finish(rec, p.canceled ? "canceled" : p.errorText || "failed");
        if (rec.kind === "document") {
          for (const d of this.docs.values()) if (d.url === rec.url && !d.status) d.error = p.errorText;
        }
      }
    });
    cdp.on("Page.frameNavigated", (p, sid) => {
      if (!mine(sid) || p.frame.id !== this.mainFrame) return;
      this.navSeq++;
      this.stats.navigations++;
      const d = this.docs.get(p.frame.loaderId) || {};
      this.trail.push({ seq: this.navSeq, loaderId: p.frame.loaderId, url: p.frame.url, status: d.status || 0 });
      if (this.trail.length > 40) this.trail.splice(0, 20);
      this.page = { url: p.frame.url + (p.frame.urlFragment || ""), status: d.status || (p.frame.url.startsWith("http") ? 0 : 200), loaderId: p.frame.loaderId, method: d.method || "GET", contentType: p.frame.mimeType || "", unreachable: p.frame.unreachableUrl || null };
    });
    cdp.on("Page.navigatedWithinDocument", (p, sid) => {
      if (!mine(sid) || p.frameId !== this.mainFrame) return;
      this.page.url = p.url;
      this.sameDocSeq++;
    });
    cdp.on("Page.lifecycleEvent", (p, sid) => {
      if (!mine(sid) || p.frameId !== this.mainFrame) return;
      if (p.name === "load") this.loadSeq++;
    });
    cdp.on("Page.javascriptDialogOpening", (p, sid) => {
      if (!mine(sid)) return;
      const accept = this.options.dialogs !== "dismiss" || p.type === "alert" || p.type === "beforeunload";
      const promptText = p.type === "prompt" ? (this.options.promptText !== null ? this.options.promptText : p.defaultPrompt || "") : undefined;
      this._log("dialogs", { kind: p.type, message: String(p.message).slice(0, 2000), response: p.type === "alert" ? null : p.type === "prompt" ? (accept ? promptText : null) : accept });
      this.send("Page.handleJavaScriptDialog", { accept, promptText }).catch(() => {});
    });
    cdp.on("Runtime.exceptionThrown", (p, sid) => {
      if (!mine(sid)) return;
      const d = p.exceptionDetails || {};
      const msg = (d.exception && (d.exception.description || d.exception.value)) || d.text || "script error";
      this._log("jsErrors", { message: String(msg).split("\n")[0].replace(/^Uncaught (\(in promise\) )?/, "").replace(/^[A-Za-z]*Error: /, "").slice(0, 500), where: d.url || "" });
    });
    cdp.on("Runtime.consoleAPICalled", (p, sid) => {
      if (!mine(sid) || (p.type !== "error" && p.type !== "warning")) return;
      this._log("console", { level: p.type === "warning" ? "warn" : "error", text: (p.args || []).map((a) => a.value !== undefined ? String(a.value) : a.description || "").join(" ").slice(0, 500) });
    });
    const onDownload = (p) => {
      this.download = { url: p.url, filename: p.suggestedFilename || "", contentType: "", bytes: 0 };
    };
    cdp.on("Browser.downloadWillBegin", onDownload);
    cdp.on("Page.downloadWillBegin", (p, sid) => mine(sid) && onDownload(p));
    cdp.on("Target.attachedToTarget", (p) => {
      // workers and other child targets: watch their network so their requests are seen to finish
      if (!p.sessionId || p.sessionId === this.sid) return;
      // a worker's own script is fetched by the worker target: once the worker exists, that request is done
      const url = p.targetInfo && p.targetInfo.url;
      if (url) for (const rec of this.requests.values()) if (!rec.done && rec.url === url) this._finish(rec, null, rec.status || 200);
      cdp.send("Network.enable", {}, p.sessionId).catch(() => {});
      cdp.send("Runtime.runIfWaitingForDebugger", {}, p.sessionId).catch(() => {});
    });
  }
  _finish(rec, error, status) {
    if (rec.done) return;
    rec.done = true;
    rec.endSeq = ++this.seq;
    if (status) rec.status = status;
    if (error) rec.error = error === "canceled" ? null : String(error);
    if (error === "canceled") rec.canceled = true;
    rec.ms = Math.round(performance.now() - rec.t0);
  }
  _netPending() {
    let n = 0;
    const now = performance.now();
    for (const rec of this.requests.values()) {
      if (rec.done || rec.stream) continue;
      if (now - rec.t0 > this.options.longRequestMs) continue;
      // Requests owned by another target (worker scripts) never report "finished" on the page session, and
      // beacons/pings are fire-and-forget: neither may hold the page back for long.
      if ((rec.rtype === "Other" || rec.rtype === "Ping" || rec.rtype === "Preflight") && now - rec.t0 > 400) continue;
      if (rec.tResp && now - rec.tResp > 1200) continue; // headers arrived long ago: a streaming body
      n++;
    }
    return n;
  }

  // ------------------------------------------------------------------ in-page calls
  async evaluate(expression, { awaitPromise = false } = {}) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise, userGesture: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error((d.exception && d.exception.description) || d.text || "evaluation failed");
    }
    return r.result ? r.result.value : undefined;
  }
  async call(name, ...args) {
    const expr = `(()=>{const a=window.__emet_a;if(!a)return {__missing:true};const r=a[${JSON.stringify(name)}](...${JSON.stringify(args)});return r===undefined?null:r})()`;
    let v;
    try {
      v = await this.evaluate(expr);
    } catch (e) {
      if (/Cannot find context|Execution context was destroyed|Inspected target navigated/i.test(e.message)) {
        await sleep(50);
        v = await this.evaluate(expr);
      } else throw e;
    }
    if (v && v.__missing) {
      await this.evaluate(INIT_SOURCE);
      v = await this.evaluate(expr);
    }
    return v;
  }
  helper(name, ...args) {
    return this.call("helper", name, ...args);
  }
  async _rec(method) {
    try {
      return await this.evaluate(`(()=>{const a=window.__emet_a;return a&&a.rec?a.rec.${method}():null})()`);
    } catch {
      return null;
    }
  }
  async startRecording() {
    this.download = null;
    await this._rec("start");
  }
  async stopRecording() {
    const r = await this._rec("stop");
    if (!r) return { texts: [], gone: [], notices: [] };
    for (const v of r.invalid || []) this._log("invalid", v);
    return { texts: r.texts || [], gone: r.gone || [], notices: r.notices || [] };
  }

  // ------------------------------------------------------------------ waiting
  /** Network idle + load finished + DOM quiet. Real time (Chromium keeps its own clock). */
  async settle({ timeoutMs = this.options.settleTimeoutMs, navBefore = this.navSeq, load = false, startedBefore = this.navStarted, loadBefore = this.loadSeq } = {}) {
    const t0 = performance.now();
    let last = null;
    let quietSince = performance.now();
    const info = { settled: false, reason: "", realMs: 0 };
    await sleep(15);
    for (;;) {
      if (this.closed) {
        info.reason = "browser-gone";
        break;
      }
      const now = performance.now();
      if (now - t0 > timeoutMs) {
        info.reason = "timeout";
        info.pending = { network: this._netPending() };
        break;
      }
      const navigating = this.navStarted > startedBefore && this.navSeq === navBefore && !this.download && now - t0 < 3000;
      const loading = (this.navSeq > navBefore || load) && this.loadSeq === loadBefore && now - t0 < timeoutMs;
      let seq = null;
      try {
        seq = await this._rec("seq");
      } catch {
        seq = null;
      }
      const busy = navigating || loading || this._netPending() > 0 || seq === null || !/\|complete$/.test(String(seq));
      if (busy || seq !== last) {
        last = seq;
        quietSince = performance.now();
        await sleep(busy ? 12 : 8);
        continue;
      }
      if (performance.now() - quietSince >= this.options.quietMs) {
        info.settled = true;
        info.reason = "quiet";
        break;
      }
      await sleep(10);
    }
    info.realMs = Math.round(performance.now() - t0);
    return info;
  }

  /**
   * After an action that has shown no sign of life yet: wait (bounded) for the first sign: a DOM change, a request,
   * a dialog, a navigation. Returns at once when something already happened since `since`.
   */
  async waitForActivity({ since = 0, timeoutMs = 1500 } = {}) {
    const t0 = performance.now();
    const navBefore = this.navSeq, sameBefore = this.sameDocSeq, startedBefore = this.navStarted;
    const busy = () =>
      this.navSeq !== navBefore || this.sameDocSeq !== sameBefore || this.navStarted !== startedBefore || Boolean(this.pendingNav) || Boolean(this.download) ||
      this.logs.net.some((e) => e.seq > since) || this.logs.dialogs.some((e) => e.seq > since) || this.logs.jsErrors.some((e) => e.seq > since) || this.logs.invalid.some((e) => e.seq > since);
    let seq0 = null;
    try {
      seq0 = await this._rec("texts");
    } catch {
      seq0 = null;
    }
    if (busy() || seq0 === null || seq0 > 0) {
      // Something has happened already. A page that first shows "Processing…" (or just disables the button) and the
      // outcome a moment later has a timer of its own pending: wait for timers that this action started, inside the
      // same window. Loops that were ticking before the action do not count.
      let waited = false;
      for (;;) {
        const left = timeoutMs - (performance.now() - t0);
        let due = -1;
        try {
          due = await this._rec("dueOwn");
        } catch {
          due = -1; // the document is being replaced
        }
        if (due === null || due < 0 || due > left || this.closed || this.pendingNav) break;
        await sleep(Math.min(due + 15, Math.max(left, 0)));
        waited = true;
      }
      return { activity: waited, waited_ms: Math.round(performance.now() - t0) };
    }
    let idle = 0;
    while (performance.now() - t0 < timeoutMs) {
      // wait only while the page has something scheduled; two idle looks in a row mean nothing will come
      const due = await this._rec("due");
      if (due === null || due < 0 || due > timeoutMs - (performance.now() - t0)) {
        if (++idle >= 2) break;
      } else idle = 0;
      await sleep(idle ? 25 : Math.min(Math.max(due + 12, 20), 80));
      if (this.closed) break;
      if (busy()) return { activity: true, waited_ms: Math.round(performance.now() - t0) };
      let n = 0;
      try {
        n = await this._rec("texts");
      } catch {
        n = 1; // the document is being replaced
      }
      if (n > 0 || n === null) return { activity: true, waited_ms: Math.round(performance.now() - t0) };
    }
    return { activity: false, waited_ms: Math.round(performance.now() - t0) };
  }

  /**
   * Let the next piece of work that the page has scheduled since the last action run, if it is due inside budgetMs of
   * real time: a timer the action started, or a request in flight. { ran: false } when nothing of that kind is pending.
   */
  async continuePending({ budgetMs = 1500 } = {}) {
    const t0 = performance.now();
    if (this.closed || this.pendingNav) return { ran: false };
    let due = -1;
    try {
      due = await this._rec("dueOwn");
    } catch {
      return { ran: false }; // the document is being replaced
    }
    const own = due !== null && due >= 0 && due <= budgetMs;
    if (!own && !this._netPending()) return { ran: false };
    this._actionCtx = { t0, navBefore: this.navSeq, startedBefore: this.navStarted, loadBefore: this.loadSeq };
    if (own) await sleep(due + 15);
    const settle = await this.settleAfterAction({ timeoutMs: Math.max(400, Math.min(this.options.settleTimeoutMs, budgetMs)) });
    return { ran: true, used_ms: Math.max(1, Math.round(performance.now() - t0)), settle };
  }

  async waitCondition(cond, { timeoutMs = 10000 } = {}) {
    const c = cond || {};
    const t0 = performance.now();
    for (;;) {
      let ok = true;
      try {
        if (c.text !== undefined && !(await this.call("hasText", c.text, c.exact))) ok = false;
        if (ok && c.text_gone !== undefined && (await this.call("hasText", c.text_gone))) ok = false;
        if (ok && c.target !== undefined) {
          const r = await this.call("resolve", c.target);
          if (!r.ok || r.hidden) ok = false;
        }
        if (ok && c.target_gone !== undefined) {
          const r = await this.call("resolve", c.target_gone);
          if (r.ok && !r.hidden) ok = false;
        }
        if (ok && c.url_contains !== undefined && !this.page.url.includes(c.url_contains)) ok = false;
        if (ok && c.url_matches !== undefined && !new RegExp(c.url_matches).test(this.page.url)) ok = false;
      } catch {
        ok = false;
      }
      const ms = Math.round(performance.now() - t0);
      if (ok) return { ok: true, ms };
      if (ms > timeoutMs) return { ok: false, reason: "timeout", ms };
      await sleep(40);
    }
  }
  async advance(ms) {
    await sleep(ms);
    return { virtualMs: 0, realMs: ms };
  }

  // ------------------------------------------------------------------ navigation
  _outcome({ t0, source, requested, loaderId, navBefore }) {
    const d = (loaderId && this.docs.get(loaderId)) || this.docs.get(this.page.loaderId) || {};
    const committed = this.navSeq > navBefore;
    // documents that were shown on the way and then replaced by a script or meta-refresh redirect
    const passed = [];
    for (const t of this.trail) {
      if (t.seq <= navBefore || t.loaderId === (loaderId || this.page.loaderId)) continue;
      const td = this.docs.get(t.loaderId) || {};
      for (const hop of td.chain || []) passed.push(hop);
      passed.push({ url: t.url, status: td.status || t.status || 0, via: "client-redirect" });
    }
    const out = { ok: false, committed, url: committed ? this.page.url : d.url || requested, status: d.status || this.page.status || 0, error: null, download: null, chain: [...passed, ...(d.chain || [])], source, ms: Math.round(performance.now() - t0) };
    out.chain.push({ url: out.url, status: out.status, via: source });
    if (this.download) {
      out.download = this.download;
      out.committed = false;
      out.ok = true;
      this.download = null;
      return out;
    }
    if (committed && this.page.unreachable) {
      out.committed = false;
      out.url = this.page.unreachable;
      out.error = { code: netErrorCode(d.error), message: d.error || "the page could not be loaded" };
      return out;
    }
    if (!committed) {
      if (d.status === 204 || d.status === 205) return { ...out, ok: true, noContent: true };
      out.error = { code: netErrorCode(d.error), message: d.error || "navigation did not commit" };
      return out;
    }
    this.page.status = out.status;
    this.page.method = d.method || "GET";
    out.ok = true;
    return out;
  }

  async navigate(req) {
    const t0 = performance.now();
    const navBefore = this.navSeq;
    const loadBefore = this.loadSeq;
    this.download = null;
    let res;
    try {
      res = await Promise.race([this.send("Page.navigate", { url: req.url, referrer: req.referrer }), sleep(this.options.navTimeoutMs).then(() => ({ __timeout: true }))]);
    } catch (e) {
      return { ok: false, committed: false, url: req.url, status: 0, error: { code: "invalid_url", message: e.message }, chain: [], source: req.source || "goto", ms: Math.round(performance.now() - t0) };
    }
    if (res.__timeout) {
      await this.send("Page.stopLoading").catch(() => {});
      return { ok: false, committed: false, url: req.url, status: 0, error: { code: "timeout", message: `navigation timeout after ${this.options.navTimeoutMs}ms` }, chain: [], source: req.source || "goto", ms: Math.round(performance.now() - t0) };
    }
    if (res.errorText && !/ERR_ABORTED/.test(res.errorText) && !res.loaderId) {
      return { ok: false, committed: false, url: req.url, status: 0, error: { code: netErrorCode(res.errorText), message: res.errorText }, chain: [], source: req.source || "goto", ms: Math.round(performance.now() - t0) };
    }
    if (res.loaderId && !this.docs.has(res.loaderId)) this.docs.set(res.loaderId, { chain: [] });
    if (res.errorText && res.loaderId) this.docs.get(res.loaderId).error = res.errorText;
    if (!res.loaderId) {
      // same-document navigation (fragment)
      const settle = await this.settle({ navBefore });
      return { ok: true, committed: true, sameDocument: true, url: this.page.url, status: this.page.status, chain: [], source: req.source || "goto", settle, ms: Math.round(performance.now() - t0) };
    }
    // wait for load (bounded), then for quiet; script/meta redirects extend the wait
    const deadline = t0 + this.options.navTimeoutMs;
    while (this.loadSeq === loadBefore && performance.now() < deadline && !this.download && !(res.errorText && this.navSeq === navBefore && performance.now() - t0 > 300)) await sleep(10);
    if (this.loadSeq === loadBefore && !this.download && performance.now() >= deadline) {
      await this.send("Page.stopLoading").catch(() => {});
      return { ok: false, committed: false, url: req.url, status: 0, error: { code: "timeout", message: `navigation timeout after ${this.options.navTimeoutMs}ms` }, chain: [], source: req.source || "goto", ms: Math.round(performance.now() - t0) };
    }
    // Script and <meta refresh> redirects start right after load: their document request is in flight, so the
    // same quiescence wait covers them (it keeps waiting while a navigation request is pending or loading).
    const settle = await this.settle({ navBefore: this.navSeq, loadBefore: this.loadSeq });
    const out = this._outcome({ t0, source: req.source || "goto", requested: req.url, loaderId: this.page.loaderId || res.loaderId, navBefore });
    out.settle = settle;
    out.newTab = Boolean(req.newTab);
    return out;
  }

  /** After an action: did it replace the document? */
  async followPendingNavigation() {
    const p = this.pendingNav;
    this.pendingNav = null;
    if (!p) {
      if (this.download) {
        const d = this.download;
        this.download = null;
        return { ok: true, committed: false, url: d.url, status: 200, error: null, download: d, chain: [], source: "link", ms: 0 };
      }
      return null;
    }
    const d = this.docs.get(this.page.loaderId) || {};
    const out = this._outcome({ t0: p.t0, source: d.method === "POST" ? "form" : "link", requested: this.page.url, loaderId: this.page.loaderId, navBefore: p.navBefore });
    out.settle = p.settle;
    return out;
  }

  // ------------------------------------------------------------------ input
  async _mouse(type, x, y, extra = {}) {
    await this.send("Input.dispatchMouseEvent", { type, x, y, button: "none", buttons: 0, ...extra });
  }
  async _key(type, key, mods, text) {
    const k = KEYS[key];
    const params = { type, key, modifiers: mods };
    if (k) {
      params.windowsVirtualKeyCode = k[0];
      params.code = k[1];
      if (type === "keyDown" && k[2] && !(mods & 6)) params.text = text === undefined ? k[2] : text;
    } else if ([...key].length === 1) {
      const up = key.toUpperCase();
      if (/^[A-Z]$/.test(up)) {
        params.code = "Key" + up;
        params.windowsVirtualKeyCode = up.charCodeAt(0);
      } else if (/^[0-9]$/.test(key)) {
        params.code = "Digit" + key;
        params.windowsVirtualKeyCode = key.charCodeAt(0);
      }
      if (type === "keyDown" && !(mods & 6)) params.text = text === undefined ? key : text;
    } else if (/^F\d{1,2}$/.test(key)) {
      params.code = key;
      params.windowsVirtualKeyCode = 111 + Number(key.slice(1));
    }
    if (type === "keyDown" && !params.text) params.type = "rawKeyDown";
    await this.send("Input.dispatchKeyEvent", params);
  }

  async perform(kind, ref, args = {}) {
    const t0 = performance.now();
    const navBefore = this.navSeq;
    const startedBefore = this.navStarted;
    const loadBefore = this.loadSeq;
    this.download = null;
    let result;
    try {
      result = await this._input(kind, ref, args);
    } catch (e) {
      if (/Cannot find context|context was destroyed|navigated/i.test(String(e.message))) result = { performed: true };
      else throw e;
    }
    this._actionCtx = { t0, navBefore, startedBefore, loadBefore };
    return result;
  }
  async _input(kind, ref, args) {
    switch (kind) {
      case "click": {
        let pt = args.point;
        if (!pt && ref !== null) pt = await this.helper("point", ref);
        if (!pt) {
          const ok = await this.helper("clickFallback", ref);
          return { performed: Boolean(ok), error: ok ? undefined : "stale_reference", synthetic: true };
        }
        const button = args.button === "right" ? "right" : args.button === "middle" ? "middle" : "left";
        const bit = button === "left" ? 1 : button === "right" ? 2 : 4;
        await this._mouse("mouseMoved", pt.x, pt.y);
        for (let i = 1; i <= (args.count || 1); i++) {
          await this._mouse("mousePressed", pt.x, pt.y, { button, buttons: bit, clickCount: i });
          await this._mouse("mouseReleased", pt.x, pt.y, { button, buttons: 0, clickCount: i });
        }
        return { performed: true, clickDispatched: true };
      }
      case "hover": {
        const pt = args.point || (await this.helper("point", ref));
        if (!pt) return { performed: false, error: "not_visible" };
        await this._mouse("mouseMoved", pt.x, pt.y);
        return { performed: true };
      }
      case "focus":
        return { performed: true, focused: await this.helper("focus", ref) };
      case "type": {
        const writeBefore = this.lastWriteSeq, started = this.navStarted;
        return typeText(ref, args, {
          begin: (id) => this.call("beginTyping", id),
          current: async (id, mounting) => {
            if (mounting) {
              const due = await this._rec("dueOwn");
              if (this._netPending()) await this.settle({ timeoutMs: 100 });
              else if (due !== null && due >= 0 && due <= 32) await sleep(due + 1);
            }
            return this.call("typingTarget", id);
          },
          canFinish: async () => {
            if (this.lastWriteSeq !== writeBefore || this.pendingNav || this.download || this.navStarted !== started) return false;
            const settled = await this.settle({ timeoutMs: 200 });
            const due = await this._rec("dueOwn");
            return settled.settled && this.lastWriteSeq === writeBefore && !this.download && started === this.navStarted && due === -1;
          },
          erase: async (id) => {
            await this.helper("selectAll", id);
            await this._key("keyDown", "Backspace", 0);
            await this._key("keyUp", "Backspace", 0);
          },
          write: async (id, key, data, paste) => {
            if (paste || data.length > 4) return this.send("Input.insertText", { text: data });
            await this._key("keyDown", key, 0, data);
            await this._key("keyUp", key, 0);
          },
          commit: (id, before) => this.helper("commit", id, before),
        });
      }
      case "clear": {
        await this.helper("focus", ref);
        const before = await this.call("rawValue", ref);
        await this.helper("selectAll", ref);
        await this._key("keyDown", "Backspace", 0);
        await this._key("keyUp", "Backspace", 0);
        await this.helper("commit", ref, before).catch(() => {});
        return { performed: true, changed: Boolean(before) };
      }
      case "select":
        return this.helper("selectOptions", ref, args.values);
      case "press": {
        if (ref !== null && ref !== undefined) await this.helper("focus", ref);
        const raw = String(args.key);
        const parts = raw.length === 1 ? [raw] : raw.split("+").map((p) => (p === "" ? "+" : KEY_ALIASES[p] || p));
        const key = parts.pop();
        let mods = 0;
        for (const m of parts) mods |= MOD_BITS[m] || 0;
        for (const m of parts) if (KEYS[m]) await this._key("keyDown", m, mods);
        await this._key("keyDown", key, mods);
        await this._key("keyUp", key, mods);
        for (const m of parts.reverse()) if (KEYS[m]) await this._key("keyUp", m, 0);
        return { performed: true };
      }
      case "scroll":
        await this.helper("scrollPage", { ref, to: args.to, dx: args.dx, dy: args.dy });
        return { performed: true };
      case "submit":
        return this.helper("requestSubmit", ref);
      default:
        return { performed: false, error: "unsupported_action", detail: kind };
    }
  }

  /** Session calls settle() right after perform(): use the context captured there to detect a navigation. */
  async settleAfterAction(opts = {}) {
    const ctx = this._actionCtx || { t0: performance.now(), navBefore: this.navSeq, startedBefore: this.navStarted, loadBefore: this.loadSeq };
    this._actionCtx = null;
    const settle = await this.settle({ timeoutMs: opts.timeoutMs, navBefore: ctx.navBefore, startedBefore: ctx.startedBefore, loadBefore: ctx.loadBefore });
    if (this.navSeq > ctx.navBefore) this.pendingNav = { t0: ctx.t0, navBefore: ctx.navBefore, settle };
    return settle;
  }

  // ------------------------------------------------------------------ history
  async _historyStep(delta) {
    const h = await this.send("Page.getNavigationHistory");
    const target = h.entries[h.currentIndex + delta];
    if (!target) return { ok: false, error: { code: "no_history", message: delta < 0 ? "nothing to go back to" : "nothing to go forward to" } };
    const t0 = performance.now();
    const navBefore = this.navSeq;
    const sameBefore = this.sameDocSeq;
    const loadBefore = this.loadSeq;
    await this.send("Page.navigateToHistoryEntry", { entryId: target.id });
    const tEnd = performance.now() + 4000;
    while (this.navSeq === navBefore && this.sameDocSeq === sameBefore && performance.now() < tEnd) await sleep(10);
    if (this.navSeq === navBefore) {
      const settle = await this.settle({});
      return { ok: true, committed: false, sameDocument: true, url: this.page.url, status: this.page.status, chain: [], settle };
    }
    const settle = await this.settle({ navBefore: this.navSeq, loadBefore });
    const out = this._outcome({ t0, source: delta < 0 ? "history-back" : "history-forward", requested: target.url, loaderId: this.page.loaderId, navBefore });
    out.settle = settle;
    return out;
  }
  back() {
    return this._historyStep(-1);
  }
  forward() {
    return this._historyStep(1);
  }
  async reload() {
    const t0 = performance.now();
    const navBefore = this.navSeq;
    const loadBefore = this.loadSeq;
    await this.send("Page.reload");
    const tEnd = performance.now() + this.options.navTimeoutMs;
    while (this.loadSeq === loadBefore && performance.now() < tEnd) await sleep(10);
    const settle = await this.settle({ navBefore: this.navSeq, loadBefore: this.loadSeq });
    const out = this._outcome({ t0, source: "reload", requested: this.page.url, loaderId: this.page.loaderId, navBefore });
    out.settle = settle;
    return out;
  }

  // ------------------------------------------------------------------ introspection
  async pageInfo() {
    if (!this.started || this.page.url === "about:blank") return this.page.url === "about:blank" && this.navSeq === 0 ? null : { url: this.page.url, status: this.page.status, title: "", contentType: "", method: "GET" };
    let title = "";
    try {
      title = await this.evaluate("document.title");
    } catch {
      title = "";
    }
    return { url: this.page.url, status: this.page.status, title: title || "", contentType: this.page.contentType, method: this.page.method, rawText: false };
  }
  audit() {
    return { level: "ok", issues: [] };
  }

  _tree() {
    const pids = [];
    if (!this.child || !this.child.pid) return pids;
    const children = new Map();
    let entries = [];
    try {
      entries = fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d));
    } catch {
      return [this.child.pid];
    }
    for (const pid of entries) {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
        const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
        if (!children.has(ppid)) children.set(ppid, []);
        children.get(ppid).push(Number(pid));
      } catch {
        /* process ended */
      }
    }
    const stack = [this.child.pid];
    while (stack.length) {
      const p = stack.pop();
      pids.push(p);
      for (const c of children.get(p) || []) stack.push(c);
    }
    return pids;
  }
  _samplePss() {
    let kb = 0;
    const pids = this._tree();
    for (const pid of pids) {
      try {
        const m = /^Pss:\s+(\d+) kB/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"));
        if (m) kb += Number(m[1]);
      } catch {
        /* gone or not permitted */
      }
    }
    if (kb > this.peakPss) this.peakPss = kb;
    this.lastPss = kb;
    this.lastProcs = pids.length;
    return kb;
  }
  memory() {
    this._samplePss();
    const own = process.memoryUsage().rss / 1048576;
    return {
      rss_mb: +(this.lastPss / 1024 + own).toFixed(1),
      peak_rss_mb: +(this.peakPss / 1024 + process.resourceUsage().maxRSS / 1024).toFixed(1),
      browser_pss_mb: +(this.lastPss / 1024).toFixed(1),
      browser_peak_pss_mb: +(this.peakPss / 1024).toFixed(1),
      controller_rss_mb: +own.toFixed(1),
      processes: this.lastProcs + 1,
    };
  }

  async close() {
    if (this.sampler) clearInterval(this.sampler);
    if (!this.started) return;
    this.started = false;
    try {
      await Promise.race([this.cdp.send("Browser.close"), sleep(500)]);
    } catch {
      /* already gone */
    }
    await sleep(30);
    try {
      this.child.kill("SIGKILL");
    } catch {
      /* gone */
    }
    try {
      fs.rmSync(this.profile, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}

module.exports = { ChromiumEngine };
