"use strict";
/*
 * Scenario runner: scenario JSON in, result JSON out. See docs/SCENARIO.md for both formats.
 */
const { performance } = require("node:perf_hooks");
const { Session, normalizeStep } = require("./session");
const { findChromium } = require("./chromium/find");
const VERSION = require("../package.json").version;

// A report from the page is evidence of the outcome even on a very short
// document, which the fidelity audit may otherwise want to load again.
const persistenceOutcome = (code) => code === "write_not_persisted" || code === "persistence_unverified";
const pageOutcome = (code) => persistenceOutcome(code) || code === "login_required" || code === "workflow_regressed" ||
  code === "page_reported_error" || code === "error_page" || code === "optimistic_rollback" || code === "outcome_unverified";

class Escalate extends Error {
  constructor(reason, detail) {
    super(reason);
    this.reason = reason;
    this.detail = detail;
  }
}

function createEngine(kind, options) {
  if (kind === "chromium") {
    const { ChromiumEngine } = require("./chromium/engine");
    return new ChromiumEngine(options);
  }
  const { LightEngine } = require("./light/engine");
  return new LightEngine(options);
}

function checkValue(name, value, cond) {
  const fails = [];
  const c = cond !== null && typeof cond === "object" && !Array.isArray(cond) ? cond : { equals: cond };
  const str = value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
  const num = typeof value === "number" ? value : Number(String(str).replace(/[^0-9.+-eE]/g, ""));
  for (const [op, want] of Object.entries(c)) {
    if (op === "equals") {
      if (typeof want === "object" ? JSON.stringify(value) !== JSON.stringify(want) : String(str).trim() !== String(want).trim()) fails.push(`${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(value)}`);
    } else if (op === "contains") {
      if (!str.toLowerCase().includes(String(want).toLowerCase())) fails.push(`${name}: ${JSON.stringify(short(str))} does not contain ${JSON.stringify(want)}`);
    } else if (op === "not_contains") {
      if (str.toLowerCase().includes(String(want).toLowerCase())) fails.push(`${name}: contains ${JSON.stringify(want)}`);
    } else if (op === "matches") {
      if (!new RegExp(want, "i").test(str)) fails.push(`${name}: ${JSON.stringify(short(str))} does not match /${want}/`);
    } else if (op === "not_empty") {
      if (want && (value === null || value === undefined || str === "" || (Array.isArray(value) && value.length === 0))) fails.push(`${name}: empty`);
    } else if (op === "gt" || op === "gte" || op === "lt" || op === "lte") {
      const ok = op === "gt" ? num > want : op === "gte" ? num >= want : op === "lt" ? num < want : num <= want;
      if (!Number.isFinite(num) || !ok) fails.push(`${name}: ${JSON.stringify(value)} is not ${op} ${want}`);
    } else if (op === "length" || op === "min_length" || op === "max_length") {
      const len = Array.isArray(value) ? value.length : str.length;
      const ok = op === "length" ? len === want : op === "min_length" ? len >= want : len <= want;
      if (!ok) fails.push(`${name}: length ${len} fails ${op} ${want}`);
    } else if (op === "one_of") {
      if (!want.map(String).includes(String(str).trim())) fails.push(`${name}: ${JSON.stringify(value)} is not one of ${JSON.stringify(want)}`);
    } else fails.push(`${name}: unknown check ${op}`);
  }
  return fails;
}
const short = (s, n = 80) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const PAGE_KEYS = new Set(["url_contains", "url_matches", "url", "title_contains", "text", "no_text", "target", "visible", "no_target", "hidden", "value", "state"]);

