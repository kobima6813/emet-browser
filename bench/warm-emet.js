"use strict";
/* Warm mode for emet: one process, a fresh light engine per scenario (same isolation the baselines get from a
 * fresh browser context). Times exclude process startup.   node --experimental-vm-modules bench/warm-emet.js DIR BASE OUT */
const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const t0 = performance.now();
const { runScenario, parseScenario } = require("../src/runner");
require("../src/light/engine"); // load the engine now, so startup is not billed to the first scenario
const [dir, BASE, outFile, engine = "light"] = process.argv.slice(2);
(async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).scenarios;
  const result = { tool: "emet-" + engine, mode: "warm", isolation: "new engine per scenario", startup_ms: Math.round(performance.now() - t0), runs: [] };
  for (const m of manifest) {
    const scenario = parseScenario(fs.readFileSync(path.join(dir, m.file), "utf8"), { BASE });
    const ts = performance.now();
    const r = await runScenario(scenario, { engine });
    result.runs.push({ name: m.name, expect_success: m.expect_success, success: r.success, ms: Math.round(performance.now() - ts), failure: r.failure ? r.failure.code : null });
  }
  result.total_ms = Math.round(performance.now() - t0);
  fs.writeFileSync(outFile, JSON.stringify(result));
  process.exit(0);
})();
