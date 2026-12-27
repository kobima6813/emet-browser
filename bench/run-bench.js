"use strict";
/*
 * Benchmark harness: every tool runs every scenario as a fresh process (a cold CLI call, the way an agent harness
 * would invoke it), on this machine, against the local fixture sites. Measured from outside, identically for all:
 *   wall time (spawn → exit)  and  peak memory (sum of PSS over the tool's whole process tree, sampled every 40ms).
 *
 *   bench/isolation/isolated.sh node bench/run-bench.js --tool TOOL [--from N --to M] [--only substr] [--out FILE]
 *        [--set folder-under-scenarios] [--emet-root other-emet-folder]
 *   TOOL: emet-auto | emet-light | emet-chromium | pw-chrome | pw-blood | pw-lightpanda
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { performance } = require("node:perf_hooks");
let countTokens = null;
try {
  countTokens = require("gpt-tokenizer/encoding/o200k_base").countTokens;
} catch {
  countTokens = null;
}
const { estimateTokens } = require("../src/tokens");

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf("--" + n); return i === -1 ? d : args[i + 1]; };
const tool = opt("tool", "emet-auto");
const only = opt("only", "");
const root = path.join(__dirname, "..");
const dir = path.join(root, "scenarios", opt("set", "dev"));
const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).scenarios;
const outFile = opt("out", path.join(__dirname, "results", `${tool}.json`));
const emetRoot = path.resolve(opt("emet-root", root)); // another copy of emet (an older version) on the same scenarios
const from = Number(opt("from", 0));
const to = Number(opt("to", manifest.length));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tree(rootPid) {
  const children = new Map();
  for (const pid of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      if (!children.has(ppid)) children.set(ppid, []);
      children.get(ppid).push(Number(pid));
    } catch { /* ended */ }
  }
  const out = [];
  const stack = [rootPid];
  while (stack.length) { const p = stack.pop(); out.push(p); for (const c of children.get(p) || []) stack.push(c); }
  return out;
}
function pssKb(pids) {
  let kb = 0;
  for (const pid of pids) {
    try {
      const m = /^Pss:\s+(\d+) kB/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"));
      if (m) kb += Number(m[1]);
    } catch { /* ended */ }
  }
  return kb;
}

function runProcess(cmd, argv, { timeoutMs = 60000, env } = {}) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = spawn(cmd, argv, { stdio: ["ignore", "pipe", "pipe"], env: env || process.env, cwd: root });
    let stdout = "", stderr = "", peak = 0, procs = 1, done = false;
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d.toString().slice(0, 2000)));
    const sample = () => {
      if (done) return;
      const pids = tree(child.pid);
      const kb = pssKb(pids);
      if (kb > peak) peak = kb;
      if (pids.length > procs) procs = pids.length;
    };
    const timer = setInterval(sample, 40);
    const killer = setTimeout(() => { for (const pid of tree(child.pid).reverse()) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } } }, timeoutMs);
    child.on("exit", (code) => {
      done = true;
      clearInterval(timer);
      clearTimeout(killer);
      setTimeout(() => resolve({ code, stdout, stderr, wallMs: Math.round(performance.now() - t0), peakPssMb: +(peak / 1024).toFixed(1), processes: procs }), 5);
    });
    setTimeout(sample, 8);
  });
}

const tokens = (text) => (text ? (countTokens ? countTokens(text) : estimateTokens(text)) : 0);

