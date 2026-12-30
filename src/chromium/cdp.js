"use strict";
/*
 * Minimal Chrome DevTools Protocol client.
 *   - over --remote-debugging-pipe for the browser emet starts itself (no WebSocket, no open port): messages are
 *     JSON separated by NUL bytes, written to fd 3 and read from fd 4 of the browser process;
 *   - over a WebSocket for a browser its owner already has running (see connect()).
 */
const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");

class CDP extends EventEmitter {
  constructor(child) {
    super();
    this.setMaxListeners(100);
    this.child = child;
    this.out = child.stdio[3];
    this.in = child.stdio[4];
    this.seq = 0;
    this.pending = new Map();
    this.closed = false;
    this.buffer = [];
    this.in.on("data", (chunk) => this._onData(chunk));
    const down = () => this._closeAll(new Error("browser connection closed"));
    this.in.on("close", down);
    this.in.on("error", down);
    this.out.on("error", down);
    child.on("error", (err) => this._closeAll(err));
    child.on("exit", down);
  }

  _onData(chunk) {
    let start = 0;
    for (;;) {
      const end = chunk.indexOf(0, start);
      if (end === -1) {
        this.buffer.push(chunk.subarray(start));
        return;
      }
      this.buffer.push(chunk.subarray(start, end));
      const text = Buffer.concat(this.buffer).toString("utf8");
      this.buffer = [];
      start = end + 1;
      if (!text) continue;
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        continue;
      }
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(Object.assign(new Error(`${p.method}: ${msg.error.message}`), { code: msg.error.code }));
        else p.resolve(msg.result);
      } else if (msg.method) {
        this.emit(msg.method, msg.params || {}, msg.sessionId);
        this.emit("event", msg.method, msg.params || {}, msg.sessionId);
      }
    }
  }

  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error("browser connection closed"));
    const id = ++this.seq;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      try {
        this.out.write(JSON.stringify(msg) + "\0");
      } catch (e) {
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  _closeAll(err) {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.emit("close");
  }
}

function launch(executable, args, { env } = {}) {
  // Cloud credentials belong to the client process only.
  const browserEnv = { ...(env || process.env) };
  delete browserEnv.EMET_CLOUD_API_KEY;
  const child = spawn(executable, [...args, "--remote-debugging-pipe"], {
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    env: browserEnv,
    detached: false,
    windowsHide: true,
  });
  return { child, cdp: new CDP(child) };
}

/**
 * The same client over a WebSocket, for a browser that is already running (started by its owner with
 * --remote-debugging-port). Nothing is spawned and nothing is killed: closing this client closes the socket only.
 */
class CDPSocket extends EventEmitter {
  constructor(socket) {
    super();
    this.setMaxListeners(100);
    this.socket = socket;
    this.child = null;
    this.seq = 0;
    this.pending = new Map();
    this.closed = false;
    socket.addEventListener("message", (ev) => this._onMessage(ev.data));
    const down = () => this._closeAll(new Error("browser connection closed"));
    socket.addEventListener("close", down);
    socket.addEventListener("error", down);
  }

  _onMessage(data) {
    let msg;
    try {
      msg = JSON.parse(typeof data === "string" ? data : Buffer.from(data).toString("utf8"));
    } catch {
      return;
    }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(Object.assign(new Error(`${p.method}: ${msg.error.message}`), { code: msg.error.code }));
      else p.resolve(msg.result);
    } else if (msg.method) {
      this.emit(msg.method, msg.params || {}, msg.sessionId);
      this.emit("event", msg.method, msg.params || {}, msg.sessionId);
    }
  }

  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error("browser connection closed"));
    const id = ++this.seq;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      try {
        this.socket.send(JSON.stringify(msg));
      } catch (e) {
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  disconnect() {
    try {
      this.socket.close();
    } catch {
      /* already closed */
    }
    this._closeAll(new Error("browser connection closed"));
  }

  _closeAll(err) {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.emit("close");
  }
}

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|::1)$/i;

/**
 * Where is the debugging endpoint? Accepts a port ("9222"), host:port, an http(s) address of the debugging port,
 * or the browser's own ws:// address. A debugging port gives full control of the browser behind it, so an address
 * that is not on this machine is refused unless the caller says it is meant (allowRemote).
 * @returns {{ kind: "http"|"ws", url: string, host: string }}
 */
function parseEndpoint(endpoint, { allowRemote = false } = {}) {
  let text = String(endpoint === undefined || endpoint === null ? "" : endpoint).trim();
  if (!text) throw Object.assign(new Error("no CDP endpoint given (expected a port, host:port, http://host:port or ws://…/devtools/browser/…)"), { usage: true });
  if (/^\d{2,5}$/.test(text)) text = "http://127.0.0.1:" + text;
  else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = "http://" + text;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw Object.assign(new Error(`not a CDP endpoint: ${endpoint}`), { usage: true });
  }
  if (!/^(?:https?|wss?):$/.test(url.protocol)) throw Object.assign(new Error(`not a CDP endpoint: ${endpoint}`), { usage: true });
  if (!LOOPBACK.test(url.hostname) && !allowRemote) {
    throw Object.assign(new Error(`the CDP endpoint ${url.host} is not on this machine; a debugging port gives full control of that browser. Pass cdp_allow_remote (--cdp-allow-remote) if this is intended.`), { usage: true });
  }
  return { kind: /^wss?:$/.test(url.protocol) ? "ws" : "http", url: url.href, host: url.host };
}

/**
 * Connect to a running browser.
 * @returns {Promise<{ cdp: CDPSocket, browser: string, endpoint: string }>}
 */
async function connect(endpoint, { allowRemote = false, timeoutMs = 5000 } = {}) {
  const where = parseEndpoint(endpoint, { allowRemote });
  let wsUrl = where.url;
  let browser = "";
  if (where.kind === "http") {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let info;
    try {
      const res = await fetch(new URL("/json/version", where.url), { signal: ctl.signal, redirect: "error" });
      info = await res.json();
    } catch (e) {
      throw new Error(`no browser answers at ${where.host} (${e && e.name === "AbortError" ? "timed out" : (e && e.cause && e.cause.code) || (e && e.message) || e}); start Chrome with --remote-debugging-port and try again`);
    } finally {
      clearTimeout(timer);
    }
    if (!info || typeof info.webSocketDebuggerUrl !== "string") throw new Error(`the address ${where.host} answers, but not as a browser debugging port`);
    // the browser reports the address it listens on; keep the host the caller reached it by
    const reported = new URL(info.webSocketDebuggerUrl);
    reported.host = new URL(where.url).host;
    wsUrl = reported.href;
    browser = String(info.Browser || "");
  }
  if (typeof WebSocket !== "function") throw new Error("this Node.js has no WebSocket client; attaching to a running browser needs Node 22 or later");
  const socket = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out connecting to ${where.host}`)), timeoutMs);
    socket.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error(`could not connect to the browser at ${where.host}`));
    });
  });
  return { cdp: new CDPSocket(socket), browser, endpoint: where.host };
}

module.exports = { CDP, CDPSocket, launch, connect, parseEndpoint };