async function runOnce(scenario, kind, opts) {
  const t0 = performance.now();
  const o = scenario.options || {};
  const engineOptions = {
    javascript: o.javascript !== false,
    userAgent: o.user_agent || opts.userAgent,
    navTimeoutMs: o.nav_timeout_ms || opts.navTimeoutMs || 30000,
    dialogs: o.dialogs || "accept",
    promptText: o.prompt_text === undefined ? null : o.prompt_text,
    blockTrackers: o.block_trackers !== false,
    block: o.block || [],
    proxy: o.proxy || opts.proxy,
    headless: opts.headless !== false,
    chromePath: opts.chromePath,
    viewport: o.viewport,
    allowFile: Boolean(o.allow_file || opts.allowFile),
  };
  // a browser that is already running (see ChromiumEngine._startAttached): only the Chromium engine can attach
  const cdp = opts.cdp || o.cdp;
  if (cdp && kind === "chromium") {
    engineOptions.cdp = cdp;
    engineOptions.cdpTab = opts.cdpTab || o.cdp_tab;
    engineOptions.cdpAllowRemote = Boolean(opts.cdpAllowRemote || o.cdp_allow_remote);
  }
  for (const k of ["loadBudgetMs", "actionBudgetMs", "settleTimeoutMs", "longRequestMs"]) {
    const snake = k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
    if (o[snake] !== undefined) engineOptions[k] = o[snake];
  }
  const engine = createEngine(kind, engineOptions);
  // auto mode with a browser on this machine: the light engine may ask a real layout engine whether an element is covered
  let layout = null;
  if (kind === "light" && opts.layoutCheck) {
    const { LayoutChecker } = require("./layout-check");
    layout = new LayoutChecker({ ...engineOptions, userAgent: undefined });
  }
  const session = new Session(engine, {
    busyTimeoutMs: o.busy_timeout_ms, strict: Boolean(o.strict), mapChars: o.max_map_chars || 0, stepTimeoutMs: o.step_timeout_ms || 15000, layout,
    diff: (opts.output || o.output) === "diff",
    diffLines: opts.diffLines || o.diff_lines,
    persist: opts.persist ?? opts.persist_check ?? o.persist_check ?? o.persist,
    persistRequired: Boolean(opts.persistRequired ?? o.persist_required),
  });
  const deadline = t0 + (o.timeout_ms || opts.timeoutMs || 120000);
  const result = {
    tool: "emet",
    version: VERSION,
    scenario: scenario.name || null,
    success: false,
    failure: null,
    result: {},
    extraction: {},
    steps: [],
    page: null,
    engine: { used: kind, mode: opts.mode || kind, escalated: null, fidelity: { level: "ok", issues: [] } },
    timing: { total_ms: 0, startup_ms: Math.round(t0), steps_ms: 0 },
    memory: {},
    network: {},
    warnings: [],
  };
  let worstFidelity = "ok";
  const rank = { ok: 0, suspect: 1, broken: 2 };
  const noteAudit = async content => {
    if (typeof engine.audit !== "function") return null;
    const a = await engine.audit(content);
    if (rank[a.level] > rank[worstFidelity]) {
      worstFidelity = a.level;
      result.engine.fidelity = { level: a.level, issues: a.issues };
    } else if (a.issues.length && !result.engine.fidelity.issues.length) result.engine.fidelity.issues = a.issues;
    return a;
  };
  let starting = true;
  try {
    if (typeof engine.start === "function") await engine.start();
    starting = false;
    if (engine.attached && engine.attachedTo) result.engine.attached = { endpoint: engine.attachedTo.endpoint, browser: engine.attachedTo.browser || undefined, tab: engine.adoptedTab ? "existing" : "own" };
    const steps = [];
    const startUrl = scenario.url || scenario.start_url;
    if (startUrl) steps.push({ action: "goto", url: startUrl });
    for (const s of scenario.steps || []) steps.push(s);
    // A map or action reference must come from the engine that can see
    // the controls. Resolve ordinary selectors in light mode first.
    const needsFrameMap = steps.length === 1 || steps.some(raw => {
      const step = normalizeStep(raw);
      return step.action === "snapshot" || step.target?.ref !== undefined || /^@\d+$/.test(step.target);
    });
    for (const raw of steps) {
      if (performance.now() > deadline) {
        result.failure = { step: result.steps.length, code: "scenario_timeout", message: `scenario exceeded ${o.timeout_ms || opts.timeoutMs || 120000}ms` };
        break;
      }
      // a replayed workflow: a step is taken only on the control it was recorded on (workflows.js)
      const recorded = Array.isArray(opts.expectResolved) ? opts.expectResolved[result.steps.length] : null;
      if (recorded && (recorded.role !== undefined || recorded.name !== undefined)) {
        const next = normalizeStep(raw);
        let now = null;
        if (next.target !== undefined) {
          try {
            now = await engine.call("resolve", next.target);
          } catch {
            now = null; // no page, or nothing matches: the step itself reports that
          }
        }
        if (now && now.ok && (now.role !== recorded.role || now.name !== recorded.name)) {
          const rec = {
            index: result.steps.length, action: next.action, target: next.target, status: "blocked", verified: true,
            reason: { code: "workflow_drift", message: `this step was recorded on ${recorded.role} ${JSON.stringify(recorded.name)}; on the page as it is now the same target is ${now.role} ${JSON.stringify(now.name)}. The step was not taken.`, recorded, found: { role: now.role, name: now.name } },
            ms: 0,
          };
          session.steps.push(rec);
          result.steps.push(rec);
          result.failure = { step: rec.index, action: rec.action, status: rec.status, ...rec.reason };
          break;
        }
      }
      const rec = await session.step(raw);
      // a replay takes no step on trust: one that was carried out but could not be verified fails it
      if (o.require_verified && rec.status === "ok" && rec.verified === false && !rec.optional && !normalizeStep(raw).allow_no_effect) {
        rec.action_outcome = { status: rec.status, verified: false };
        rec.status = "failed";
        rec.reason = { code: "step_not_verified", message: "the step was carried out, but its effect could not be verified" };
      }
      result.steps.push(rec);
      if (rec.effect && rec.effect.navigation && kind === "light") {
        const a = await noteAudit(session.navigationAudit);
        if (needsFrameMap && rec.status === "ok" && opts.mode === "auto" && opts.confirmFailures !== "never" && !session.sentNonGet) {
          const issue = engine.frameIssue();
          if (issue) {
            rec.status = "blocked";
            rec.reason = issue;
            rec.verified = false;
          }
        }
        if (!["frame_inaccessible", "blocked_page"].includes(rec.reason?.code) && a && a.level === "broken" && opts.mode === "auto" && !session.sentNonGet && !pageOutcome(rec.reason?.code)) throw new Escalate("light engine could not render this page faithfully", a.issues);
      }
      // The light engine could not rule out that the target is covered, and no layout check was possible here
      // (restricted two-stage run, or the layout check itself failed). In auto mode the whole run moves to the full
      // browser engine, as long as that cannot repeat a state-changing request.
      if (rec.reason && rec.reason.code === "not_verifiable_without_layout" && kind === "light" && opts.mode === "auto" && !session.sentNonGet) {
        throw new Escalate("a positioned layer may cover the target of this step; only a layout engine can tell", rec.reason.maybe_covered_by);
      }
      // A challenge can be specific to the light client, even on an otherwise
      // faithfully rendered page. Keep the original failure if Chromium cannot start.
      if ((rec.reason?.code === "frame_inaccessible" || (rec.reason?.code === "blocked_page" && !rec.optional)) &&
          kind === "light" && opts.mode === "auto" && opts.confirmFailures !== "never" && !session.sentNonGet) {
        // Stop here even under continue_on_failure. A later write would make the handoff unsafe.
        result.failure = { step: rec.index, action: rec.action, status: rec.status, ...rec.reason };
        result.escalate = { reason: rec.reason.message, issues: [{ kind: rec.reason.code, step: rec.index }] };
        break;
      }
      if (rec.reason?.code === "frame_input_unsupported" && kind === "light" && opts.mode === "auto" && opts.confirmFailures !== "never" && !session.sentNonGet) {
        throw new Escalate(rec.reason.message, [{ kind: rec.reason.code, step: rec.index }]);
      }
      if (rec.status !== "ok" && !rec.optional) {
        result.failure = { step: rec.index, action: rec.action, status: rec.status, code: rec.reason ? rec.reason.code : rec.status, message: rec.reason ? rec.reason.message : rec.status };
        if (rec.reason && rec.reason.certain) result.failure.certain = true;
        if (!o.continue_on_failure) break;
      }
    }
    // Share the visible text walk with the final fidelity audit.
    let finalAudit;
    const page = await session.observe({
      map: o.map === undefined ? "full" : o.map, maxChars: o.max_map_chars || 0, keepHtml: Boolean(opts.keepHtml),
      onAudit: content => { finalAudit = content; },
    });
    if (kind === "light") await noteAudit(finalAudit);
    result.page = page;
    const stepFailure = result.failure;

    // extraction
    let extractionOk = true;
    const hiddenKeys = [];
    if (scenario.extract && page.url) {
      const raw = await session.extract(scenario.extract);
      result.extraction = raw;
      for (const [k, v] of Object.entries(raw)) {
        result.result[k] = v.value;
        const spec = scenario.extract[k];
        const optional = spec && typeof spec === "object" && spec.optional;
        const required = spec && typeof spec === "object" && spec.required;
        // The element is in the page but hidden: that is reported for this field ("no visible content"). It does not
        // undo the steps that succeeded, so it does not fail the run by itself (required:true makes it fail).
        if (!v.found && v.reason === "not_visible" && !required) hiddenKeys.push(k);
        else if (!v.found && !optional) extractionOk = false;
      }
    }
    for (const rec of result.steps) if (rec.action === "extract" && rec.extraction) for (const [k, v] of Object.entries(rec.extraction)) if (!v.found && v.reason === "not_visible" && !hiddenKeys.includes(k) && !(k in result.result && result.result[k] !== null)) hiddenKeys.push(k);
    if (hiddenKeys.length) result.warnings.push(`no visible content for: ${hiddenKeys.join(", ")} (the element exists in the page but is hidden)`);
    for (const rec of result.steps) if (rec.action === "extract" && rec.extraction) for (const [k, v] of Object.entries(rec.extraction)) if (!(k in result.result)) result.result[k] = v.value;

    if (Object.keys(result.result).length) result.provenance = require("./page-data").provenance(page.url, "result", "extraction");

    // expectations
    let expectOk = true;
    if (scenario.expect) {
      const failures = [];
      const pageConds = {};
      for (const [k, cond] of Object.entries(scenario.expect)) {
        if (PAGE_KEYS.has(k) && !(k in result.result)) pageConds[k] = cond;
        else if (k in result.result && result.result[k] === null && hiddenKeys.includes(k)) failures.push(`${k}: no visible content (the element exists in the page but is hidden)`);
        else if (k in result.result) failures.push(...checkValue(k, result.result[k], cond));
        else failures.push(`${k}: nothing was extracted under this name`);
      }
      if (Object.keys(pageConds).length && page.url) {
        const ex = await session._expect(pageConds);
        failures.push(...ex.failures);
      }
      expectOk = failures.length === 0;
      result.expectations = { pass: expectOk, failures };
    }

    const stateKind = page.state ? page.state.kind : "no_page";
    if (!stepFailure) {
      if (stateKind === "consent_wall" && page.state.reason === "content_hidden_until_consent" && !o.allow_consent_wall) {
        result.failure = { step: null, code: "consent_wall", message: "the page shows only a consent screen; its content is not available until a choice is made (use dismiss_consent)" };
      } else if (stateKind === "blocked" || stateKind === "error" || stateKind === "no_page") {
        result.failure = { step: null, code: stateKind === "blocked" ? "blocked_page" : stateKind === "error" ? "error_page" : "no_page", message: `final page state is ${stateKind}${page.state && page.state.detail ? ": " + page.state.detail : ""}` };
      } else if (!extractionOk) {
        const missing = Object.entries(result.extraction).filter(([k, v]) => !v.found && !(scenario.extract[k] && scenario.extract[k].optional) && !(v.reason === "not_visible" && !(scenario.extract[k] && scenario.extract[k].required))).map(([k, v]) => k + (v.error ? ` (${v.error})` : ""));
        const inaccessible = Object.entries(result.extraction).find(([key, v]) => v.reason === "frame_inaccessible" && !scenario.extract[key]?.optional);
        result.failure = inaccessible
          ? { step: null, code: "frame_inaccessible", message: inaccessible[1].error || "a frame could not be inspected" }
          : { step: null, code: "extraction_empty", message: "nothing found for: " + missing.join(", ") };
      } else if (!expectOk) {
        result.failure = { step: null, code: "expectation_failed", message: result.expectations.failures.join("; ") };
      }
    }
    result.success = result.failure === null;
    if (stateKind === "consent_wall") result.warnings.push("a consent screen is covering the final page");
    if (page.truncated) result.warnings.push("page map was truncated by max_map_chars");
    if (kind === "light" && worstFidelity !== "ok") result.warnings.push(`light engine fidelity: ${worstFidelity} — ${result.engine.fidelity.issues.map((i) => i.kind).join(", ")}`);
  } catch (e) {
    if (e instanceof Escalate) {
      result.escalate = { reason: e.reason, issues: e.detail };
      result.failure = { step: result.steps.length - 1, code: "light_engine_insufficient", message: e.reason };
    } else if (starting && cdp) {
      // the browser to attach to was not there, or was not one this run may use: said in one line, nothing was opened
      result.failure = { step: null, code: "browser_not_attached", message: String((e && e.message) || e).split("\n")[0].slice(0, 400), phase: "startup" };
    } else {
      result.failure = { step: result.steps.length, code: "internal_error", message: String((e && e.stack) || e).split("\n").slice(0, 4).join(" | ") };
      if (starting) result.failure.phase = "startup";
    }
  } finally {
    if (layout) {
      if (layout.stats.checks) {
        result.engine.layout_checks = { ...layout.stats };
        const lm = await layout.memory();
        if (lm) result.engine.layout_checks.browser_peak_pss_mb = lm.browser_peak_pss_mb;
        if (lm?.browser_peak_rss_mb != null) result.engine.layout_checks.browser_peak_rss_mb = lm.browser_peak_rss_mb;
      }
      await layout.close();
    }
    try {
      result.memory = typeof engine.memory === "function" ? await engine.memory() : {};
      result.network = engine.stats ? { requests: engine.stats.requests, bytes: engine.stats.bytes, blocked: engine.stats.blocked } : {};
      if (engine.stats && engine.stats.virtualMs) result.timing.page_time_fast_forwarded_ms = Math.round(engine.stats.virtualMs);
    } catch {
      /* engine already gone */
    }
    try {
      await engine.close();
    } catch {
      /* ignore */
    }
  }
  // Include writes outside an action's observation window, even during cleanup.
  result.safe_to_replay = !session.sentNonGet && result.failure?.code !== "internal_error";
  result.timing.total_ms = Math.round(performance.now() - t0);
  result.timing.steps_ms = result.steps.reduce((a, s) => a + (s.ms || 0), 0);
  return result;
}

