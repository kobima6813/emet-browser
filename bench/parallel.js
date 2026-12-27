"use strict";
// Optional local throughput smoke check. Compare two extracted releases, one at a time.
// node bench/parallel.js [../emet-browser-0.2.0] [--batches 3]
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const path = require("node:path");
const { startFixtures } = require("../fixtures/start");
const exec = promisify(execFile);
const names = ["shop-search-price", "dyn-hebrew", "react-add-task", "dyn-autocomplete", "vue-sort",
  "htmx-greet", "dyn-login", "docs-pricing-team", "alpine-dropdown", "dyn-iframe"];
const here = path.resolve(__dirname, "..");
const opts = process.argv.slice(2);
const dirs = opts[0] && !opts[0].startsWith("--") ? [path.resolve(opts[0]), here] : [here];
const batches = opts.includes("--batches") ? Number(opts[opts.indexOf("--batches") + 1]) : 3;
const median = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

async function batch(dir, base) {
  const t0 = performance.now();
  const results = await Promise.all(names.map(async (name) => {
    const file = path.join(here, "scenarios/dev", name + ".json");
    const args = ["--experimental-vm-modules", "--no-warnings", path.join(dir, "bin/emet"),
      "run", file, "--compact", "--var", "BASE=" + base, "--engine", "light"];
    const { stdout } = await exec(process.execPath, args, { timeout: 60000, maxBuffer: 2 ** 21 });
    const result = JSON.parse(stdout);
    if (!result.success || result.engine.used !== "light") throw new Error(name + ": " + JSON.stringify(result.failure));
    return result;
  }));
  return {
    version: results[0].version,
    wall_ms: Math.round(performance.now() - t0),
    // Sum of per-process peaks. Not a simultaneous measurement or a unique memory count.
    sum_peak_rss_mib: Math.round(results.reduce((sum, r) => sum + r.memory.peak_rss_mb, 0)),
  };
}

(async () => {
  if (!Number.isInteger(batches) || batches < 1) throw new Error("--batches needs a positive integer");
  const fixtures = await startFixtures();
  try {
    const runs = new Map(dirs.map(dir => [dir, []]));
    for (let i = 0; i < batches; i++) {
      for (const dir of i % 2 ? [...dirs].reverse() : dirs) {
        const record = await batch(dir, fixtures.base);
        runs.get(dir).push(record);
        console.log(JSON.stringify(record));
      }
    }
    for (const results of runs.values()) {
      console.log(JSON.stringify({ version: results[0].version, parallel: names.length, passed: batches * names.length,
        median_wall_ms: median(results.map(x => x.wall_ms)), median_sum_peak_rss_mib: median(results.map(x => x.sum_peak_rss_mib)) }));
    }
  } finally {
    await fixtures.stop();
  }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
