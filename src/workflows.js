"use strict";
/*
 * Saved site workflows: a multi-step job on a site, kept under a name and replayed with action verification and drift detection.
 *
 *   emet workflow save <name> <scenario.json>     keep a scenario under a name (add --verify to run it first)
 *   emet run <scenario.json> --save-workflow <name>   keep it after a run that succeeded
 *   emet workflow run <name> [--var NAME=VALUE]   replay
 *   emet workflow list | show <name> | delete <name>
 *
 * A workflow is the scenario plus what a verified run of it saw: which control every step landed on (role and
 * name). On replay
 *   - every step must come back verified; a step emet could not verify fails the replay;
 *   - a step that now resolves to another control than the one it was recorded on is not taken (workflow_drift):
 *     the page has changed since the recording, and a replay must not click whatever sits there now.
 *
 * What a step types into a recognized secret field is replaced by a {{PLACEHOLDER}}
 * when the workflow is saved, and has to be supplied again on every replay (--var, or the environment).
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const FORMAT = 1;
const SECRET_FIELD = /pass(?:word|code|phrase)|secret|\btoken\b|api[-_ ]?key|\bcvv\b|\bcvc\b|\bpin\b|\botp\b|security[-_ ]code|card[-_ ]?number|verification[-_ ]code|one[-_ ]time/i;
const ACTION_KEYS = ["goto", "click", "dblclick", "rightclick", "fill", "type", "clear", "select", "check", "uncheck", "press", "hover", "focus", "scroll", "submit", "upload", "wait", "extract", "expect", "snapshot", "back", "forward", "reload", "dismiss_consent"];

function storeDir(dir) {
  return path.resolve(dir || process.env.EMET_WORKFLOWS || path.join(os.homedir(), ".emet", "workflows"));
}

/** A name that is safe as a file name: letters, digits, dot, dash, underscore. */
function cleanName(name) {
  const n = String(name === undefined || name === null ? "" : name).trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(n) || n.includes("..")) throw Object.assign(new Error(`not a workflow name: ${JSON.stringify(n)} (letters, digits, . _ - ; at most 64 characters)`), { usage: true });
  return n;
}
const fileOf = (name, dir) => path.join(storeDir(dir), cleanName(name) + ".json");

function originOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : null;
  } catch {
    return null;
  }
}

/** The action a raw step asks for, and the object that holds its target and value. */
function shape(raw) {
  if (!raw || typeof raw !== "object") return { action: null, holder: null };
  if (raw.action) return { action: String(raw.action), holder: raw };
  const key = ACTION_KEYS.find((k) => k in raw);
  if (!key) return { action: null, holder: null };
  const v = raw[key];
  return { action: key, holder: v !== null && typeof v === "object" && !Array.isArray(v) ? v : raw, inline: !(v !== null && typeof v === "object" && !Array.isArray(v)) };
}

/**
 * Take what must not be kept out of a scenario: values typed into fields that hold a secret become placeholders.
 * A field counts as one when the step says so (secret: true), when its target names it, or when the recording
 * shows that the step landed on a field with such a name.
 * @returns {{ scenario: object, placeholders: string[], replaced: number }}
 */
function withoutSecrets(scenario, recorded) {
  const copy = JSON.parse(JSON.stringify(scenario));
  const placeholders = [];
  let replaced = 0;
  const offset = copy.url || copy.start_url ? 1 : 0; // the runner puts a goto step in front for "url"
  (copy.steps || []).forEach((raw, i) => {
    const { action, holder } = shape(raw);
    if (!holder || !/^(fill|type)$/.test(String(action))) return;
    const value = holder.value !== undefined ? holder.value : holder.text;
    if (value === undefined || value === null || /^\{\{[A-Za-z_][A-Za-z0-9_]*\}\}$/.test(String(value))) return;
    const rec = recorded && recorded[i + offset];
    const target = typeof holder.target === "string" ? holder.target : typeof holder.selector === "string" ? holder.selector : JSON.stringify(holder.target || "");
    const named = SECRET_FIELD.test(target) || Boolean(rec && rec.resolved && SECRET_FIELD.test(String(rec.resolved.name || "")));
    if (!holder.secret && !named) return;
    const label = (rec && rec.resolved && rec.resolved.name) || target;
    let name = String(label).toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32) || "SECRET";
    if (/^\d/.test(name)) name = "SECRET_" + name;
    while (placeholders.includes(name)) name += "_2";
    placeholders.push(name);
    if (holder.value !== undefined || holder.text === undefined) holder.value = `{{${name}}}`;
    else holder.text = `{{${name}}}`;
    holder.secret = true;
    replaced++;
  });
  return { scenario: copy, placeholders, replaced };
}

const variablesOf = (scenario) => [...new Set((JSON.stringify(scenario).match(/\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g) || []).map((m) => m.slice(2, -2)))];

// A stored scenario must never opt the caller into an existing browser session.
function detachBrowser(scenario) {
  if (scenario.options) {
    delete scenario.options.cdp;
    delete scenario.options.cdp_tab;
    delete scenario.options.cdp_allow_remote;
  }
  return scenario;
}

/**
 * Build the record that is written to disk.
 * @param {string} name
 * @param {object} scenario  a scenario as `emet run` takes it
 * @param {{ result?: object, description?: string }} [from]  a finished run of the scenario, if there was one
 */
