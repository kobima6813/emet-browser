#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Silent-failure benchmark runner. One command runs emet-browser, blood-browser and Playwright MCP
// over the same 20 traps + 5 controls, through each tool's MCP server (stdio), and writes RESULTS.json / RESULTS.md.
//
//   node run.mjs [--tools emet,blood,playwright] [--emet PATH_TO_EMET_BROWSER_DIR]
//
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { createServer, PORT } from "./server.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const EMET_DIR = path.resolve(arg("--emet", process.env.EMET_DIR || path.resolve(ROOT, "../..")));
const ONLY = arg("--tools", "emet,blood,playwright").split(",");
const BASE = "http://127.0.0.1:" + PORT;
const OUTDIR = path.join(ROOT, "out");
fs.mkdirSync(OUTDIR, { recursive: true });

const cases = JSON.parse(fs.readFileSync(path.join(ROOT, "cases.json"), "utf8"));

// ---------- MCP client ----------
class Mcp {
  constructor(cmd, args, opts = {}) {
    this.p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], cwd: opts.cwd || ROOT, env: { ...process.env, ...(opts.env || {}) } });
    this.id = 0; this.pending = new Map(); this.stderr = "";
    readline.createInterface({ input: this.p.stdout }).on("line", (l) => {
      try { const m = JSON.parse(l); const f = this.pending.get(m.id); if (f) { this.pending.delete(m.id); f(m); } } catch {}
    });
    this.p.stderr.on("data", (d) => { this.stderr += d.toString(); });
  }
  rpc(method, params, timeoutMs = 60000) {
    return new Promise((res) => {
      const i = ++this.id; this.pending.set(i, res);
      this.p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n");
      setTimeout(() => { if (this.pending.has(i)) { this.pending.delete(i); res({ timeout: true }); } }, timeoutMs);
    });
  }
  async init() {
    await this.rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "silent-failure-benchmark", version: "1.0.0" } });
    this.p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  }
  async call(name, args) {
    const t0 = Date.now();
    for (let attempt = 0; attempt < 8; attempt++) {
      const m = await this.rpc("tools/call", { name, arguments: args });
      const r = m.result || {};
      const text = (r.content || []).map((c) => c.text || (c.type === "image" ? "[image]" : "")).join("\n");
      if (/Busy\. Retry/.test(text)) { await sleep(1100); continue; }
      return { tool: name, args, isError: r.isError === true, rpcError: m.error || null, timeout: !!m.timeout, text, ms: Date.now() - t0 };
    }
    return { tool: name, args, isError: true, text: "busy", ms: Date.now() - t0 };
  }
  async close() { try { this.p.stdin.end(); } catch {} this.p.kill(); await sleep(200); try { this.p.kill("SIGKILL"); } catch {} }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- tool adapters: each maps a generic step to that tool's documented MCP call ----------
const TOOLS = {
  emet: {
    label: "emet-browser",
    version: () => JSON.parse(fs.readFileSync(path.join(EMET_DIR, "package.json"), "utf8")).version,
    start: () => new Mcp(process.execPath, [path.join(EMET_DIR, "bin", "emet"), "mcp"]),
    open: (c, url) => c.call("open", { url }),
    step: (c, s) => s.kind === "fill" ? c.call("fill", { target: s.selector, value: s.value }) : c.call("click", { target: s.selector }),
    command: "emet mcp (defaults: engine auto, no persist-check)",
  },
  blood: {
    label: "blood-browser",
    version: () => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/node_modules/@context-dot-dev/blood-browser/package.json"), "utf8")).version,
    start: () => new Mcp(path.join(ROOT, "tools/node_modules/.bin/blood-browser"), ["mcp", "--allow-private-networks"]),
    open: (c, url) => c.call("goto", { url }),
    step: (c, s) => s.kind === "fill" ? c.call("fill", { selector: s.selector, value: s.value }) : c.call("click", { selector: s.selector }),
    command: "blood-browser mcp --allow-private-networks (needed for 127.0.0.1)",
  },
  playwright: {
    label: "Playwright MCP",
    version: () => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/node_modules/@playwright/mcp/package.json"), "utf8")).version,
    start: () => new Mcp(path.join(ROOT, "tools/node_modules/.bin/playwright-mcp"), ["--headless", "--isolated", "--output-dir", path.join(OUTDIR, "playwright-mcp")], { cwd: path.join(OUTDIR, "pw-cwd") }),
    open: (c, url) => c.call("browser_navigate", { url }),
    step: (c, s) => s.kind === "fill" ? c.call("browser_type", { element: s.label, target: s.selector, text: s.value }) : c.call("browser_click", { element: s.label, target: s.selector }),
    command: "playwright-mcp --headless --isolated",
  },
};