// An initial click on a named search launcher can need real layout and
// animation timing. Decide before opening the page: once the page runs
// scripts a replay could duplicate a write. A search submitted after typing
// is a different operation and stays on the ordinary path.
function startsWithSearchLauncher(scenario) {
  if (scenario.options?.javascript === false || !Array.isArray(scenario.steps)) return false;
  for (const raw of scenario.steps) {
    const step = normalizeStep(raw);
    if (["goto", "snapshot", "wait", "expect", "extract"].includes(step.action)) continue;
    if (step.action !== "click" || step.force) return false;
    const t = step.target;
    if (t?.role && !/^(button|link|menuitem|tab|clickable)$/i.test(t.role)) return false;
    const name = typeof t === "string"
      ? /^(?:text=|label=|name=|role=(?:button|link|menuitem|tab)\[name=)(.+?)\]?$/i.exec(t.trim())?.[1]
      : t?.name || t?.text || t?.label;
    return typeof name === "string" && /(?:\b(?:search|find|buscar|suche|recherche)\b|חיפוש|חפש|بحث|検索|搜索)/i.test(name);
  }
  return false;
}

/**
 * Run a scenario.
 * engine: "light" | "chromium" | "auto" (usually light first; replay in Chromium when the light engine reports that it could
 * not render the page faithfully AND no state-changing request has been sent yet, so replaying cannot double-submit).
 */