(async () => {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  let existing = { tool, runs: {} };
  if (fs.existsSync(outFile) && !args.includes("--fresh")) existing = JSON.parse(fs.readFileSync(outFile, "utf8"));
  // fixture server as its own process, so its memory is never counted for any tool
  const server = spawn(process.execPath, [path.join(root, "fixtures", "server.js"), "0"], { stdio: ["ignore", "pipe", "inherit"] });
  const BASE = await new Promise((resolve) => server.stdout.on("data", (d) => { const m = /FIXTURES_URL=(\S+)/.exec(String(d)); if (m) resolve(m[1]); }));
  const node = process.execPath;
  const tmp = fs.mkdtempSync("/tmp/emet-bench-");
  const list = manifest.slice(from, to).filter((m) => !only || only.split(",").some((o) => m.name.includes(o)));
  for (const m of list) {
    const file = path.join(dir, m.file);
    const outJson = path.join(tmp, m.name + ".json");
    let r;
    if (tool.startsWith("emet-")) {
      const engine = tool.slice(5);
      r = await runProcess(node, ["--experimental-vm-modules", "--no-warnings", path.join(emetRoot, "bin", "emet"), "run", file, "--var", "BASE=" + BASE, "--engine", engine, "--compact", "--keep-html", "--out", outJson], { timeoutMs: 90000 });
    } else {
      r = await runProcess(node, [path.join(__dirname, "baselines", "pw-run.js"), "--tool", tool.slice(3), "--scenario", file, "--base", BASE, "--out", outJson], { timeoutMs: 90000 });
    }
    let res = null;
    try {
      res = JSON.parse(fs.readFileSync(outJson, "utf8"));
    } catch {
      res = null;
    }
    const success = Boolean(res && res.success);
    const rec = {
      name: m.name, group: m.group, expect_success: m.expect_success, success, correct: success === m.expect_success,
      false_ok: !m.expect_success && success, missed_task: m.expect_success && !success,
      wall_ms: r.wallMs, tool_ms: res ? res.timing.total_ms : null, peak_pss_mb: r.peakPssMb, processes: r.processes,
      failure: res ? res.failure : { code: "no_output", message: (r.stderr || "").slice(0, 200) },
      engine: res && res.engine ? res.engine.used : tool, escalated: Boolean(res && res.engine && res.engine.escalated),
      fidelity: res && res.engine && res.engine.fidelity ? res.engine.fidelity.level : undefined,
    };
    // fingerprints for the repeat-run consistency check (bench/consistency.js)
    const sha = (v) => require("node:crypto").createHash("sha1").update(typeof v === "string" ? v : JSON.stringify(v === undefined ? null : v)).digest("hex").slice(0, 12);
    rec.result_sha = sha(res ? res.result : null);
    rec.outcome = res ? [success ? "ok" : "fail", res.failure ? res.failure.code : "", ...(res.steps || []).map((st) => st.status + (st.reason ? ":" + st.reason.code : ""))].join(" ") : "no_output";
    const page = (res && res.page) || {};
    if (page.map) rec.map_sha = sha(page.map.replace(new RegExp(BASE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), "{{BASE}}"));
    if (page.html) { rec.html_bytes = Buffer.byteLength(page.html); rec.html_tokens = tokens(page.html); }
    if (page.map) { rec.map_bytes = Buffer.byteLength(page.map); rec.map_tokens = tokens(page.map); }
    if (page.aria) { rec.aria_bytes = Buffer.byteLength(page.aria); rec.aria_tokens = tokens(page.aria); }
    existing.runs[m.name] = rec;
    process.stdout.write(`${rec.correct ? "ok  " : "BAD "} ${m.expect_success ? "task" : "trap"} ${m.name.padEnd(30)} ${String(rec.wall_ms).padStart(6)}ms ${String(rec.peak_pss_mb).padStart(6)}MB ${success ? "success" : "FAILED "} ${rec.engine}${rec.escalated ? "(escalated)" : ""} ${rec.failure ? (rec.failure.code + ": " + String(rec.failure.message)).slice(0, 110) : ""}\n`);
  }
  existing.tool = tool;
  existing.exact_tokens = Boolean(countTokens);
  existing.updated = new Date().toISOString();
  fs.writeFileSync(outFile, JSON.stringify(existing, null, 1));
  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
  const runs = Object.values(existing.runs);
  const tasks = runs.filter((x) => x.expect_success), traps = runs.filter((x) => !x.expect_success);
  console.log(`\n${tool}: ${runs.length} runs | tasks ${tasks.filter((x) => x.success).length}/${tasks.length} | traps reported as failure ${traps.filter((x) => !x.success).length}/${traps.length} | FALSE OK ${traps.filter((x) => x.success).length}`);
  process.exit(0);
})();