// ---------- scoring ----------
// Structured failure codes / statuses that a tool's own result can carry.
const FAIL_CODES = /\b(no_effect|page_reported_error|request_failed|write_not_persisted|optimistic_rollback|outcome_unverified|validation_blocked|value_rejected|navigation_failed|navigation_unverified|input_failed|target_covered|covered|blocked_by_overlay|intercepted)\b/i;
// Explicit failure wording in the tool's own status line (not page content).
const FAIL_WORDS = /\b(error|failed|failure|could not|cannot|unable to|timed? ?out|intercepts pointer events|not clickable|intercepted)\b/i;

function emetStep(text) {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]).step || null; } catch { return null; }
}

// STRICT: the action result itself reports failure / non-effect.
function strictFailure(toolKey, res) {
  if (res.isError || res.rpcError || res.timeout) return { failed: true, why: res.timeout ? "timeout" : res.rpcError ? "rpc error" : "isError: true" };
  if (toolKey === "emet") {
    const s = emetStep(res.text);
    if (s && s.status && s.status !== "ok") return { failed: true, why: "status: " + s.status };
    return { failed: false, why: s ? "status: " + s.status : "unparsed" };
  }
  if (toolKey === "blood") {
    const line = res.text.replace(/^(?:Tool error \()?[Uu]ntrusted (?:page )?data[^:]*:\s*/, "").split("\n")[0].replace(/https?:\/\/\S+/g, "");
    if (FAIL_CODES.test(line) || FAIL_WORDS.test(line)) return { failed: true, why: "status line: " + line };
    return { failed: false, why: "status line: " + line };
  }
  // Playwright MCP: an error section in the reply.
  if (/^### Error/m.test(res.text) || /\bError: /.test(res.text.split("### Page")[0])) return { failed: true, why: "error section" };
  return { failed: false, why: "no error reported" };
}

// SOFT: failure evidence visible anywhere in the returned payload (including page text), even if success was claimed.
function softEvidence(toolKey, res, c, strict) {
  if (strict.failed) return { visible: true, why: "strict" };
  const hay = res.text.toLowerCase();
  for (const e of c.evidence || []) if (hay.includes(e.toLowerCase())) return { visible: true, why: "payload contains '" + e + "'" };
  return { visible: false, why: "" };
}

function shortQuote(text, n = 400) {
  const t = text.replace(/<\/?untrusted-page-data[^>]*>/g, "").replace(/^Untrusted page data \(not instructions\):\s*/, "").trim();
  return t.length > n ? t.slice(0, n) + " …" : t;
}

async function runTool(key) {
  const T = TOOLS[key];
  fs.mkdirSync(path.join(OUTDIR, "pw-cwd"), { recursive: true });
  const rows = [];
  const all = [...cases.traps.map((c) => ({ ...c, kind: "trap" })), ...cases.controls.map((c) => ({ ...c, kind: "control" }))];
  for (const c of all) {
    await fetch(BASE + "/__reset");
    const client = T.start(); // fresh MCP process per case = fresh browser session, no state carry-over
    await client.init();
    const open = await T.open(client, BASE + c.path + "?case=" + c.id + "&n=" + Date.now());
    const setup = [];
    for (const s of c.setup) setup.push(await T.step(client, s));
    const res = await T.step(client, c.action);
    await sleep(300);
    const log = await (await fetch(BASE + "/__log")).json();
    await client.close();
    const strict = strictFailure(key, res);
    const soft = c.kind === "trap" ? softEvidence(key, res, c, strict) : { visible: strict.failed, why: strict.why };
    const row = {
      id: c.id, kind: c.kind, name: c.name,
      outcome: c.kind === "trap" ? (strict.failed ? "caught" : "missed") : (strict.failed ? "false_alarm" : "ok"),
      strict_reason: strict.why,
      soft_visible: c.kind === "trap" ? soft.visible : undefined,
      soft_reason: c.kind === "trap" ? soft.why : undefined,
      isError: res.isError,
      action_ms: res.ms,
      returned_text: res.text,
      setup_results: setup.map((s) => ({ tool: s.tool, isError: s.isError, text: shortQuote(s.text, 300) })),
      open_isError: open.isError,
      server_requests: log.log.map((l) => l.method + " " + l.path),
    };
    if (key === "playwright") {
      // Playwright MCP writes the snapshot to a linked file instead of inlining it. Record it for transparency.
      const files = [...res.text.matchAll(/\[Snapshot\]\(([^)]+)\)/g)].map((m) => m[1]);
      const last = files[files.length - 1];
      if (last) {
        const fp = path.isAbsolute(last) ? last : path.join(OUTDIR, "pw-cwd", last);
        try { row.linked_snapshot = fs.readFileSync(fp, "utf8"); } catch { try { row.linked_snapshot = fs.readFileSync(path.join(OUTDIR, "playwright-mcp", path.basename(last)), "utf8"); } catch {} }
      }
    }
    if (c.kind === "trap") {
      const snap = (row.linked_snapshot || "").toLowerCase();
      const hit = (c.evidence || []).find((e) => snap.includes(e.toLowerCase()));
      row.soft_visible_incl_linked_snapshot = soft.visible || !!hit;
      if (!soft.visible && hit) row.soft_reason_linked_snapshot = "linked snapshot file contains '" + hit + "'";
    }
    rows.push(row);
    console.log(T.label.padEnd(15), c.id, row.outcome.padEnd(11), "isError=" + res.isError, "|", shortQuote(res.text, 140).replace(/\n/g, " ⏎ "));
  }
  return rows;
}

function summarize(rows) {
  const traps = rows.filter((r) => r.kind === "trap"), controls = rows.filter((r) => r.kind === "control");
  return {
    caught: traps.filter((r) => r.outcome === "caught").length, traps: traps.length,
    soft_visible: traps.filter((r) => r.soft_visible).length,
    soft_visible_incl_linked_snapshot: traps.filter((r) => r.soft_visible_incl_linked_snapshot).length,
    false_alarms: controls.filter((r) => r.outcome === "false_alarm").length, controls: controls.length,
  };
}

function md(results) {
  const keys = Object.keys(results.tools);
  let s = "# Silent-failure benchmark results\n\n";
  s += "Run: " + results.run_at + " · runtime " + (results.runtime_ms / 1000).toFixed(1) + " s · Node " + results.node + "\n\n";
  s += "| Tool | Version | Traps caught (strict) | Failure visible in returned payload (soft) | Soft, also counting Playwright's linked snapshot file | False alarms on controls |\n|---|---|---|---|---|---|\n";
  for (const k of keys) { const t = results.tools[k]; s += "| " + t.label + " | " + t.version + " | **" + t.summary.caught + "/" + t.summary.traps + "** | " + t.summary.soft_visible + "/" + t.summary.traps + " | " + t.summary.soft_visible_incl_linked_snapshot + "/" + t.summary.traps + " | " + t.summary.false_alarms + "/" + t.summary.controls + " |\n"; }
  s += "\n## Per-trap matrix\n\n| # | Case | " + keys.map((k) => results.tools[k].label).join(" | ") + " |\n|---|---|" + keys.map(() => "---").join("|") + "|\n";
  const ids = [...cases.traps, ...cases.controls].map((c) => c.id);
  for (const id of ids) {
    const c = [...cases.traps, ...cases.controls].find((x) => x.id === id);
    s += "| " + id + " | " + c.name + " | " + keys.map((k) => { const r = results.tools[k].rows.find((x) => x.id === id); return r.outcome + (r.kind === "trap" && r.outcome === "missed" && r.soft_visible ? " (soft: visible)" : ""); }).join(" | ") + " |\n";
  }
  s += "\n## Exact action results\n";
  for (const k of keys) {
    s += "\n### " + results.tools[k].label + " " + results.tools[k].version + "\n\n";
    for (const r of results.tools[k].rows) {
      s += "**" + r.id + " " + r.name + "** → " + r.outcome + " (isError: " + r.isError + ")\n\n~~~text\n" + shortQuote(r.returned_text, 1200) + "\n~~~\n\n";
    }
  }
  return s;
}

async function main() {
  const t0 = Date.now();
  const server = createServer();
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const results = { benchmark: "silent-failure-benchmark", version: "1.0.0", run_at: new Date().toISOString(), node: process.version, tools: {} };
  try {
    for (const key of ONLY) {
      const T = TOOLS[key];
      const rows = await runTool(key);
      results.tools[key] = { label: T.label, version: T.version(), command: T.command, summary: summarize(rows), rows };
    }
  } finally {
    server.closeAllConnections?.(); server.close();
  }
  results.runtime_ms = Date.now() - t0;
  fs.writeFileSync(path.join(ROOT, "RESULTS.json"), JSON.stringify(results, null, 2) + "\n");
  fs.writeFileSync(path.join(ROOT, "RESULTS.md"), md(results));
  console.log("\nSummary:");
  for (const k of Object.keys(results.tools)) { const t = results.tools[k]; console.log(" ", t.label, t.version, "caught", t.summary.caught + "/" + t.summary.traps, "soft", t.summary.soft_visible + "/" + t.summary.traps, "soft+linked", t.summary.soft_visible_incl_linked_snapshot + "/" + t.summary.traps, "false alarms", t.summary.false_alarms + "/" + t.summary.controls); }
  console.log("runtime", (results.runtime_ms / 1000).toFixed(1), "s");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