async function runScenario(scenario, opts = {}) {
  const o = (scenario && scenario.options) || {};
  const full = await runScenarioCore(scenario, opts);
  // the compact form (diff.js), once the run is final: a result handed to a second stage stays whole
  if ((opts.output || o.output) === "diff" && !(full.engine && full.engine.deferred)) return require("./diff").compactResult(full);
  return full;
}

async function runScenarioCore(scenario, opts = {}) {
  const requested = (scenario.options && scenario.options.engine) || opts.engine || "auto";
  const confirm = (scenario.options && scenario.options.confirm_failures) || opts.confirmFailures || "auto";
  // attached to a running browser: that browser is the engine, and a run is never replayed in another one
  if (opts.cdp || (scenario.options && scenario.options.cdp)) return runOnce(scenario, "chromium", { ...opts, mode: "attached" });
  if (requested === "chromium") return runOnce(scenario, "chromium", { ...opts, mode: "chromium" });
  if (requested === "light") return runOnce(scenario, "light", { ...opts, mode: "light" });
  // Two-stage use (bin/emet-safe): stage 1 runs the light engine in a restricted process and may not start a
  // browser (deferChromium); stage 2 gets the stage-1 result (lightResult) and only does the Chromium part.
  const chrome = opts.deferChromium ? "deferred" : findChromium(opts.chromePath);
  if (requested === "auto" && chrome && !opts.deferChromium && !opts.lightResult &&
      confirm !== "never" && startsWithSearchLauncher(scenario)) {
    const full = await runOnce(scenario, "chromium", { ...opts, mode: "auto" });
    full.engine.selection_reason = "initial search launcher click";
    // Only start-up can fail before a scenario step has had a chance to run.
    if (full.failure?.phase !== "startup") return full;
    const fallback = await runOnce(scenario, "light", { ...opts, mode: "light", layoutCheck: false });
    fallback.engine.mode = "auto";
    fallback.engine.confirmation = "unavailable";
    fallback.warnings.push("Chromium failed to start before navigation. Used the light engine.");
    fallback.timing.total_ms += full.timing.total_ms;
    return fallback;
  }
  const first = opts.lightResult || (await runOnce(scenario, "light", { ...opts, confirmFailures: confirm, mode: chrome ? "auto" : "light", layoutCheck: Boolean(chrome) && !opts.deferChromium }));
  if (!chrome) {
    if (first.engine.fidelity.level !== "ok") first.warnings.push("no Chromium found on this machine: cannot confirm this result with a full browser engine");
    first.engine.mode = "auto (no chromium available)";
    return first;
  }
  first.engine.mode = "auto";
  const fidelity = first.engine.fidelity.level;
  // A second engine must never repeat the action whose persistence was in doubt.
  if (persistenceOutcome(first.failure?.code) || first.failure?.code === "outcome_unverified" || (pageOutcome(first.failure?.code) && confirm !== "always")) {
    first.engine.confirmation = "not_needed";
    return first;
  }
  const doubtful = !first.success && failureMayBeEngineArtifact(first.failure);
  // a failure the light engine could prove (dead control, markup-hidden element, layer over the whole window, …) with a
  // faithfully rendered page needs no second run
  if (!first.success && !first.escalate && fidelity === "ok" && first.failure && first.failure.certain && confirm !== "always") first.engine.confirmation = "not_needed";
  const want =
    Boolean(first.escalate) ||
    (!first.success && (fidelity !== "ok" || confirm === "always" || (confirm === "auto" && doubtful))) ||
    (first.success && fidelity === "broken");
  if (!want || confirm === "never") return first;
  if (!first.safe_to_replay) {
    first.warnings.push(
      fidelity !== "ok"
        ? "the light engine may not have rendered this page faithfully, but the run already sent state-changing requests, so it was NOT replayed in Chromium (replaying could submit twice)"
        : "this failure was not double-checked in the full browser engine, because the run had already sent a state-changing request (replaying could submit twice)",
    );
    first.engine.confirmation = "skipped_unsafe_to_replay";
    return first;
  }
  if (opts.deferChromium) {
    first.engine.deferred = { to: "chromium", reason: first.escalate ? first.escalate.reason : fidelity !== "ok" ? `light fidelity ${fidelity}` : "double-check of a light-engine failure" };
    return first;
  }
  const second = await runOnce(scenario, "chromium", { ...opts, mode: "auto" });
  if (second.failure && second.failure.code === "internal_error" && !second.steps.length) {
    first.warnings.push("the full browser engine could not be used to double-check this result: " + String(second.failure.message || "").slice(0, 160));
    first.engine.confirmation = "unavailable";
    return first;
  }
  second.engine.mode = "auto";
  second.engine.escalated = {
    from: "light",
    reason: first.escalate
      ? first.escalate.reason
      : fidelity !== "ok"
        ? `light run ${first.success ? "succeeded" : "failed"} with fidelity ${fidelity}`
        : `double-checking a failure seen in the light engine (${first.failure ? first.failure.code : "failed"})`,
    same_outcome: first.escalate ? null : first.success === second.success,
    light_fidelity: first.engine.fidelity,
    light_failure: first.failure,
    light_ms: first.timing.total_ms,
  };
  if (!first.success && !first.escalate && second.success) {
    second.warnings.push(
      `the light engine failed${first.failure && first.failure.step ? " at step " + first.failure.step : ""} (${first.failure ? first.failure.code : "failed"}) but the full browser engine succeeded; this result is from the full browser engine`,
    );
  }
  second.timing.total_ms += first.timing.total_ms;
  second.timing.light_attempt_ms = first.timing.total_ms;
  return second;
}

