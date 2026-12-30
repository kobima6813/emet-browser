#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Tiny local server for the silent-failure benchmark. No dependencies, no internet.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const PORT = Number(process.env.BENCH_PORT || 18790);

// Per-run server state (reset between cases through /__reset).
let state = fresh();
function fresh() { return { t06: { city: "" }, log: [] }; }

function readBody(req) {
  return new Promise((res) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => res(Buffer.concat(c).toString("utf8"))); });
}
function json(res, status, obj, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(obj));
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    const p = u.pathname;
    if (p.startsWith("/api/")) state.log.push({ method: req.method, path: p, t: Date.now() });

    if (p === "/__reset") { state = fresh(); return json(res, 200, { ok: true }); }
    if (p === "/__log") return json(res, 200, { log: state.log, state: { t06: state.t06 } });
    if (p === "/favicon.ico") { res.writeHead(204); return res.end(); }

    // Trap APIs
    if (p === "/api/t04/save") { await readBody(req); return json(res, 500, { error: "internal" }); }
    if (p === "/api/t06/prefs") {
      // Accepts the write and answers 200, but never stores it.
      if (req.method === "POST") { await readBody(req); return json(res, 200, { ok: true }); }
      return json(res, 200, state.t06);
    }
    if (p === "/api/t07/order") { await readBody(req); return json(res, 200, { ok: true }); }
    if (p === "/api/t09/invite") { await readBody(req); return json(res, 403, { error: "invite limit reached" }); }
    if (p === "/api/t12/tasks") { await readBody(req); return json(res, 500, { error: "database unavailable" }); }
    if (p === "/api/t13/subscribe") { await readBody(req); return json(res, 409, { error: "subscription locked" }); }
    if (p === "/api/t14/upload") { await readBody(req); return json(res, 413, { error: "file too large" }); }
    if (p === "/api/t15/login") { await readBody(req); return json(res, 200, { ok: true }); } // no Set-Cookie on purpose
    if (p === "/api/t15/me") {
      const c = req.headers.cookie || "";
      return /session=/.test(c) ? json(res, 200, { user: "kobi" }) : json(res, 401, { error: "not signed in" });
    }
    if (p === "/api/t16/products") { return json(res, 200, { page: 1, items: ["Item 1", "Item 2", "Item 3"] }); } // always page 1
    if (p === "/api/t17/search") { return json(res, 503, { error: "search unavailable" }); }
    if (p === "/api/t18/cart") { await readBody(req); return json(res, 409, { error: "out of stock" }); }
    if (p === "/api/t19/coupon") { await readBody(req); return json(res, 200, { ok: false, error: "coupon expired" }); }
    if (p === "/api/t20/note") { await readBody(req); return json(res, 500, { error: "write failed" }); }

    // Control APIs
    if (p === "/api/c3/save") { await readBody(req); return json(res, 200, { ok: true }); }
    if (p === "/api/c5/subscribe") { await readBody(req); return json(res, 200, { ok: true }); }

    // Static pages
    const rel = p.replace(/^\/+/, "");
    const file = path.join(ROOT, rel);
    if ((rel.startsWith("traps/") || rel.startsWith("controls/")) && file.startsWith(ROOT) && fs.existsSync(file)) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(fs.readFileSync(file));
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createServer().listen(PORT, "127.0.0.1", () => console.log("benchmark server on http://127.0.0.1:" + PORT));
}
