"use strict";
/*
 * Minimal Chrome DevTools Protocol client over --remote-debugging-pipe (no WebSocket, no open port).
 * Messages are JSON separated by NUL bytes: we write to fd 3 and read from fd 4 of the browser process.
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
  const child = spawn(executable, [...args, "--remote-debugging-pipe"], {
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    env: env || process.env,
    detached: false,
  });
  return { child, cdp: new CDP(child) };
}

module.exports = { CDP, launch };
