"use strict";
/*
 * What changed between 0.1.0 and 0.2.0, in numbers. Everything is read from result files of runs on one machine:
 *   bench/results/emet-0.1.0-auto.json   cold runs of the 0.1.0 code on the 134 scenarios (bench/run-bench.js --emet-root)
 *   bench/results/emet-auto.json         cold runs of this version on the same scenarios
 *   bench/results/security-compare.json  test/security.test.js against the engine of each version
 *   bench/results/tests.json             the test record of this version
 *   bench/results/cover-vs-layout.json   cover analysis of the light engine against real layout
 *   bench/results/wordings-first-runs.json  first runs of the fresh wording lists (test/reactions.data.js)
 *     node scripts/round2.js   →  bench/results/round2.json
 */
const fs = require("node:fs");
const path = require("node:path");
const R = path.join(__dirname, "..", "bench", "results");
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(R, f), "utf8")); } catch { return null; } };
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function side(file, pick) {
  const r = read(file);
  if (!r) return null;
  const runs = Object.values(r.runs).filter(pick);
  const tasks = runs.filter((x) => x.expect_success), traps = runs.filter((x) => !x.expect_success);
  return {
    scenarios: runs.length, tasks: tasks.length, tasks_ok: tasks.filter((x) => x.success).length,
    traps: traps.length, traps_reported: traps.filter((x) => !x.success).length, false_ok: traps.filter((x) => x.success).length,
    false_ok_names: traps.filter((x) => x.success).map((x) => x.name), missed_tasks: tasks.filter((x) => !x.success).map((x) => x.name),
    median_wall_ms: Math.round(median(runs.map((x) => x.wall_ms))), median_peak_mb: Math.round(median(runs.map((x) => x.peak_pss_mb))),
    used_full_browser: runs.filter((x) => x.escalated).length, total_s: Math.round(runs.reduce((a, x) => a + x.wall_ms, 0) / 1000),
  };
}

function build() {
  const old75 = (x) => !x.name.startsWith("r2-"), new59 = (x) => x.name.startsWith("r2-");
  const out = {
    generated: new Date().toISOString(),
    round1_set: { v010: side("emet-0.1.0-auto.json", old75), v020: side("emet-auto.json", old75) },
    new_set: { v010: side("emet-0.1.0-auto.json", new59), v020: side("emet-auto.json", new59) },
    security: read("security-compare.json"),
    tests: read("tests.json"),
    cover: read("cover-vs-layout.json"),
    wordings: read("wordings-first-runs.json"),
  };
  // the new traps by what they test, with the answer of both versions
  const a = read("emet-0.1.0-auto.json"), b = read("emet-auto.json");
  if (a && b) {
    const groups = {};
    for (const [name, rb] of Object.entries(b.runs)) {
      if (!name.startsWith("r2-")) continue;
      const ra = a.runs[name];
      const g = (groups[rb.group] = groups[rb.group] || { scenarios: 0, right_v010: 0, right_v020: 0 });
      g.scenarios++;
      if (ra && ra.correct) g.right_v010++;
      if (rb.correct) g.right_v020++;
    }
    out.new_set.by_group = groups;
  }
  return out;
}

if (require.main === module) {
  const out = build();
  fs.writeFileSync(path.join(R, "round2.json"), JSON.stringify(out, null, 1));
  const { tests, cover, wordings, security, ...short } = out;
  console.log(JSON.stringify(short, null, 1));
}
module.exports = { build };
