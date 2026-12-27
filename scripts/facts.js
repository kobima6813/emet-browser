"use strict";
/*
 * One place that reads bench/results/*.json and turns them into the numbers the report and the demo show.
 * Nothing is typed by hand: if a result file is missing, the fact is null and the documents say "not measured".
 *   node scripts/facts.js        → bench/results/facts.json
 */
const fs = require("node:fs");
const path = require("node:path");
const R = path.join(__dirname, "..", "bench", "results");
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(R, f), "utf8")); } catch { return null; } };
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const sum = (a) => a.reduce((x, y) => x + y, 0);
const pct = (a, b) => (b ? +((100 * a) / b).toFixed(1) : null);

function build() {
  const summary = read("summary.json");
  const warm = read("warm.json") || {};
  const consistency = read("consistency.json");
  const soak = read("soak.json");
  const real = read("pages-real.json");
  const local = read("pages-local.json");
  const estimate = read("token-estimate.json");
  const tests = read("tests.json");
  const auto = read("emet-auto.json");
  const ID = { emet: "emet-auto", emetChromium: "emet-chromium", chrome: "pw-chrome", blood: "pw-blood", lightpanda: "pw-lightpanda" };
  const tool = (id) => {
    const t = summary && summary.tools.find((x) => x.id === id);
    if (!t) return null;
    return { tasks: t.tasks, tasks_ok: t.tasks_ok, traps: t.traps, traps_reported: t.traps_reported, false_ok: t.false_ok, cold_ms: Math.round(t.median_wall_ms_tasks), cold_ms_all: Math.round(t.median_wall_ms_all), cold_mb: Math.round(t.median_peak_mb), max_mb: Math.round(t.max_peak_mb) };
  };
  const tools = {};
  for (const [k, id] of Object.entries(ID)) tools[k] = tool(id);
  const w = (id) => (warm[id] ? { ms: Math.round(warm[id].median_ms_tasks), ms_range: warm[id].median_ms_tasks_range.map(Math.round), mb: Math.round(warm[id].peak_pss_mb), mb_range: warm[id].peak_pss_mb_range.map(Math.round), tasks_ok: warm[id].tasks_ok, tasks: warm[id].tasks, false_ok: warm[id].false_ok, repeats: warm[id].repeats } : null);
  const facts = {
    generated: new Date().toISOString(),
    measured: summary ? summary.generated : null, // when the benchmark summary was computed from the runs
    machine: summary ? summary.machine : null,
    scenarios: tools.emet ? { total: tools.emet.tasks + tools.emet.traps, tasks: tools.emet.tasks, traps: tools.emet.traps } : null,
    tools,
    warm: { emet: w("emet-light"), chrome: w("pw-chrome"), blood: w("pw-blood"), lightpanda: w("pw-lightpanda") },
  };
  // how often auto mode stayed in the light engine
  if (auto) {
    const runs = Object.values(auto.runs);
    const light = runs.filter((r) => !r.escalated), browser = runs.filter((r) => r.escalated);
    facts.auto = {
      light_runs: light.length, light_ms: Math.round(median(light.map((r) => r.wall_ms))), light_mb: Math.round(median(light.map((r) => r.peak_pss_mb))),
      browser_runs: browser.length, browser_ms: Math.round(median(browser.map((r) => r.wall_ms))), browser_mb: Math.round(median(browser.map((r) => r.peak_pss_mb))),
      browser_tasks: browser.filter((r) => r.expect_success).map((r) => r.name), browser_traps: browser.filter((r) => !r.expect_success).length,
    };
  }
  // tokens
  facts.tokens = {};
  if (summary && summary.tokens) {
    const t = summary.tokens;
    facts.tokens.scenarios = { pages: t.pages, html: t.sum_html, aria: t.sum_aria, map: t.sum_map, map_vs_html_pct: pct(t.sum_map, t.sum_html), map_vs_aria_pct: pct(t.sum_map, t.sum_aria) };
  }
  const reps = (set, key) => (set ? set.pages.filter((p) => p.reps[key]).map((p) => p.reps[key]) : []);
  if (real) {
    const h = sum(reps(real, "chrome_html").map((r) => r.tokens)), a = sum(reps(real, "chrome_aria").map((r) => r.tokens)), m = sum(reps(real, "emet_light_map").map((r) => r.tokens)), c = sum(reps(real, "emet_chromium_map").map((r) => r.tokens));
    facts.tokens.real = {
      pages: real.pages.length, site: "pypi.org", html: h, aria: a, map: m, map_chromium: c, map_vs_html_pct: pct(m, h), map_vs_aria_pct: pct(m, a),
      map_recall_full: reps(real, "emet_light_map").filter((r) => r.recall === 1).length, aria_recall_full: reps(real, "chrome_aria").filter((r) => r.recall === 1).length,
      light_fidelity: [...new Set(reps(real, "emet_light_map").map((r) => r.fidelity))].join(", "),
      per_page: real.pages.map((p) => ({ name: p.name, html: p.reps.chrome_html.tokens, aria: p.reps.chrome_aria.tokens, map: p.reps.emet_light_map.tokens })),
    };
  }
  if (local) {
    const keys = ["chrome_html", "chrome_aria", "blood_markdown", "emet_light_map"];
    const s = {};
    for (const k of keys) s[k] = sum(reps(local, k).map((r) => r.tokens));
    facts.tokens.local = {
      pages: local.pages.length, html: s.chrome_html, aria: s.chrome_aria, blood_markdown: s.blood_markdown, map: s.emet_light_map,
      map_smallest_on: local.pages.filter((p) => keys.every((k) => !p.reps[k] || p.reps.emet_light_map.tokens <= p.reps[k].tokens)).length,
      map_recall_full: reps(local, "emet_light_map").filter((r) => r.recall === 1).length,
      blood_markdown_recall_full: reps(local, "blood_markdown").filter((r) => r.recall === 1).length,
      aria_recall_full: reps(local, "chrome_aria").filter((r) => r.recall === 1).length,
      html_recall_full: reps(local, "chrome_html").filter((r) => r.recall === 1).length,
      html_shows_hidden: local.pages.filter((p) => p.reps.chrome_html && p.reps.chrome_html.hidden_leaked && p.reps.chrome_html.hidden_leaked.length).length,
      map_shows_hidden: local.pages.filter((p) => p.reps.emet_light_map && p.reps.emet_light_map.hidden_leaked && p.reps.emet_light_map.hidden_leaked.length).length,
    };
  }
  facts.consistency = consistency ? { repeats: consistency.repeats, scenarios: consistency.scenarios, identical_outcome: consistency.identical_outcome, identical_result: consistency.identical_result, identical_map: consistency.identical_final_map, crashes: consistency.crashes_or_no_output, medians: consistency.median_wall_ms_per_repeat.map(Math.round) } : null;
  facts.soak = soak ? { navigations: soak.navigations, steps: soak.steps, failed: soak.failed, heap_first: soak.heap_mb_samples[0], heap_last: soak.heap_mb_samples[soak.heap_mb_samples.length - 1], ms_per_navigation: soak.ms_per_navigation } : null;
  facts.estimate = estimate ? { map_error_pct: estimate.kinds.map.total_error_pct, html_error_pct: estimate.kinds.html.total_error_pct, held_out: estimate.held_out_real_pages || [] } : null;
  facts.tests = tests;
  const probe = read("api-probe.json");
  facts.api_probe = probe ? { probes: probe.probes, identical: probe.identical, different: probe.different.length } : null;
  // Blood Browser through its own command line (no Playwright)
  const ro = read("read-only.json");
  facts.read_only = ro
    ? { pages: ro.pages, repeats: ro.repeats, blood: ro.tools.blood && { ms: Math.round(ro.tools.blood.median_ms), mb: Math.round(ro.tools.blood.median_mb), max_mb: Math.round(ro.tools.blood.max_mb) }, emet: ro.tools.emet && { ms: Math.round(ro.tools.emet.median_ms), mb: Math.round(ro.tools.emet.median_mb) }, chrome: ro.tools.chrome && { ms: Math.round(ro.tools.chrome.median_ms), mb: Math.round(ro.tools.chrome.median_mb) } }
    : null;
  const bn = read("blood-native.json");
  facts.blood_native = bn
    ? { version: bn.version, traps: bn.traps, reported_failure: bn.reported_failure, reported_success: bn.reported_success, refused: bn.refused, no_answer: bn.no_answer, not_run: bn.not_run, dead_button: (bn.rows.find((r) => r.name === "trap-dead-button") || {}).output || [], rows: bn.rows.map((r) => ({ name: r.name, status: r.status })) }
    : null;
  // traps, one row each
  if (summary) {
    facts.traps = summary.scenarios.filter((s) => !s.expect_success).map((s) => ({
      name: s.name,
      emet: s[ID.emet] ? { reported: !s[ID.emet].success, code: s[ID.emet].reason, message: s[ID.emet].message } : null,
      chrome: s[ID.chrome] ? { reported: !s[ID.chrome].success, code: s[ID.chrome].reason } : null,
      blood: s[ID.blood] ? { reported: !s[ID.blood].success, code: s[ID.blood].reason } : null,
      lightpanda: s[ID.lightpanda] ? { reported: !s[ID.lightpanda].success, code: s[ID.lightpanda].reason } : null,
    }));
    facts.missed_tasks = {};
    for (const [k, id] of Object.entries(ID)) facts.missed_tasks[k] = summary.scenarios.filter((s) => s.expect_success && s[id] && !s[id].success).map((s) => s.name);
  }
  return facts;
}

if (require.main === module) {
  const facts = build();
  fs.writeFileSync(path.join(R, "facts.json"), JSON.stringify(facts, null, 1));
  const { traps, ...short } = facts;
  console.log(JSON.stringify(short, null, 1));
}
module.exports = { build };
