"use strict";
/* Repeat-run consistency: compares the outcome, the extracted result and the final page map of every scenario
 * across repeated cold runs of the same tool.   node bench/consistency.js emet-auto emet-auto.r2 emet-auto.r3   */
const fs = require("node:fs");
const path = require("node:path");
const names = process.argv.slice(2);
const sets = names.map((n) => JSON.parse(fs.readFileSync(path.join(__dirname, "results", n + ".json"), "utf8")).runs);
const all = Object.keys(sets[0]);
const diff = { outcome: [], result: [], map: [] };
const walls = [];
for (const name of all) {
  const recs = sets.map((s) => s[name]);
  if (new Set(recs.map((r) => r.outcome)).size > 1) diff.outcome.push(name);
  if (new Set(recs.map((r) => r.result_sha)).size > 1) diff.result.push(name);
  if (new Set(recs.map((r) => r.map_sha)).size > 1) diff.map.push(name);
  const w = recs.map((r) => r.wall_ms);
  walls.push({ name, min: Math.min(...w), max: Math.max(...w), spread_pct: Math.round(((Math.max(...w) - Math.min(...w)) / Math.min(...w)) * 100) });
}
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const out = {
  tool: names[0], repeats: names.length, scenarios: all.length,
  identical_outcome: all.length - diff.outcome.length, identical_result: all.length - diff.result.length, identical_final_map: all.length - diff.map.length,
  differing: diff,
  median_wall_ms_per_repeat: sets.map((s) => med(Object.values(s).filter((r) => r.expect_success).map((r) => r.wall_ms))),
  median_spread_pct: med(walls.map((w) => w.spread_pct)),
  crashes_or_no_output: sets.reduce((a, s) => a + Object.values(s).filter((r) => r.outcome === "no_output").length, 0),
};
fs.writeFileSync(path.join(__dirname, "results", "consistency.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
