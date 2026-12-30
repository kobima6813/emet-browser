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
const { launch, connect } = require("./cdp");
const { Frames, attach } = require("./frames");
const { MemorySampler, browserMemory } = require("../process-memory");
const { findChromium } = require("./find");
const jsonResponse = require("../json-response");
const { telemetryEndpoint, pendingBackground, backgroundGraceMs } = require("../outcome");
const { withTimeout } = require("../timeout");
const agentLib = require("../inpage/agent");
const readback = require("../inpage/readback");
const { typeText } = require("../typing");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VERSION_TOKEN = String(require("../../package.json").version || "0").split(".").slice(0, 2).join(".");
const DEFAULT_BLOCK = ["*google-analytics.com*", "*googletagmanager.com*", "*doubleclick.net*", "*googlesyndication.com*", "*connect.facebook.net*", "*hotjar.com*", "*clarity.ms*", "*segment.io*", "*mixpanel.com*", "*amplitude.com*", "*fullstory.com*", "*scorecardresearch.com*", "*amazon-adsystem.com*", "*taboola.com*", "*outbrain.com*", "*bat.bing.com*"];

/** Runs in every document before its scripts: bookkeeping the agent library needs + the library itself. */
function pageInit(AGENT, maxWriteBytes) {
  if (window.__emet_a) return;
  // Chromium can leave a no-store fetch open in DevTools when the page
  // only awaits the headers. Give a bounded copy a reader so the browser
  // observes EOF. The page keeps its original Response, and only CDP can
  // declare a transfer finished and check its JSON (including failures).
  const fetchPage = window.fetch;
  async function drainWrite(response) {
    if (!response.ok || !response.body || response.bodyUsed || response.body.locked ||
        !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get("cache-control") || "")) return;
    const type = response.headers.get("content-type") || "";
    if (type && !/^(?:text\/|application\/(?:[\w.-]+\+)?(?:json|javascript|octet-stream)\b)/i.test(type)) return;
    const reader = response.clone().body.getReader();
    let bytes = 0;
    while (bytes <= maxWriteBytes) {
      const { done, value } = await reader.read();
      if (done) return;
      bytes += value.byteLength;
    }
    // Never wait for the other branch of the tee to be consumed.
    reader.cancel().catch(() => {});
  }
  window.fetch = function fetch(input, ...rest) {
    const result = fetchPage.call(this, input, ...rest);
    try {
      const method = rest[0]?.method ?? (input instanceof Request ? input.method : "GET");
      if (!/^(GET|HEAD|OPTIONS)$/i.test(method)) {
        // Let an application consuming the body immediately own the read.
        result.then(r => queueMicrotask(() => drainWrite(r).catch(() => {})), () => {});
      }
    } catch {
      // A custom request object must not alter the original fetch result.
    }
    return result;
  };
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
    registry.observeShadow?.(root);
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
  // Tag a timer chain with its originating action. A generation works even
  // when consecutive actions start in the same millisecond.
  const rec = { seq: 0, on: false, texts: [], invalid: [], generation: 0 };
  const pending = new Map();
  let chain = null;
  const owner = () => chain ? chain.owner : rec.on ? rec.generation : 0;
  let frames = 0;
  try {
    const st = window.setTimeout, ct = window.clearTimeout, si = window.setInterval, ci = window.clearInterval, raf = window.requestAnimationFrame, caf = window.cancelAnimationFrame;
    const inChain = (fn, timer, before) =>
      function () {
        if (before) before();
        const outer = chain;
        chain = timer;
        observe(mo.takeRecords());
        try {
          return fn.apply(this, arguments);
        } finally {
          chain = outer;
          const records = mo.takeRecords();
          // A countdown implemented as a self-rescheduling timeout should
          // behave like setInterval. Only exempt that exact repeat, never
          // a separate timer (e.g. delayed validation) queued alongside it.
          if (timer.repeat && records.length && records.every(api.timerTick)) timer.repeat.ticker = true;
          observe(records, !rec.on || timer.owner !== rec.generation);
          timer.repeat = null;
        }
      };
    window.setTimeout = function setTimeout(fn, delay, ...args) {
      const d = Number(delay) || 0;
      const timer = { at: Date.now() + d, owner: owner(), fn, delay: d };
      if (chain && chain.fn === fn && chain.delay === d) {
        chain.repeat = timer;
        timer.ticker = chain.ticker;
      }
      let id = 0;
      const run = typeof fn === "function" ? inChain(fn, timer, () => pending.delete(id)) : fn;
      id = st.call(window, run, delay, ...args);
      if (d <= 12000) pending.set(id, timer);
      return id;
    };
    window.clearTimeout = function clearTimeout(id) {
      pending.delete(id);
      return ct.call(window, id);
    };
    window.setInterval = function setInterval(fn, delay, ...args) {
      // Observe the first tick scheduled by an action. A recurring ticker
      // must not hold every subsequent action open.
      const d = Number(delay) || 0;
      const timer = { owner: owner(), at: Date.now() + d };
      let id;
      const run = typeof fn === "function" ? inChain(fn, timer, () => pending.delete(id)) : fn;
      id = si.call(window, run, delay, ...args);
      if (rec.on && timer.owner === rec.generation && d <= 12000) {
        // A labelled countdown just initialized by this action is already
        // visible. Its first periodic repaint is not an outstanding render.
        const records = mo.takeRecords();
        observe(records);
        if (!records.length || !api.clockInitialized(records.at(-1))) pending.set(id, timer);
      }
      return id;
    };
    window.clearInterval = function clearInterval(id) {
      pending.delete(id);
      return ci.call(window, id);
    };
    if (typeof raf === "function") {
      const live = new Set();
      window.requestAnimationFrame = function requestAnimationFrame(cb) {
        let id = 0;
        const run = typeof cb === "function" ? inChain(cb, { owner: owner() }) : cb;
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
  function observe(records, background = false) {
    if (!records.length) return;
    if (!rec.on) {
      // The before/after probes straddle the start and stop CDP calls.
      // Preserve clock readings across those gaps without recording any
      // other page messages outside the action.
      const ticks = background ? records.filter(api.timerTick) : [];
      if (ticks.length) api.captureChanges(ticks, [], true);
      rec.seq += records.length - ticks.length;
      return;
    }
    rec.seq += api.captureChanges(records, rec.texts, background);
  }
  const mo = new MutationObserver(records => observe(records));
  registry.observeShadow = (root) => mo.observe(root, { subtree: true, childList: true, attributes: true, characterData: true, characterDataOldValue: true });
  registry.observeShadow(document);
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
  function nextTimer(own) {
    const now = Date.now();
    let next = -1;
    for (const [id, t] of pending) {
      if (t.at < now - 250) pending.delete(id); // a string handler that already ran
      else if (!t.ticker && (!own || t.owner === rec.generation) && (next === -1 || t.at - now < next)) next = Math.max(0, t.at - now);
    }
    return next;
  }
  api.rec = {
    pulse: () => ({ seq: rec.seq + "|" + document.readyState, due: frames ? 0 : nextTimer(rec.on) }),
    // A quiet network can precede a timer-driven initial render. This probe
    // runs only on a direct open, never while settling an element action.
    awaitingRender: () => {
      if (!document.body || document.body.innerText?.length >= 120) return false;
      const s = api.pageSignals({ checkLoading: true });
      if (s.interactive || s.blockPhrase || s.captcha.length || s.outage || s.errorTitle || s.errorBody) return false;
      if (s.busy?.length) return true;
      // A script may mount an application on an initially empty document.
      return !s.textLength && !s.media && (s.scripts || pending.size || frames) > 0;
    },
    dueOwn: () => nextTimer(true),
    start: () => {
      rec.on = true;
      rec.texts = [];
      rec.invalid = [];
      rec.generation++;
      return true;
    },
    stop: () => {
      rec.on = false;
      const out = { ...api.finishChanges(rec.texts), invalid: rec.invalid };
      rec.texts = [];
      rec.invalid = [];
      return out;
    },
  };
  Object.freeze(api.rec);
  Object.freeze(api);
  Object.defineProperty(window, "__emet_a", { value: api, enumerable: false, configurable: false, writable: false });
}
const INIT_SOURCE = `(${pageInit.toString()})(${agentLib.source},${jsonResponse.MAX_JSON_BYTES});`;

const KEYS = {
  Enter: [13, "Enter", "\r"], Tab: [9, "Tab", ""], Escape: [27, "Escape", ""], Backspace: [8, "Backspace", ""], Delete: [46, "Delete", ""],
  ArrowUp: [38, "ArrowUp", ""], ArrowDown: [40, "ArrowDown", ""], ArrowLeft: [37, "ArrowLeft", ""], ArrowRight: [39, "ArrowRight", ""],
  Home: [36, "Home", ""], End: [35, "End", ""], PageUp: [33, "PageUp", ""], PageDown: [34, "PageDown", ""], " ": [32, "Space", " "],
  Shift: [16, "ShiftLeft", ""], Control: [17, "ControlLeft", ""], Alt: [18, "AltLeft", ""], Meta: [91, "MetaLeft", ""],
};
const KEY_ALIASES = { Space: " ", Spacebar: " ", Esc: "Escape", Return: "Enter", Del: "Delete", Up: "ArrowUp", Down: "ArrowDown", Left: "ArrowLeft", Right: "ArrowRight", Ctrl: "Control", Cmd: "Meta", Command: "Meta", Option: "Alt" };
const MOD_BITS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

// Like the light engine, follow target=_blank links, window.open and form
// submissions in the controlled tab so navigation can be verified there.
function singleTab() {
  const retarget = (el, attr) => {
    const target = (el.getAttribute(attr) || "").toLowerCase();
    if (target && !["_self", "_parent", "_top"].includes(target)) el.setAttribute(attr, "_self");
  };
  const rewrite = event => {
    for (const el of event.composedPath()) {
      if (el?.matches?.("a,area,form")) retarget(el, "target");
      if (el?.matches?.("button,input")) retarget(el, "formtarget");
    }
    if (event.submitter) retarget(event.submitter, "formtarget");
    const base = document.querySelector("base[target]");
    if (base) retarget(base, "target");
  };
  for (const name of ["click","submit","auxclick"]) {
    addEventListener(name, rewrite, true);
    addEventListener(name, rewrite);
  }
  const proto = HTMLFormElement.prototype;
  const nativeSubmit = proto.submit;
  proto.submit = function submit() {
    retarget(this, "target");
    const base = document.querySelector("base[target]");
    if (base) retarget(base, "target");
    return nativeSubmit.call(this);
  };
  window.open = function open(url) {
    if (url) {
      const dest = new URL(url, document.baseURI);
      if (/^https?:$/.test(dest.protocol)) location.assign(dest.href);
    }
    return null;
  };
}
const TAB_SOURCE = "(" + singleTab.toString() + ")()";

// Target.closeTarget acknowledges the command before the tab actually goes
// away. Wait until the exact target we created has disappeared. No fallback
// by URL or active position: another tab can have the same URL.
async function closeOwnedTab(cdp, targetId) {
  const until = performance.now() + 5000;
  await withTimeout(cdp.send("Target.closeTarget", { targetId }), 2000).catch(() => {});
  while (!cdp.closed && performance.now() < until) {
    const result = await withTimeout(cdp.send("Target.getTargets"), 500).catch(() => null);
    if (result && !result.targetInfos.some(t => t.targetId === targetId)) return;
    await sleep(30);
  }
}

function netErrorCode(text) {
  const t = String(text || "");
  if (/TIMED_OUT|timeout/i.test(t)) return "timeout";
  if (/NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|ERR_DNS_/i.test(t)) return "dns_error";
  if (/CONNECTION_REFUSED/i.test(t)) return "connection_refused";
  if (/CONNECTION_RESET|EMPTY_RESPONSE|CONNECTION_CLOSED/i.test(t)) return "connection_reset";
  if (/CERT|SSL/i.test(t)) return "tls_error";
  if (/TOO_MANY_REDIRECTS/i.test(t)) return "redirect_error";
  return "network_error";
}

function unreachableError(status, error) {
  if ([401, 403, 407, 429].includes(status)) return { code: "blocked_page", message: `HTTP ${status}` };
  if (status >= 400) return { code: "http_error", message: `HTTP ${status}` };
  return { code: netErrorCode(error), message: error || "the page could not be loaded" };
}

class ChromiumEngine {
  constructor(options = {}) {
    this.kind = "chromium";
    this.options = { navTimeoutMs: 30000, settleTimeoutMs: 8000, longRequestMs: 4000, dialogs: "accept", promptText: null, blockTrackers: true, headless: true, ...options };
    // options.cdp: the debugging endpoint of a browser its owner already has running. Nothing is launched then.
    this.attached = Boolean(options.cdp);
    this.executable = this.attached ? null : findChromium(options.chromePath);
    this.seq = 0;
    this.logs = { net: [], console: [], jsErrors: [], dialogs: [], invalid: [], notes: [] };
    this.requests = new Map();
    this.docs = new Map(); // loaderId -> { url, method, status, chain, error }
    this.stats = { navigations: 0, requests: 0, bytes: 0, blocked: 0, virtualMs: 0 };
    this.page = { url: "about:blank", status: 0, loaderId: null, method: "GET", contentType: "" };
    this.failedNavigation = null;
    this.navSeq = 0; // increments on every committed cross-document navigation
    this.navStarted = 0;
    this.navigationRequestedUntil = 0;
    this.loadSeq = 0;
    this.sameDocSeq = 0;
    this.download = null;
    this.pendingNav = null;
    this.trail = []; // committed main-frame documents: { seq, loaderId, url }
    this._snapshot = null; // snapshot mode (layout checks): the document to answer the next navigation with
    this.sampler = null;
    this.closed = false;
    this.started = false;
  }

  _log(channel, entry) {
    entry.seq = ++this.seq;
    if (channel === "net" && telemetryEndpoint(entry)) entry.telemetry = true;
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
    if (this.attached) return this._startAttached();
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
    // Use a temporary key store for this disposable profile without opening a macOS Keychain prompt.
    if (process.platform === "darwin") args.unshift("--use-mock-keychain");
    if (this.options.proxy) args.push(`--proxy-server=${this.options.proxy}`);
    if (Array.isArray(this.options.extraArgs)) args.push(...this.options.extraArgs.filter((a) => typeof a === "string" && a));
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
    await this._openTab(target.targetId);
    this.sampler = new MemorySampler(() => [child.pid], { withPss: true });
  }

  /**
   * Attach to a browser that is already running (options.cdp). The browser, its profile and its other tabs belong
   * to whoever started it: this engine opens one tab of its own in the browser's default context (so the tab is
   * signed in wherever the browser is), works in that tab only, and on close() shuts that tab and the connection
   * and nothing else. options.cdpTab names an open tab to work in instead (a target id, or part of its address);
   * such a tab is left open at the end.
   */
  async _startAttached() {
    const { cdp, browser, endpoint } = await connect(this.options.cdp, { allowRemote: Boolean(this.options.cdpAllowRemote), timeoutMs: Math.min(this.options.navTimeoutMs || 30000, 8000) });
    this.cdp = cdp;
    this.child = null;
    this.started = true;
    this.attachedTo = { endpoint, browser };
    cdp.on("close", () => {
      this.closed = true;
    });
    let targetId = null;
    if (this.options.cdpTab) {
      const want = String(this.options.cdpTab);
      const { targetInfos } = await cdp.send("Target.getTargets");
      const pages = targetInfos.filter((t) => t.type === "page");
      const found = pages.find((t) => t.targetId === want) || pages.find((t) => t.url && t.url.includes(want));
      if (!found) throw new Error(`no open tab matches ${JSON.stringify(want)} (${pages.length} tab(s) open)`);
      targetId = found.targetId;
      this.adoptedTab = true;
    } else {
      // a tab of our own, opened behind the one the person is looking at
      const made = await cdp.send("Target.createTarget", { url: "about:blank", background: true }).catch(() => cdp.send("Target.createTarget", { url: "about:blank" }));
      targetId = made.targetId;
      this.ownedTab = targetId;
    }
    await this._openTab(targetId);
    this.sampler = null; // the browser's memory is not ours to account for
  }

  async _openTab(targetId) {
    const cdp = this.cdp;
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    this.targetId = targetId;
    this.sid = sessionId;
    const source = this.options.snapshotMode ? INIT_SOURCE : INIT_SOURCE + TAB_SOURCE;
    this.frames = new Frames(this, source);
    this._wire();
    const S = (m, p) => this.send(m, p);
    // (in somebody else's browser the tab stays in the background: their window keeps the focus)
    await Promise.all([S("Page.enable"), this.attached ? null : S("Page.bringToFront").catch(() => {}), S("Log.enable").catch(() => {}), S("Runtime.enable"), S("Network.enable"), S("Page.setLifecycleEventsEnabled", { enabled: true })]);
    const tree = await S("Page.getFrameTree");
    this.mainFrame = tree.frameTree.frame.id;
    await S("Page.addScriptToEvaluateOnNewDocument", { source, runImmediately: true });
    await S("Network.setBypassServiceWorker", { bypass: true });
    await S("Target.setAutoAttach", attach).catch(() => {});
    const ua = (await cdp.send("Browser.getVersion")).userAgent.replace(/HeadlessChrome/, "Chrome");
    // A signed-in session can be tied to the browser it was made in: an attached tab keeps the browser's own
    // user agent unless the caller sets one.
    this.userAgent = this.options.userAgent || (this.attached ? ua : ua + ` Emet/${VERSION_TOKEN} (+agent-browser; chromium)`);
    if (!this.attached || this.options.userAgent) await S("Emulation.setUserAgentOverride", { userAgent: this.userAgent });
    if (this.options.blockTrackers) {
      this.blockedURLs = DEFAULT_BLOCK.concat((this.options.block || []).map((b) => `*${b}*`));
      await S("Network.setBlockedURLs", { urls: this.blockedURLs });
    }
    try {
      // browser-wide in a browser of our own; in an attached browser only this tab may be told what to do
      if (this.attached) await S("Page.setDownloadBehavior", { behavior: "deny" });
      else await cdp.send("Browser.setDownloadBehavior", { behavior: "deny", eventsEnabled: true });
    } catch {
      /* older builds */
    }
    if (this.options.snapshotMode) {
      await S("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
      if (this.options.viewport && this.options.viewport.width) {
        await S("Emulation.setDeviceMetricsOverride", { width: this.options.viewport.width, height: this.options.viewport.height || 800, deviceScaleFactor: 1, mobile: false }).catch(() => {});
      }
    }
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
    const mine = (sid) => this.frames.sessions.has(sid);
    // Worker writes count toward the same replay and verification checks
    // as frame requests. Keep their sessions out of the frame context map.
    const workers = new Set();
    const tracked = sid => mine(sid) || workers.has(sid);
    cdp.on("Target.detachedFromTarget", p => workers.delete(p.sessionId));
    cdp.on("Fetch.requestPaused", (p, sid) => {
      if (!this.options.snapshotMode || !mine(sid)) return;
      const reply = (method, params) => cdp.send(method, { requestId: p.requestId, ...params }, sid).catch(() => {});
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
    // CORS can hide an HTTP rejection behind net::ERR_FAILED. Chromium's
    // extra headers arrive independently, even before requestWillBeSent or
    // after loadingFailed. Match by request ID in all three orders.
    const earlyHttpErrors = new Map();
    cdp.on("Network.requestWillBeSent", (p, sid) => {
      if (!tracked(sid)) return;
      const isDoc = p.type === "Document" && p.frameId === this.mainFrame;
      let redirectedWrite = false;
      if (p.redirectResponse) {
        const prev = this.requests.get(p.requestId);
        if (prev) {
          redirectedWrite = prev.redirectedWrite || !/^(GET|HEAD|OPTIONS)$/i.test(prev.method);
          this._finish(prev, null, p.redirectResponse.status);
        }
        if (isDoc) {
          const d = this.docs.get(p.loaderId) || { chain: [] };
          d.chain.push({ url: p.redirectResponse.url, status: p.redirectResponse.status, via: "redirect" });
          this.docs.set(p.loaderId, d);
        }
      }
      const kind = p.type === "XHR" ? "xhr" : p.type === "Fetch" ? "fetch" : isDoc ? "document" : String(p.type || "other").toLowerCase();
      const rec = this._log("net", { kind, rtype: p.type || "Other", method: p.request.method, url: p.request.url, status: 0, error: null, done: false, t0: performance.now(), tResp: 0, endSeq: 0, bytes: 0, requestId: p.requestId, stream: p.type === "EventSource" || p.type === "WebSocket" });
      if (p.frameId && p.frameId !== this.mainFrame) rec.inFrame = true;
      if (earlyHttpErrors.has(p.requestId)) {
        rec.status = earlyHttpErrors.get(p.requestId);
        earlyHttpErrors.delete(p.requestId);
      }
      if (p.redirectResponse) rec.redirected = true;
      if (redirectedWrite && rec.method === "GET") rec.redirectedWrite = true;
      this.requests.set(p.requestId, rec);
      this.stats.requests++;
      if (isDoc) {
        rec.loaderId = p.loaderId;
        const d = this.docs.get(p.loaderId) || { chain: [] };
        d.url = p.request.url;
        d.method = p.request.method;
        this.docs.set(p.loaderId, d);
        // Retain enough recent loaders for redirects and the history trail,
        // without pinning every document in a long-running serve session.
        if (this.docs.size > 128) this.docs.delete(this.docs.keys().next().value);
        this.navStarted++;
      }
    });
    // Completion events may arrive on a worker's session.
    cdp.on("Network.responseReceivedExtraInfo", (p, sid) => {
      if (!tracked(sid) || !(p.statusCode >= 400)) return;
      const rec = this.requests.get(p.requestId) || this.logs.net.findLast(n => n.requestId === p.requestId);
      if (rec) {
        if (!rec.status) rec.status = p.statusCode;
        return;
      }
      // As with the network log, bound storage even for unmatched events.
      if (earlyHttpErrors.size >= 2000) earlyHttpErrors.delete(earlyHttpErrors.keys().next().value);
      earlyHttpErrors.set(p.requestId, p.statusCode);
    });
    cdp.on("Network.responseReceived", (p, sid) => {
      const rec = this.requests.get(p.requestId);
      if (!rec && !mine(sid)) return;
      if (rec) {
        rec.status = p.response.status;
        rec.contentType = p.response.mimeType;
        rec.tResp = performance.now();
        if (jsonResponse.wantsBody(rec)) rec.decodedBytes = 0;
      }
      if (p.type === "Document" && p.frameId === this.mainFrame) {
        const d = this.docs.get(p.loaderId) || { chain: [] };
        d.status = p.response.status;
        d.url = p.response.url;
        d.contentType = p.response.mimeType;
        this.docs.set(p.loaderId, d);
      }
    });
    cdp.on("Network.dataReceived", (p) => {
      // encodedDataLength can be tiny for a very large compressed response.
      const rec = this.requests.get(p.requestId);
      if (rec && rec.decodedBytes !== undefined) rec.decodedBytes += p.dataLength;
    });
    cdp.on("Network.loadingFinished", (p, sid) => {
      const rec = this.requests.get(p.requestId);
      if (rec) {
        rec.bytes = p.encodedDataLength || 0;
        this.stats.bytes += rec.bytes;
        const page = jsonResponse.htmlReply(rec); // a page of HTML: only its top is looked at, for a sign-in form
        if (rec.decodedBytes > jsonResponse.MAX_JSON_BYTES * (page ? 8 : 1)) {
          jsonResponse.unchecked(rec, "JSON response exceeds the inspection limit");
        } else if (rec.decodedBytes !== undefined) {
          // CDP reads Chromium's buffered response. Use the session that owns it,
          // including out-of-process frames. Keep the record pending until checked.
          cdp.send("Network.getResponseBody", { requestId: p.requestId }, sid)
            .then(({ body, base64Encoded }) => {
              if (!page && base64Encoded && Buffer.byteLength(body, "base64") > jsonResponse.MAX_JSON_BYTES)
                return jsonResponse.unchecked(rec, "JSON response exceeds the inspection limit");
              jsonResponse.inspectBody(rec, base64Encoded ? Buffer.from(body, "base64") : body);
            })
            .catch(() => jsonResponse.unchecked(rec, "JSON response unavailable from the browser"))
            .finally(() => this._finish(rec));
          return;
        }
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
        const doc = rec.loaderId && this.docs.get(rec.loaderId);
        if (doc && !doc.status) doc.error = p.errorText;
      }
    });
    // Native form submissions can be queued until the next rendering turn.
    // The request intent precedes both the network record and page unload,
    // so a pair of stable DOM samples alone cannot attest a no-op here.
    cdp.on("Page.frameRequestedNavigation", (p, sid) => {
      if (mine(sid) && p.frameId === this.mainFrame) this.navigationRequestedUntil = performance.now() + 250;
    });
    cdp.on("Page.frameNavigated", (p, sid) => {
      if (!mine(sid) || p.frame.id !== this.mainFrame) return;
      this.failedNavigation = null;
      this.navigationRequestedUntil = 0;
      this.navSeq++;
      this.stats.navigations++;
      const d = this.docs.get(p.frame.loaderId) || {};
      this.trail.push({ seq: this.navSeq, loaderId: p.frame.loaderId, url: p.frame.url, status: d.status || 0 });
      if (this.trail.length > 40) this.trail.splice(0, 20);
      const unreachable = p.frame.unreachableUrl || (p.frame.url.startsWith("chrome-error:") && (d.url || p.frame.url)) || null;
      this.page = { url: p.frame.url + (p.frame.urlFragment || ""), status: d.status || (unreachable || p.frame.url.startsWith("http") ? 0 : 200), loaderId: p.frame.loaderId, method: d.method || "GET", contentType: p.frame.mimeType || "", unreachable };
    });
    cdp.on("Page.navigatedWithinDocument", (p, sid) => {
      if (!mine(sid) || p.frameId !== this.mainFrame) return;
      this.failedNavigation = null;
      this.navigationRequestedUntil = 0;
      this.page.url = p.url;
      this.sameDocSeq++;
    });
    cdp.on("Page.lifecycleEvent", (p, sid) => {
      if (!mine(sid) || p.frameId !== this.mainFrame) return;
      if (p.name === "DOMContentLoaded" && this.page?.loaderId === p.loaderId) this.page.domReadyAt = performance.now();
      if (p.name === "load") this.loadSeq++;
    });
    cdp.on("Page.javascriptDialogOpening", (p, sid) => {
      if (!mine(sid)) return;
      const accept = this.options.dialogs !== "dismiss" || p.type === "alert" || p.type === "beforeunload";
      const promptText = p.type === "prompt" ? (this.options.promptText !== null ? this.options.promptText : p.defaultPrompt || "") : undefined;
      this._log("dialogs", { kind: p.type, message: String(p.message).slice(0, 2000), response: p.type === "alert" ? null : p.type === "prompt" ? (accept ? promptText : null) : accept });
      cdp.send("Page.handleJavaScriptDialog", { accept, promptText }, sid).catch(() => {});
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
    cdp.on("Browser.downloadWillBegin", p => {
      if (p.frameId === this.mainFrame || this.frames.contexts.has(p.frameId)) onDownload(p);
    });
    cdp.on("Page.downloadWillBegin", (p, sid) => mine(sid) && onDownload(p));
    cdp.on("Target.attachedToTarget", (p, parent) => {
      if (!tracked(parent)) return;
      // workers and other child targets: watch their network so their requests are seen to finish
      if (!p.sessionId || p.sessionId === this.sid) return;
      if (p.targetInfo?.type === "iframe") {
        void this.frames.watch(p.sessionId, p.targetInfo, this.blockedURLs);
        return;
      }
      // a worker's own script is fetched by the worker target: once the worker exists, that request is done
      const url = p.targetInfo && p.targetInfo.url;
      if (url) for (const rec of this.requests.values()) if (!rec.done && rec.url === url) this._finish(rec, null, rec.status || 200);
      workers.add(p.sessionId);
      cdp.send("Network.enable", {}, p.sessionId).catch(() => {});
      cdp.send("Runtime.runIfWaitingForDebugger", {}, p.sessionId).catch(() => {});
    });
  }
  _finish(rec, error, status) {
    if (rec.done) return;
    // Only active requests belong here. The bounded net log keeps the history.
    if (this.requests.get(rec.requestId) === rec) this.requests.delete(rec.requestId);
    rec.done = true;
    rec.endSeq = ++this.seq;
    if (status) rec.status = status;
    if (error) rec.error = error === "canceled" ? null : String(error);
    if (error === "canceled") rec.canceled = true;
    rec.ms = Math.round(performance.now() - rec.t0);
  }
  _mainDocumentPending() {
    for (const rec of this.requests.values()) {
      if (rec.kind === "document" && !rec.inFrame && !rec.done) return true;
    }
    return false;
  }
  _netPending(since = 0, backgroundUntil = since ? 0 : Infinity, typeahead = false) {
    let n = 0;
    const now = performance.now();
    for (const rec of this.requests.values()) {
      if (rec.done || rec.stream || rec.seq <= since) continue;
      if (now >= backgroundUntil && pendingBackground(rec, typeahead)) continue;
      if (now - rec.t0 > this.options.longRequestMs) continue;
      // Requests owned by another target (worker scripts) never report "finished" on the page session, and
      // beacons/pings are fire-and-forget: neither may hold the page back for long.
      if ((rec.rtype === "Other" || rec.rtype === "Ping" || rec.rtype === "Preflight") && now - rec.t0 > 400) continue;
      if (rec.tResp && rec.decodedBytes === undefined && now - rec.tResp > 1200) continue; // streaming read
      n++;
    }
    return n;
  }

  // ------------------------------------------------------------------ in-page calls
  async evaluate(expression, { awaitPromise = false, ctx } = {}) {
    const target = ctx ? (ctx.unique ? { uniqueContextId: ctx.unique } : { contextId: ctx.id }) : {};
    const r = await this.cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise, userGesture: true, ...target }, ctx?.sid || this.sid);
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error((d.exception && d.exception.description) || d.text || "evaluation failed");
    }
    return r.result ? r.result.value : undefined;
  }
  has(name) {
    // Combined probes only operate in one world. Frames need separate
    // evaluations and origin-aware merging by the controller.
    return (name === "observePage" || name === "resolveAction" || name === "probeAction") && this.frames?.parents.size === 0;
  }
  async call(name, ...args) {
    // Check cross-frame action messages in the controller to avoid copying
    // text from one origin into another document.
    if (name === "classifyTexts" && this.frames.active) {
      this.actionMessages ||= agentLib.install({}).classifyTexts;
      return this.actionMessages(...args);
    }
    if (this.frames.parents.size && !this.options.snapshotMode) return this.frames.call(name, args);
    return this._invoke(null, name, ...args);
  }
  async _invoke(ctx, name, ...args) {
    const expr = `(()=>{const a=window.__emet_a;if(!a)return {__missing:true};const r=a[${JSON.stringify(name)}](...${JSON.stringify(args)});return r===undefined?null:r})()`;
    let v;
    try {
      v = await this.evaluate(expr, { ctx });
    } catch (e) {
      if (!ctx && /Cannot find context|Execution context was destroyed|Inspected target navigated/i.test(e.message)) {
        await sleep(50);
        v = await this.evaluate(expr, { ctx });
      } else throw e;
    }
    if (v && v.__missing) {
      await this.evaluate(INIT_SOURCE, { ctx });
      v = await this.evaluate(expr, { ctx });
    }
    return v;
  }
  helper(name, ...args) {
    return this.call("helper", name, ...args);
  }
  async _rec(method) {
    const read = (ctx) => this.evaluate(`(()=>{const a=window.__emet_a;return a&&a.rec?a.rec.${method}():null})()`, { ctx }).catch(() => null);
    return this.frames.active ? this.frames.record(method, read) : read();
  }
  async startRecording() {
    this.download = null;
    this.frames.actionStart = Date.now();
    await this._rec("start");
  }
  async stopRecording() {
    this._actionCtx = null;
    const r = await this._rec("stop");
    this.frames.actionStart = 0;
    if (!r) return { texts: [], gone: [], notices: [] };
    for (const v of r.invalid || []) this._log("invalid", v);
    return { texts: r.texts || [], gone: r.gone || [], notices: r.notices || [], replacements: r.replacements || [], revealed: r.revealed || [], restoredField: r.restoredField };
  }

  // ------------------------------------------------------------------ waiting
  /** Network idle + load finished + DOM quiet. Real time (Chromium keeps its own clock). */
  async settle({ timeoutMs = this.options.settleTimeoutMs, navBefore = this.navSeq, load = false, startedBefore = this.navStarted, loadBefore = this.loadSeq, since = 0, opening = false, typeahead = false, controlReady } = {}) {
    const t0 = performance.now();
    let last = null;
    let quietSince = performance.now();
    const backgroundUntil = since ? t0 + backgroundGraceMs(timeoutMs) : Infinity;
    const renderDeadline = t0 + Math.min(timeoutMs, this.options.loadBudgetMs ?? timeoutMs);
    let waitingSeq, waitingNav;
    const info = { settled: false, reason: "", realMs: 0 };
    // By default two stable renderer turns suffice when no work is queued.
    // Use a longer quiet window for events crossing execution contexts
    // and for action requests whose body may reach a handler after CDP.
    for (;;) {
      if (this.closed) {
        info.reason = "browser-gone";
        break;
      }
      const now = performance.now();
      if (now - t0 > timeoutMs) {
        info.reason = "timeout";
        info.pending = { network: this._netPending(since, Infinity), loaded: /\|complete$/.test(String(last)) };
        if (this._mainDocumentPending()) info.pending.document = true;
        // Chromium queues Runtime.evaluate behind an uncommitted document.
        // Release the old context before inspecting it or taking the final map.
        if ([...this.requests.values()].some(r => r.kind === "document" && !r.done)) {
          await withTimeout(this.send("Page.stopLoading").catch(() => {}), 1000);
        }
        break;
      }
      let pulse = null;
      try {
        pulse = await withTimeout(this._rec("pulse"), timeoutMs - (now - t0), null);
      } catch {
        pulse = null;
      }
      const seq = pulse?.seq ?? null;
      const navigating = !this.download && (now < this.navigationRequestedUntil ||
        (this.navStarted > startedBefore && this.navSeq === navBefore && now - t0 < 3000));
      const loading = (this.navSeq > navBefore || load) && this.loadSeq === loadBefore && now - t0 < timeoutMs;
      // A changing ticker need not prevent observation of a specific control.
      // Require the main DOM to be ready, even if an asset delays window.load.
      if (controlReady && !navigating && now >= backgroundUntil && this.navStarted === startedBefore && this.navSeq === navBefore &&
          !this.download && !this._mainDocumentPending() && (/\|complete$/.test(String(seq)) ||
            (this.page.domReadyAt && /\|interactive$/.test(String(seq))))) {
        const control = await withTimeout(controlReady().catch(() => null), timeoutMs - (performance.now() - t0), null);
        if (control && this.navStarted === startedBefore && this.navSeq === navBefore && !this.download) {
          info.reason = "control-ready";
          info.control = control;
          break;
        }
      }
      const busy = navigating || loading || this._netPending(since, backgroundUntil, typeahead) > 0 || seq === null || !/\|complete$/.test(String(seq));
      if (busy || seq !== last) {
        const first = last === null;
        last = seq;
        quietSince = performance.now();
        if (busy || !first) await sleep(busy ? 10 : 4);
        continue;
      }
      const networkAction = since && this.logs.net.at(-1)?.seq > since;
      const quietMs = this.options.quietMs ?? (this.frames?.parents.size || networkAction ? 60 : 0);
      const queued = pulse.due >= 0 && pulse.due <= 60 && performance.now() - t0 < 60;
      if (!queued && performance.now() - quietSince >= quietMs) {
        // Watch a loading shell until it actually renders or exhausts this
        // same wait. Do not grant a fresh timeout after every DOM change.
        if (opening && performance.now() < renderDeadline) {
          const unchanged = seq === waitingSeq && this.navSeq === waitingNav;
          if (unchanged || await withTimeout(this._rec("awaitingRender"), renderDeadline - performance.now(), true)) {
            waitingSeq = seq;
            waitingNav = this.navSeq;
            await sleep(Math.min(40, Math.max(0, renderDeadline - performance.now())));
            continue;
          }
        }
        info.settled = true;
        info.reason = "quiet";
        break;
      }
      await sleep(queued ? Math.min(12, pulse.due + 4) : 10);
    }
    info.realMs = Math.round(performance.now() - t0);
    return info;
  }

  /** Follow an action's timer chain inside one wall-clock window, including
   * a confirmation that appears after the first period of quiet and then reverts. */
  async waitForActivity({ since = 0, timeoutMs = 2300, typeahead = false } = {}) {
    const t0 = performance.now();
    const remaining = () => timeoutMs - (performance.now() - t0);
    const navBefore = this.navSeq, startedBefore = this.navStarted;
    const navigating = () => this.navSeq !== navBefore || this.navStarted !== startedBefore || performance.now() < this.navigationRequestedUntil;
    let changed = false;
    // A property-only change (e.g. checking a box) produces no DOM mutation.
    // Follow the action's timers even then, but never wait on an older clock.
    while (remaining() > 0 && !this.closed && !this.pendingNav && !navigating()) {
      const due = await this._rec("dueOwn");
      const left = remaining();
      if (left <= 0) break;
      const scheduled = due !== null && due >= 0 && due <= left;
      // A late timer can start a request which itself schedules the rollback.
      if (!scheduled && !this._netPending(since, 0, typeahead)) break;
      await sleep(Math.min(scheduled ? due + 10 : 20, left));
      changed = true;
    }
    return { activity: changed || navigating(), waited_ms: Math.round(performance.now() - t0) };
  }

  /**
   * Let the next piece of work that the page has scheduled since the last action run, if it is due inside budgetMs of
   * real time: a timer the action started, or a request in flight. { ran: false } when nothing of that kind is pending.
   */
  async continuePending({ budgetMs = 1500, since = 0 } = {}) {
    const t0 = performance.now();
    if (this.closed || this.pendingNav) return { ran: false };
    let due = -1;
    try {
      due = await this._rec("dueOwn");
    } catch {
      return { ran: false }; // the document is being replaced
    }
    const left = () => Math.max(0, budgetMs - (performance.now() - t0));
    const own = due !== null && due >= 0 && due <= left();
    if (!own && !this._netPending(since)) return { ran: false };
    this._actionCtx ||= { t0, navBefore: this.navSeq, startedBefore: this.navStarted, loadBefore: this.loadSeq };
    if (own) await sleep(Math.min(due + 15, left()));
    const settle = await this.settleAfterAction({ since, timeoutMs: Math.min(this.options.settleTimeoutMs, left()) });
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
    const out = { ok: false, committed, url: committed ? this.page.unreachable || this.page.url : d.url || requested, status: d.status || (committed && this.page.status) || 0, error: null, download: null, chain: [...passed, ...(d.chain || [])], source, ms: Math.round(performance.now() - t0) };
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
      out.error = unreachableError(out.status, d.error);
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
    this.failedNavigation = null;
    const result = await this._navigate(req);
    // On a timeout or connection failure CDP may leave the previous
    // document alive, with no new loader and no chrome-error page. Keep its
    // real loader for future events, but never report it as the destination.
    if (!result.committed && result.error) {
      this.failedNavigation = { url: result.url, status: result.status || 0, title: "", contentType: "",
        method: req.method || "GET", navigationError: result.error };
    }
    return result;
  }

  async _navigate(req) {
    const t0 = performance.now();
    const navBefore = this.navSeq;
    const loadBefore = this.loadSeq;
    this.download = null;
    let res;
    try {
      res = await withTimeout(this.send("Page.navigate", { url: req.url, referrer: req.referrer }), this.options.navTimeoutMs, { __timeout: true });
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
    const readable = () => req.source === "goto" && this.navSeq > navBefore && this.page.domReadyAt &&
      !this.page.unreachable && !this._mainDocumentPending();
    let nextCheck = 0;
    while (this.loadSeq === loadBefore && performance.now() < deadline && !this.download && !(res.errorText && this.navSeq === navBefore && performance.now() - t0 > 300)) {
      const now = performance.now();
      // Once the main document is ready, give remaining assets the normal
      // settling budget. A loading shell still gets the full navigation wait.
      if (now >= nextCheck && readable() && now - this.page.domReadyAt >= this.options.settleTimeoutMs) {
        const page = this.page;
        const waiting = await withTimeout(this._rec("awaitingRender"), deadline - now, true);
        if (waiting === false && this.page === page && readable()) break;
        nextCheck = now + 150;
      }
      await sleep(10);
    }
    let settle;
    if (this.loadSeq === loadBefore && !this.download && (performance.now() >= deadline || readable())) {
      // A stalled image or ad can delay load indefinitely after DOMContentLoaded.
      // Only salvage a completed, reachable main document on a direct open.
      // Check before stopLoading, which could otherwise make a partial page
      // or a superseded page look like a finished navigation.
      const ready = readable();
      const network = this._netPending();
      // Leave background resources alone on the early return. Only abort
      // loading if the navigation deadline itself has expired.
      if (performance.now() >= deadline) await this.send("Page.stopLoading").catch(() => {});
      if (!ready) {
        return { ok: false, committed: false, url: req.url, status: 0, error: { code: "timeout", message: `navigation timeout after ${this.options.navTimeoutMs}ms` }, chain: [], source: req.source || "goto", ms: Math.round(performance.now() - t0) };
      }
      settle = { settled: false, reason: "timeout", pending: { network, loaded: false }, realMs: Math.round(performance.now() - t0) };
    } else {
      // Script and meta-refresh redirects can start immediately after load.
      const opening = req.source === "goto";
      settle = await this.settle({
        navBefore: this.navSeq, loadBefore: this.loadSeq, opening,
        timeoutMs: opening ? Math.max(0, Math.min(this.options.settleTimeoutMs, deadline - performance.now())) : this.options.settleTimeoutMs,
      });
    }
    const out = this._outcome({ t0, source: req.source || "goto", requested: req.url, loaderId: this.navSeq > navBefore ? this.page.loaderId : res.loaderId, navBefore });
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
              let due = await this._rec("dueOwn");
              if (this._netPending()) await this.settle({ timeoutMs: 100 });
              else {
                // A timer's due time is an estimate. Chromium may still have its callback
                // queued, or a shorter timer may have fired first. Recheck before sending
                // another key, with a single deadline so a timer loop can't stall typing.
                const deadline = performance.now() + 50;
                while (due !== null && due >= 0 && due <= 32) {
                  const left = deadline - performance.now();
                  if (left <= 0) break;
                  await sleep(Math.min(left, Math.max(4, due + 1)));
                  due = await this._rec("dueOwn");
                }
              }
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
    // A timer may navigate after the first settle. Retain the original action
    // context until recording ends so a later settle still sees that navigation.
    const settle = await this.settle({ timeoutMs: opts.timeoutMs, since: opts.since, typeahead: opts.typeahead, controlReady: opts.controlReady, navBefore: ctx.navBefore, startedBefore: ctx.startedBefore, loadBefore: ctx.loadBefore });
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
  async pageInfo({ title: readTitle = true } = {}) {
    if (this.failedNavigation) return { ...this.failedNavigation };
    if (this.page.unreachable) {
      const navigationError = unreachableError(this.page.status, this.docs.get(this.page.loaderId)?.error);
      return { url: this.page.unreachable, status: this.page.status, title: "", contentType: "", method: this.page.method, navigationError };
    }
    if (!this.started || this.page.url === "about:blank") return this.page.url === "about:blank" && this.navSeq === 0 ? null : { url: this.page.url, status: this.page.status, title: "", contentType: "", method: "GET" };
    let title = "";
    try {
      if (readTitle) title = await this.evaluate("document.title");
    } catch {
      title = "";
    }
    return { url: this.page.url, status: this.page.status, title: title || "", contentType: this.page.contentType, method: this.page.method, rawText: false };
  }
  audit() {
    return { level: "ok", issues: [] };
  }

  // Seed only the disposable context. Preserve host-only and HttpOnly cookies.
  // The new tab must not inherit sessionStorage, an opener or live storage events.
  async _seedPeek(url, send) {
    const origin = new URL(url).origin;
    const storageId = { securityOrigin: origin, isLocalStorage: true };
    const [{ cookies }, { entries }] = await Promise.all([
      this.send("Network.getCookies", { urls: [url] }),
      new URL(this.page.url).origin === origin
        ? this.send("DOMStorage.getDOMStorageItems", { storageId }) : { entries: [] },
    ]);
    const seed = [];
    if (cookies.length) {
      seed.push(send("Network.setCookies", { cookies: cookies.map(c => ({
        name: c.name, value: c.value, url, path: c.path, httpOnly: c.httpOnly, secure: c.secure,
        domain: c.domain.startsWith(".") ? c.domain : undefined, sameSite: c.sameSite,
        expires: c.session ? undefined : c.expires, partitionKey: c.partitionKey,
      })) }));
    }
    if (entries.length) {
      // Run before site scripts, in a world whose Storage methods the site cannot override.
      seed.push(send("Page.addScriptToEvaluateOnNewDocument", {
        worldName: "emet-storage",
        source: `if (self === top && location.origin === ${JSON.stringify(origin)}) {
          for (const [key, value] of ${JSON.stringify(entries)}) localStorage.setItem(key, value);
        }`,
      }));
    }
    await Promise.all(seed);
  }

  // Opening an empty private target can overlap write settlement. No user
  // state, URL or document is supplied until the save passes the safety gates.
  async preparePeek() {
    const cdp = this.cdp;
    let browserContextId, targetId, sid, frameId;
    const S = (m, p) => cdp.send(m, p, sid);
    const dispose = async () => {
      // Disposing this private context closes any remaining targets. There
      // is no need to poll the user's tab list on the normal cleanup path.
      if (targetId) await withTimeout(cdp.send("Target.closeTarget", { targetId }), 2000).catch(() => {});
      if (browserContextId) {
        const disposed = await withTimeout(cdp.send("Target.disposeBrowserContext", { browserContextId }), 2000).catch(() => null);
        if (!disposed && targetId) await closeOwnedTab(cdp, targetId);
      }
    };
    try {
      ({ browserContextId } = await cdp.send("Target.createBrowserContext", { disposeOnDetach: true }));
      if (!browserContextId) throw new Error("a private browser context is unavailable");
      targetId = (await cdp.send("Target.createTarget", { url: "about:blank", background: true, browserContextId })).targetId;
      sid = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
      // Send setup in protocol order without waiting a round trip between
      // commands. Nothing navigates until all read-only guards are in place.
      const [tree] = await Promise.all([
        S("Page.getFrameTree"),
        S("Page.enable"), S("Runtime.enable"), S("Network.enable"),
        S("Fetch.enable", { patterns: [{ urlPattern: "*" }] }),
        S("Network.setBypassServiceWorker", { bypass: true }),
        S("Network.setCacheDisabled", { cacheDisabled: true }),
        S("Page.addScriptToEvaluateOnNewDocument", { source: INIT_SOURCE + TAB_SOURCE + ";window.__emet_a.watchPersistence(" + readback.source + ");" }),
        cdp.send("Browser.setDownloadBehavior", { behavior: "deny", browserContextId }),
        S("Network.setBlockedURLs", { urls: ["ws://*", "wss://*"].concat(this.blockedURLs || []) }),
        this.userAgent && (!this.attached || this.options.userAgent) &&
          S("Emulation.setUserAgentOverride", { userAgent: this.userAgent }).catch(() => {}),
      ]);
      frameId = tree.frameTree.frame.id;
      return { sid, frameId, dispose };
    } catch {
      await dispose();
      return null;
    }
  }

  // Revisit exactly one document in a disposable browser context. Even a GET
  // can change cookies, run scripts or overwrite the user's client-side data.
  async peek(url, { timeoutMs = 10000, notBefore = 0, writtenUrls = [], dynamicFields = false,
    fieldsOnly = false, collections = false, prepared } = {}) {
    const out = { ok: false, url: String(url), status: 0, title: "", map: "", refused: 0, reads: [], readFailed: false };
    if (!/^https?:/i.test(out.url)) return { ...out, error: "only http(s) addresses can be looked at" };
    const cdp = this.cdp;
    const deadline = performance.now() + timeoutMs;
    let reader, sid, frameId, loaded;
    let started = false;
    const S = (m, p) => cdp.send(m, p, sid);
    const whenLoaded = new Promise(resolve => { loaded = resolve; });
    const open = new Map();
    // Build the editor during the grace period and hold its actual data
    // read. A field populated after load can use a separate read endpoint.
    // For server-rendered editors the document itself must wait.
    const net = this.logs.net;
    const lastDocument = net.findLastIndex(n => n.kind === "document");
    const dataRead = notBefore > performance.now() && net.some((n, i) =>
      i > lastDocument && n.method === "GET" && (n.kind === "fetch" || n.kind === "xhr") &&
      !n.inFrame && n.status >= 200 && n.status < 300 && (dynamicFields || writtenUrls.includes(n.url)));
    let lastActivity = performance.now();
    const fail = message => {
      out.error ||= message;
      loaded();
    };
    const intercept = async p => {
      const { requestId } = p;
      const document = p.resourceType === "Document";
      const response = p.responseStatusCode !== undefined || p.responseErrorReason;
      if (response && document && started && p.frameId === frameId && p.responseStatusCode === 200) {
        // A worker has a different CDP session and could bypass the tab's
        // request filter. Prevent its creation before any script can run.
        return S("Fetch.continueResponse", {
          requestId, responseCode: p.responseStatusCode, responsePhrase: p.responseStatusText,
          responseHeaders: [...p.responseHeaders, {
            name: "Content-Security-Policy",
            value: "worker-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; connect-src http: https:",
          }],
        });
      }
      if (!response && /^(GET|HEAD|OPTIONS)$/i.test(p.request.method) &&
          (!document || (!started && p.frameId === frameId))) {
        if (document) started = true;
        if (dataRead && /^(Fetch|XHR)$/.test(p.resourceType) && notBefore > performance.now())
          await sleep(notBefore - performance.now());
        return S("Fetch.continueRequest", { requestId, interceptResponse: document });
      }
      out.refused++;
      if (document && p.frameId === frameId) fail("the read-only visit could not load the same document");
      return S("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
    };
    const onEvent = (method, p, sessionId) => {
      if (!sid || sessionId !== sid) return;
      if (method === "Fetch.requestPaused") {
        intercept(p).catch(() => {
          fail("could not enforce read-only navigation");
          S("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" }).catch(() => {});
        });
      } else if (method === "Network.requestWillBeSent") {
        if (!/^(Document|Script|XHR|Fetch)$/.test(p.type)) return;
        open.set(p.requestId, { type: p.type, method: p.request.method, url: p.request.url });
        lastActivity = performance.now();
      } else if (method === "Network.responseReceived") {
        const req = open.get(p.requestId);
        if (req) req.status = p.response.status;
        if (p.type === "Document" && p.frameId === frameId) {
          out.status = p.response.status;
          out.url = p.response.url;
        }
      } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
        const req = open.get(p.requestId);
        if (!req) return;
        open.delete(p.requestId);
        lastActivity = performance.now();
        if (method === "Network.loadingFailed" || !(req.status >= 200 && req.status < 300)) {
          if (req.type === "Document") fail("the read-only document did not load");
          else out.readFailed = true;
        } else if (/^(XHR|Fetch)$/.test(req.type) && req.method === "GET") out.reads.push(req.url);
      } else if (method === "Page.loadEventFired" && out.status) {
        lastActivity = performance.now();
        loaded();
      } else if (method === "Runtime.exceptionThrown") out.readFailed = true;
      else if (method === "Page.javascriptDialogOpening") {
        S("Page.handleJavaScriptDialog", { accept: p.type === "beforeunload" }).catch(() => {});
        out.readFailed = true;
      }
    };
    cdp.on("event", onEvent);
    try {
      reader = await (prepared || this.preparePeek());
      if (!reader) throw new Error("a private browser context is unavailable");
      ({ sid, frameId } = reader);
      await this._seedPeek(out.url, S);
      if (!dataRead && notBefore > performance.now()) await sleep(notBefore - performance.now());
      if (performance.now() >= deadline) throw new Error("the read-only visit timed out");
      const timed = async operation => {
        const timeout = Symbol();
        const result = await withTimeout(operation, Math.max(0, deadline - performance.now()), timeout);
        if (result === timeout) throw new Error("the read-only visit timed out");
        return result;
      };
      const nav = await timed(S("Page.navigate", { url: out.url }));
      if (nav.errorText) fail(nav.errorText);
      await timed(whenLoaded);
      while (!out.error && (open.size || performance.now() - lastActivity < (out.reads.length ? 16 : 50))) {
        if (performance.now() >= deadline) fail("the read-only page did not settle");
        else await sleep(10);
      }
      if (out.error) return out;
      const read = await timed(S("Runtime.evaluate", {
        expression: `(()=>{const a=window.__emet_a;if(!a)return null;
          return {url:location.href,title:document.title,map:${fieldsOnly ? "null" : 'a.snapshot({mode:"full",maxChars:200000,links:"auto"}).text'},
            fields:a.persistenceFields(),collections:${collections ? "a.persistenceCollections()" : "null"},
            signals:a.pageSignals({workflow:false,reply:false,checkLoading:false})}})()`,
        returnByValue: true,
      }));
      const v = read && read.result ? read.result.value : null;
      if (v) {
        out.url = v.url || out.url;
        out.title = v.title || "";
        out.map = v.map || "";
        out.fields = v.fields;
        if (collections) out.collections = v.collections;
        if (v.signals) out.signals = v.signals;
        out.ok = !out.error;
      } else if (!out.error) out.error = "the page could not be read";
    } catch (e) {
      out.error = String((e && e.message) || e);
    } finally {
      // A slow process shutdown must not discard a snapshot that arrived
      // in time. Keep interception active until the private target is gone.
      const cleanup = (async () => {
        try { await reader?.dispose(); }
        finally { cdp.off("event", onEvent); }
      })();
      if (out.ok) {
        const margin = deadline - performance.now() - 50;
        if (margin > 0) await withTimeout(cleanup, margin);
        else cleanup.catch(() => {});
      } else await cleanup;
    }
    return out;
  }

  async memory() {
    if (!this.sampler) return {};
    if (process.platform !== "win32" || !this.sampler.last.count) await this.sampler.sample();
    return browserMemory(this.sampler);
  }

  async close() {
    this.sampler?.stop();
    if (!this.started) return;
    this.started = false;
    if (this.attached) {
      // our tab and our connection; the browser and everything else in it stay as they are
      if (this.ownedTab) {
        await closeOwnedTab(this.cdp, this.ownedTab);
        this.ownedTab = null;
      } else if (this.sid) {
        try {
          await withTimeout(this.cdp.send("Target.detachFromTarget", { sessionId: this.sid }), 500);
        } catch {
          /* already detached */
        }
      }
      if (typeof this.cdp.disconnect === "function") this.cdp.disconnect();
      return;
    }
    const running = () => Boolean(this.child) && this.child.exitCode === null && this.child.signalCode === null;
    const exited = running() ? new Promise((r) => this.child.once("exit", r)) : Promise.resolve();
    try {
      await withTimeout(this.cdp.send("Browser.close"), 500);
    } catch {
      /* already gone */
    }
    await withTimeout(exited, 600);
    try {
      if (running()) this.child.kill("SIGKILL");
    } catch {
      /* gone */
    }
    try {
      fs.rmSync(this.profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      /* best effort */
    }
  }
}

module.exports = { ChromiumEngine };