function build(name, scenario, from = {}) {
  if (!scenario || typeof scenario !== "object" || (!scenario.url && !scenario.start_url && !(Array.isArray(scenario.steps) && scenario.steps.length))) throw Object.assign(new Error("a workflow needs a scenario with a url or steps"), { usage: true });
  const result = from.result && Array.isArray(from.result.steps) ? from.result : null;
  const cleaned = withoutSecrets(scenario, result ? result.steps : null);
  const body = detachBrowser(cleaned.scenario);
  const start = body.url || body.start_url || ((body.steps || []).map((s) => (s && typeof s === "object" ? (typeof s.goto === "string" ? s.goto : s.goto && s.goto.url) || (s.action === "goto" ? s.url : null) : null)).find(Boolean) || null);
  const wf = {
    emet_workflow: FORMAT,
    name: cleanName(name),
    description: from.description || body.description || undefined,
    saved_at: new Date().toISOString(),
    saved_by: "emet " + require("../package.json").version,
    origin: start ? originOf(start) : null,
    variables: variablesOf(body),
    scenario: body,
  };
  if (cleaned.replaced) wf.secrets_removed = cleaned.placeholders;
  if (result) {
    // which control each step landed on in the run this workflow was saved from
    wf.recording = {
      engine: result.engine ? result.engine.used : null,
      verified: Boolean(result.success),
      steps: result.steps.map((r) => ({ action: r.action, status: r.status, verified: Boolean(r.verified), ...(r.resolved ? { role: r.resolved.role, name: r.resolved.name } : {}) })),
    };
  }
  return wf;
}

function save(name, scenario, from = {}, dir) {
  const wf = build(name, scenario, from);
  const file = fileOf(name, dir);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const existed = fs.existsSync(file);
  if (existed && !from.overwrite) throw Object.assign(new Error(`a workflow named ${wf.name} exists already (use --overwrite to replace it)`), { usage: true });
  fs.writeFileSync(file, JSON.stringify(wf, null, 2) + "\n", { mode: 0o600 });
  return { workflow: wf, file, replaced: existed };
}

function load(name, dir) {
  const file = fileOf(name, dir);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    throw Object.assign(new Error(`no workflow named ${cleanName(name)} in ${storeDir(dir)}`), { usage: true });
  }
  let wf;
  try {
    wf = JSON.parse(text);
  } catch (e) {
    throw new Error(`the workflow file ${file} is not valid JSON: ${e.message}`);
  }
  if (!wf || wf.emet_workflow !== FORMAT || !wf.scenario || typeof wf.scenario !== "object") throw new Error(`${file} is not an emet workflow (format ${FORMAT})`);
  return { workflow: wf, file };
}

function list(dir) {
  const d = storeDir(dir);
  let names = [];
  try {
    names = fs.readdirSync(d).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return [];
  }
  const out = [];
  for (const f of names) {
    try {
      const { workflow: wf } = load(f.slice(0, -5), dir);
      out.push({ name: wf.name, origin: wf.origin, steps: (wf.scenario.steps || []).length + (wf.scenario.url || wf.scenario.start_url ? 1 : 0), variables: wf.variables || [], saved_at: wf.saved_at, verified: Boolean(wf.recording && wf.recording.verified), description: wf.description });
    } catch {
      /* not a workflow file: not listed */
    }
  }
  return out;
}

function remove(name, dir) {
  const file = fileOf(name, dir);
  if (!fs.existsSync(file)) throw Object.assign(new Error(`no workflow named ${cleanName(name)} in ${storeDir(dir)}`), { usage: true });
  fs.rmSync(file);
  return { deleted: cleanName(name), file };
}

/**
 * The scenario of a workflow, ready to run: placeholders filled, the replay's checks set.
 * @returns {{ scenario: object, missing: string[], expected: (object|null)[] }}
 */
function prepare(wf, vars = {}) {
  const text = JSON.stringify(wf.scenario);
  const missing = [];
  const esc = (v) => JSON.stringify(String(v)).slice(1, -1);
  const filled = text.replace(/\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (m, name) => {
    if (Object.hasOwn(vars, name)) return esc(vars[name]);
    if (process.env[name] !== undefined) return esc(process.env[name]);
    if (!missing.includes(name)) missing.push(name);
    return m;
  });
  const scenario = detachBrowser(JSON.parse(filled));
  scenario.name = scenario.name || wf.name;
  scenario.options = { ...(scenario.options || {}), require_verified: true };
  const expected = wf.recording && Array.isArray(wf.recording.steps) ? wf.recording.steps.map((s) => (s.role !== undefined || s.name !== undefined ? { role: s.role, name: s.name } : null)) : [];
  return { scenario, missing, expected };
}

/**
 * Replay a workflow and verify every required step.
 * @param {object} wf       a loaded workflow
 * @param {object} [opts]   runner options (engine, cdp, output, persist, …) plus vars: { NAME: value }
 */
async function run(wf, opts = {}) {
  const { runScenario } = require("./runner");
  const { vars, allowDrift, ...rest } = opts;
  const prepared = prepare(wf, vars || {});
  if (prepared.missing.length) throw Object.assign(new Error(`this workflow needs ${prepared.missing.map((m) => "--var " + m + "=…").join(" ")} (${prepared.missing.length === 1 ? "it is" : "they are"} not kept with the workflow)`), { usage: true });
  const result = await runScenario(prepared.scenario, {
    ...rest,
    expectResolved: allowDrift ? null : prepared.expected,
  });
  result.workflow = { name: wf.name, origin: wf.origin, saved_at: wf.saved_at, checks: { verification: "every step must be verified", drift: allowDrift ? "not checked" : "a step must land on the control it was recorded on" } };
  return result;
}

module.exports = { save, load, list, remove, run, build, prepare, withoutSecrets, storeDir, cleanName, FORMAT };
