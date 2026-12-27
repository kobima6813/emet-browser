"use strict";
/* Development check: run scenarios/dev against the local fixtures (server in its own process) and compare with
 * the manifest.
 *   node --experimental-vm-modules bench/dev.js [--engine light|chromium|auto] [--only substr,substr] [--skip substr]
 *        [--verbose] [--json file] [--root other-emet-folder]
 * --root runs another copy of emet (for example 0.1.0) on the same scenarios and fixtures.                       */
const fs = require("node:fs");
const path = require("node:path");
const { startFixtures } = require("../fixtures/start");
const rootArg = process.argv.indexOf("--root");
const ROOT = rootArg === -1 ? path.join(__dirname, "..") : path.resolve(process.argv[rootArg + 1]);
const { runScenario, parseScenario } = require(path.join(ROOT, "src", "runner"));
if (!process.env.EMET_NO_HARDEN) require(path.join(ROOT, "src", "light", "harden")).harden(); // same as the CLI
process.on("unhandledRejection", (e) => process.env.EMET_DEBUG && console.error("unhandledRejection", e));
process.on("uncaughtException", (e) => console.error("uncaughtException", e && e.stack));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf("--" + n); return i === -1 ? d : args[i + 1]; };
const engine = opt("engine", "light");
const only = opt("only", "");
const skip = opt("skip", "");
const jsonOut = opt("json", "");
const verbose = args.includes("--verbose");
const dir = path.join(__dirname, "..", "scenarios", "dev");
const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).scenarios;

(async () => {
  const fixtures = await startFixtures();
  const BASE = fixtures.base;
  let okTasks = 0, tasks = 0, okTraps = 0, traps = 0, falseOk = 0, ms = 0, escalated = 0, layoutRuns = 0;
  const bad = [];
  const rows = [];
  const honest = []; // tasks this engine cannot do and said so
  for (const m of manifest) {
    if (only && !only.split(",").some((o) => m.name.includes(o))) continue;
    if (skip && skip.split(",").some((o) => m.name.includes(o))) continue;
    const scenario = parseScenario(fs.readFileSync(path.join(dir, m.file), "utf8"), { BASE });
    const r = await runScenario(scenario, { engine });
    ms += r.timing.total_ms;
    // light-only runs: a task marked "needs-full-browser" is expected to end as an honest failure
    // "needs-layout": the light engine alone cannot verify the click and must say so (not confirm it)
    const expectSuccess = m.expect_success && !(engine === "light" && (m.group === "needs-full-browser" || m.group === "needs-layout"));
    const correct = r.success === expectSuccess;
    if (r.engine.escalated) escalated++;
    if (r.engine.layout_checks && r.engine.layout_checks.checks) layoutRuns++;
    rows.push({ name: m.name, group: m.group, expect_success: m.expect_success, success: r.success, correct, engine: r.engine.used, escalated: Boolean(r.engine.escalated), confirmation: r.engine.confirmation || null, layout_checks: r.engine.layout_checks ? r.engine.layout_checks.checks : 0, code: r.failure ? r.failure.code : null, message: r.failure ? String(r.failure.message).slice(0, 200) : null, ms: r.timing.total_ms, warnings: r.warnings });
    if (m.expect_success) { tasks++; if (r.success) okTasks++; else if (correct) honest.push(m.name); } else { traps++; if (correct) okTraps++; else falseOk++; }
    const why = r.failure ? `${r.failure.code}: ${r.failure.message}` : "";
    const line = `${correct ? "ok  " : "BAD "} ${m.expect_success ? "task" : "trap"} ${m.name.padEnd(30)} ${String(r.timing.total_ms).padStart(5)}ms ${r.engine.used.padEnd(8)} ${r.success ? "success" : "FAILED "} ${why.slice(0, 150)}`;
    if (!correct || verbose) console.log(line);
    if (!correct) {
      bad.push(m.name);
      if (r.result && Object.keys(r.result).length) console.log("       result:", JSON.stringify(r.result).slice(0, 300));
      if (r.expectations && !r.expectations.pass) console.log("       expect:", r.expectations.failures.join("; ").slice(0, 300));
      for (const s of r.steps) if (s.status !== "ok" || !m.expect_success) console.log(`       step ${s.index} ${s.action} → ${s.status} ${s.reason ? s.reason.code + ": " + String(s.reason.message).slice(0, 160) : ""} ${s.effect && s.effect.summary ? "| " + s.effect.summary : ""}`);
      if (r.warnings.length) console.log("       warnings:", r.warnings.join(" | ").slice(0, 300));
    }
  }
  console.log(`\nengine=${engine}  tasks ${okTasks}/${tasks} succeeded   traps ${okTraps}/${traps} correctly reported as failed   FALSE OK: ${falseOk}   moved to the full browser: ${escalated}   asked it for a layout check: ${layoutRuns}   total ${ms}ms`);
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ engine, root: ROOT, tasks, ok_tasks: okTasks, traps, ok_traps: okTraps, false_ok: falseOk, escalated, layout_runs: layoutRuns, total_ms: ms, rows }, null, 1) + "\n");
  if (honest.length) console.log(`needs the full browser engine, reported as an honest failure here: ${honest.join(", ")}`);
  if (bad.length) console.log("mismatches:", bad.join(", "));
  await fixtures.stop();
  setTimeout(() => process.exit(bad.length ? 1 : 0), 50);
})();