// Failures that the server or the page itself spelled out are the same in any engine: replaying them proves
// nothing. Everything else (element missing, click without effect, wait that never ends, ...) could also be a
// gap of the light engine, so in auto mode it is double-checked in the full browser engine when that is safe.
const SAME_IN_ANY_ENGINE = new Set([
  // the server answered, and said no
  "http_error", "error_page", "login_required", "workflow_regressed", "dns_error", "connection_refused",
  // the page itself spelled the outcome out
  "consent_wall", "consent_still_blocking", "validation_blocked", "page_reported_error", "request_failed", "disabled", "read_only",
  // the scenario is wrong, not the page
  "invalid_url", "bad_step", "unknown_action", "no_history", "no_target", "invalid_target", "ambiguous_target", "not_a_select", "not_checkable", "not_editable",
  // replaying would only repeat the wait
  "document_too_large", "scenario_timeout",
]);
function failureMayBeEngineArtifact(failure) {
  if (!failure) return false;
  if (failure.certain) return false; // proven by the light engine itself (see Session: reason.certain)
  if (SAME_IN_ANY_ENGINE.has(failure.code)) return false;
  if (failure.action === "goto" && failure.code === "timeout") return false; // the server stayed silent
  return true;
}

function parseScenario(text, vars = {}) {
  // {{NAME}} placeholders are filled from vars, then from the environment (e.g. {{BASE}} for a local test server)
  const filled = String(text).replace(/\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (m, name) => (name in vars ? vars[name] : process.env[name] !== undefined ? process.env[name] : m));
  const s = JSON.parse(filled);
  if (Array.isArray(s)) return { steps: s };
  if (typeof s === "string") return { url: s };
  return s;
}

module.exports = { runScenario, runOnce, parseScenario, normalizeStep, VERSION };
