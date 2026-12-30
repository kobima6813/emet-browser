"use strict";
/*
 * The compact form of a run: for every step, emet's verdict on it and what it changed on the page. Nothing else.
 *
 * A full result carries the page map and, per step, everything that was observed: requests, signals, timings.
 * An agent that drives a page step by step has seen the page once and needs, after each step, two things: did it
 * work (the verdict emet verified), and what is different now (the lines of the page map that appeared and went,
 * with the references of new controls, so the next step can be addressed without asking for the whole map again).
 *
 *   emet run scenario.json --diff          { "options": { "output": "diff" } } in a scenario
 *   { "method": "set", "params": { "output": "diff" } }   in `emet serve`
 *
 * The step records are produced by the session (session-extras.js: rec.diff); this file only chooses what to keep.
 */
const { estimateTokens } = require("./tokens");

const short = (s, n) => (typeof s === "string" && s.length > n ? s.slice(0, n - 1) + "…" : s);

/** One step, compact: verdict first, then what changed. */
function compactStep(rec) {
  const out = { i: rec.index, action: rec.action };
  if (rec.target !== undefined) out.target = typeof rec.target === "string" ? short(rec.target, 80) : rec.target;
  else if (rec.url) out.url = rec.url;
  out.status = rec.status;
  out.verified = Boolean(rec.verified);
  if (rec.reason) {
    out.code = rec.reason.code;
    out.message = short(String(rec.reason.message || ""), 240);
  }
  if (rec.optional) out.optional = true;
  if (rec.engine_switch) out.engine_switch = rec.engine_switch;
  if (rec.effect && rec.effect.summary && rec.status === "ok") out.summary = short(String(rec.effect.summary), 200);
  if (rec.effect && rec.effect.value !== undefined) out.value = short(String(rec.effect.value), 120);
  if (rec.diff) out.diff = rec.diff;
  if (rec.extraction || rec.diff) out.provenance = require("./page-data").provenance(rec.url, ...(rec.extraction ? ["extracted"] : []), ...(rec.diff ? ["diff"] : []));
  if (rec.extraction) {
    out.extracted = {};
    for (const [k, v] of Object.entries(rec.extraction)) out.extracted[k] = v && typeof v === "object" && "value" in v ? v.value : v;
  }
  if (rec.expect && !rec.expect.pass) out.expect_failures = rec.expect.failures;
  if (rec.persistence) {
    out.persisted = rec.persistence.persisted;
    if (rec.persistence.suspected_loss) out.suspected_loss = true;
    if (rec.persistence.persisted === false && rec.persistence.missing) out.not_persisted = rec.persistence.missing.map((m) => m.what);
    if (rec.persistence.note) out.persistence_note = rec.persistence.note;
  }
  if (rec.action_outcome) out.action_outcome = rec.action_outcome;
  if (rec.warnings && rec.warnings.length) out.warnings = rec.warnings.map((w) => short(String(w), 200));
  if (rec.note) out.note = rec.note;
  return out;
}

/**
 * A whole result, compact. The fields a caller decides on (success, failure, result, safe_to_replay) are kept
 * as they are; the page map, the per-step observations and the engine's accounts are left out.
 */
function compactResult(result) {
  if (!result || typeof result !== "object" || !Array.isArray(result.steps)) return result;
  const out = {
    tool: result.tool,
    version: result.version,
    output: "diff",
    scenario: result.scenario,
    success: result.success,
    failure: result.failure,
    steps: result.steps.map(compactStep),
  };
  if (result.provenance) out.provenance = result.provenance;
  if (result.result && Object.keys(result.result).length) out.result = result.result;
  if (result.expectations && !result.expectations.pass) out.expectations = result.expectations;
  if (result.page) out.page = { url: result.page.url, title: result.page.title, state: result.page.state ? result.page.state.kind : null, ...(result.page.interactive !== undefined ? { interactive: result.page.interactive } : {}) };
  out.engine = { used: result.engine ? result.engine.used : null, mode: result.engine ? result.engine.mode : null, ...(result.engine && result.engine.escalated ? { escalated_from: result.engine.escalated.from } : {}), ...(result.engine && result.engine.attached ? { attached: result.engine.attached } : {}) };
  if (result.workflow) out.workflow = result.workflow;
  if (result.warnings && result.warnings.length) out.warnings = result.warnings;
  out.safe_to_replay = result.safe_to_replay;
  out.timing = { total_ms: result.timing ? result.timing.total_ms : undefined };
  // what was saved: this output against the same run reported in full, map included
  try {
    const here = JSON.stringify(out).length;
    const full = JSON.stringify(result).length;
    out.size = { chars: here, tokens_est: estimateTokens(JSON.stringify(out)), full_chars: full, saved: full ? +(1 - here / full).toFixed(3) : 0 };
  } catch {
    /* sizes are a courtesy */
  }
  return out;
}

module.exports = { compactStep, compactResult };
