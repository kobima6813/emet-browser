"use strict";
/* Aggregates bench/results/<tool>.json into bench/results/summary.json and prints a table. */
const fs = require("node:fs");
const path = require("node:path");
const dir = path.join(__dirname, "results");
const order = ["emet-auto", "emet-chromium", "pw-chrome", "pw-blood", "pw-lightpanda"];
const LABEL = { "emet-auto": "emet (auto: light engine)", "emet-light": "emet (light only)", "emet-chromium": "emet (Chromium engine)", "pw-chrome": "Playwright + Chrome", "pw-blood": "Playwright + Blood Browser", "pw-lightpanda": "Playwright + Lightpanda" };
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const sum = (a) => a.reduce((x, y) => x + y, 0);
const out = { generated: new Date().toISOString(), machine: {}, tools: [], scenarios: [] };
try {
  const cpu = fs.readFileSync("/proc/cpuinfo", "utf8");
  out.machine = { cpus: (cpu.match(/^processor/gm) || []).length, model: (/model name\s*:\s*(.*)/.exec(cpu) || [])[1] || "", mem_gb: +(Number(/MemTotal:\s+(\d+)/.exec(fs.readFileSync("/proc/meminfo", "utf8"))[1]) / 1048576).toFixed(1), node: process.version };
} catch { /* not linux */ }
const data = {};
for (const t of order) {
  const f = path.join(dir, t + ".json");
  if (!fs.existsSync(f)) continue;
  data[t] = JSON.parse(fs.readFileSync(f, "utf8"));
  const runs = Object.values(data[t].runs);
  const tasks = runs.filter((r) => r.expect_success), traps = runs.filter((r) => !r.expect_success);
  const okTasks = tasks.filter((r) => r.success);
  out.tools.push({
    id: t, label: LABEL[t] || t, runs: runs.length,
    tasks: tasks.length, tasks_ok: okTasks.length, traps: traps.length, traps_reported: traps.filter((r) => !r.success).length, false_ok: traps.filter((r) => r.success).length,
    median_wall_ms_tasks: median(okTasks.map((r) => r.wall_ms)), median_wall_ms_all: median(runs.map((r) => r.wall_ms)), total_wall_s: +(sum(runs.map((r) => r.wall_ms)) / 1000).toFixed(1),
    median_wall_ms_traps: median(traps.map((r) => r.wall_ms)),
    median_peak_mb: median(runs.map((r) => r.peak_pss_mb)), max_peak_mb: Math.max(...runs.map((r) => r.peak_pss_mb)),
    median_html_tokens: median(runs.filter((r) => r.html_tokens).map((r) => r.html_tokens)), median_aria_tokens: median(runs.filter((r) => r.aria_tokens).map((r) => r.aria_tokens)), median_map_tokens: median(runs.filter((r) => r.map_tokens).map((r) => r.map_tokens)),
    escalated: runs.filter((r) => r.escalated).length, exact_tokens: data[t].exact_tokens,
  });
}
const names = Object.keys((data[order.find((t) => data[t])] || { runs: {} }).runs);
for (const n of names) {
  const row = { name: n };
  for (const t of Object.keys(data)) {
    const r = data[t].runs[n];
    if (!r) continue;
    row.group = r.group;
    row.expect_success = r.expect_success;
    row[t] = { success: r.success, correct: r.correct, wall_ms: r.wall_ms, peak_mb: r.peak_pss_mb, reason: r.failure ? r.failure.code : null, message: r.failure ? String(r.failure.message || "").slice(0, 140) : null, html_tokens: r.html_tokens, aria_tokens: r.aria_tokens, map_tokens: r.map_tokens };
  }
  out.scenarios.push(row);
}
// token comparison on the final page of every scenario where all three representations exist
if (data["emet-auto"] && data["pw-chrome"]) {
  const pairs = [];
  for (const n of names) {
    const e = data["emet-auto"].runs[n], c = data["pw-chrome"].runs[n];
    if (e && c && e.map_tokens && c.html_tokens && c.aria_tokens) pairs.push({ name: n, html: c.html_tokens, aria: c.aria_tokens, map: e.map_tokens });
  }
  out.tokens = { pages: pairs.length, sum_html: sum(pairs.map((p) => p.html)), sum_aria: sum(pairs.map((p) => p.aria)), sum_map: sum(pairs.map((p) => p.map)), median_map_vs_html: median(pairs.map((p) => p.map / p.html)), median_map_vs_aria: median(pairs.map((p) => p.map / p.aria)) };
}
fs.writeFileSync(path.join(dir, "summary.json"), JSON.stringify(out, null, 1));
const pad = (s, n) => String(s).padEnd(n);
console.log(pad("tool", 30), pad("tasks ok", 10), pad("traps→fail", 11), pad("FALSE OK", 9), pad("med wall(tasks)", 16), pad("med peak MB", 12), "med tokens html/aria/map");
for (const t of out.tools) console.log(pad(t.label, 30), pad(`${t.tasks_ok}/${t.tasks}`, 10), pad(`${t.traps_reported}/${t.traps}`, 11), pad(t.false_ok, 9), pad(t.median_wall_ms_tasks + "ms", 16), pad(t.median_peak_mb, 12), `${t.median_html_tokens || "-"} / ${t.median_aria_tokens || "-"} / ${t.median_map_tokens || "-"}`);
if (out.tokens) console.log(`\nfinal-page tokens over ${out.tokens.pages} scenarios: HTML ${out.tokens.sum_html}, ariaSnapshot ${out.tokens.sum_aria}, emet map ${out.tokens.sum_map}  → map is ${(100 * out.tokens.sum_map / out.tokens.sum_html).toFixed(1)}% of HTML, ${(100 * out.tokens.sum_map / out.tokens.sum_aria).toFixed(1)}% of ariaSnapshot`);
console.log("machine:", JSON.stringify(out.machine));
