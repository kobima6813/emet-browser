"use strict";
/*
 * emet — command line.
 *   emet run <scenario.json|-> [--engine auto|light|chromium] [--out FILE] [--compact] [--no-map]
 *   emet open <url> [--map|--text|--html|--json] [--engine …]
 *   emet workflow save|run|list|show|delete   save and replay site workflows
 *   emet check <url> --html FILE    request a remote check of supplied HTML
 *   emet serve                      JSON-lines session on stdin/stdout (one page session for an agent)
 *   emet doctor                     environment check
 */
const fs = require("node:fs");
const { stringifyPageData } = require("./page-data");
const path = require("node:path");
const vm = require("node:vm");

function reexecWithModules(argv) {
  // ES modules in pages need node:vm modules, which sit behind a flag. Re-run ourselves with it when missing.
  if (typeof vm.SourceTextModule === "function" || process.env.EMET_NO_REEXEC) return false;
  const args = ["--experimental-vm-modules", "--no-warnings", path.join(__dirname, "..", "bin", "emet"), ...argv];
  const env = { ...process.env, EMET_NO_REEXEC: "1" };
  // A plain node shebang works with BSD env and npm's Windows shims. On Unix replace
  // ourselves in place so parallel runs don't retain an extra Node process per agent.
  if (process.platform !== "win32" && typeof process.execve === "function") {
    try {
      process.execve(process.execPath, [process.execPath, ...args], env);
    } catch {
      // Some Node builds expose the API but do not implement it.
    }
  }
  const { spawnSync } = require("node:child_process");
  const r = spawnSync(process.execPath, args, { stdio: "inherit", env, windowsHide: true });
  if (r.error) process.stderr.write("emet: " + r.error.message + "\n");
  process.exit(r.status ?? 1);
}

function parseArgs(argv) {
  const out = Object.assign(Object.create(null), { _: [] });
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const key = (eq === -1 ? a.slice(2) : a.slice(2, eq)).replace(/-/g, "_");
      let val;
      if (eq !== -1) val = a.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith("--") && (!BOOL.has(key) || (key === "html" && out._[0] === "check"))) val = argv[++i];
      else val = true;
      if (key === "_") out.unknown_option = val;
      else if (key === "var") out[key] = (out[key] || []).concat(val);
      else out[key] = val;
    } else out._.push(a);
  }
  return out;
}
const BOOL = new Set([
  "diff", "persist_check", "no_persist_check", "cdp_allow_remote", "verify", "overwrite", "allow_drift", "compact",
  "no_map", "map", "text", "html", "json", "help", "version", "keep_html", "interactive", "no_js",
  "headful", "defer_chromium",
]);
const OPTIONS = new Set([
  ...BOOL, "engine", "chrome", "cdp", "cdp_tab", "out", "var", "save_workflow", "description", "dir",
  "confirm_failures", "diff_lines", "handoff", "light_result", "exit_on_close",
]);

function validateOptions(cmd, args) {
  const options = cmd === "check" ? new Set(["html", "task", "compact"]) : OPTIONS;
  for (const key of Object.keys(args)) {
    if (key === "_") continue;
    const flag = "--" + key.replaceAll("_", "-");
    if (!options.has(key)) throw new UsageError("unknown option " + flag);
    if ((!BOOL.has(key) || (cmd === "check" && key === "html")) && args[key] === true) {
      throw new UsageError(flag + " needs a value");
    }
  }
  if (args.engine && !["auto", "light", "chromium"].includes(args.engine)) {
    throw new UsageError("--engine takes auto, light or chromium");
  }
  if (args.confirm_failures && !["never", "auto", "always"].includes(args.confirm_failures)) {
    throw new UsageError("--confirm-failures takes never, auto or always");
  }
  if (args.persist_check !== undefined && args.no_persist_check !== undefined) {
    throw new UsageError("choose either --persist-check or --no-persist-check");
  }
}

const HELP = `emet — local browser automation with action verification

  emet run <scenario.json | ->      run a scenario, print the result JSON (exit 0 = success, 1 = failed)
       --engine auto|light|chromium   default: auto (light engine, Chromium only when it is needed and safe)
       --out FILE                     also write the JSON to FILE
       --compact                      single-line JSON
       --no-map                       leave the page map out of the output
       --var NAME=VALUE               fill {{NAME}} placeholders in the scenario (also read from the environment)
       --confirm-failures never|auto|always   double-check a light-engine failure in Chromium (default: auto)
       --keep-html                    include the rendered HTML in the output
       --diff                         compact output: per step, the verified verdict and what changed on the page
                                      (--diff-lines N: at most N changed lines per step, default 24)
       --no-persist-check             disable automatic save verification for run, workflow, serve or mcp
       --persist-check                enable verification explicitly. A confirmed mismatch fails the step
                                      with write_not_persisted
       --cdp PORT|URL                 work in a tab of a Chrome that is already running (started with
                                      --remote-debugging-port). Select a tab with --cdp-tab TEXT.
       --save-workflow NAME           after a run that succeeded, keep the scenario as a workflow
  emet workflow save NAME <scenario.json>   keep a scenario as a workflow (--verify: run it first; --overwrite)
  emet workflow run NAME [--var N=V]        verify each required step and check recorded controls for changes
  emet workflow list | show NAME | delete NAME      (--dir DIR or EMET_WORKFLOWS sets the storage location)
  emet check <url> --html FILE [--task TEXT]       send HTML to the configured service (- reads stdin)
       Set EMET_CLOUD_URL and EMET_CLOUD_API_KEY, or run emet cloud enable. A disabled check returns null.
       npx emet-browser cloud enable --url URL   reads the key from a hidden prompt or stdin.
       Exit 0 for ALLOW or disabled, 1 for REVIEW or BLOCK, 2 for usage errors, 3 for service errors.
  emet cloud enable --url URL       save the API key to a user-only credentials file (hidden prompt or stdin)
  emet cloud status | disable       show whether checks are configured, or remove the saved credentials
  emet cloud trust add|remove|list  manage the user trusted-sites allowlist used by MCP checks
  emet cloud task TEXT              pin the user's trusted instruction for MCP checks
  emet open <url>                   load one page and print its agent map
       --json | --text | --html       full JSON / plain page text / rendered HTML instead of the map
       --interactive                  only actionable elements
  emet mcp                          start an MCP server on stdin/stdout (see SKILL.md)
                                      Optional cloud checks stay off until emet cloud enable or EMET_CLOUD_MCP=1
  emet setup <agent> [--write]       preview agent configuration or explicitly install it (emet setup --help)
  emet serve                        keep one session open using JSON lines on stdin/stdout
  emet doctor                       check this machine (Node version, module support, Chromium)

  emet-safe <same commands>         the light engine with restrictions on the process that runs page scripts

See docs/SCENARIO.md for scenario and result formats, and README.md for examples.`;

async function readInput(file) {
  if (file === "-" || file === undefined) {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    return Buffer.concat(chunks).toString("utf8");
  }
  return fs.readFileSync(file, "utf8");
}

/** Options of `emet run` that `emet workflow run` takes as well. */
function sessionFlags(args) {
  const opts = {};
  if (args.diff) opts.output = "diff";
  if (args.diff_lines !== undefined) {
    const n = Number(args.diff_lines);
    if (!Number.isInteger(n) || n < 1 || n > 500) throw new UsageError("--diff-lines takes a number from 1 to 500");
    opts.diffLines = n;
    opts.output = "diff";
  }
  if (args.persist_check) opts.persist = true;
  if (args.no_persist_check) opts.persist = false;
  if (args.cdp !== undefined) {
    if (args.cdp === true) throw new UsageError("--cdp needs the debugging port or address of the running browser (e.g. --cdp 9222)");
    try {
      require("./chromium/cdp").parseEndpoint(args.cdp, { allowRemote: Boolean(args.cdp_allow_remote) });
    } catch (e) {
      throw new UsageError(e.message);
    }
    opts.cdp = String(args.cdp);
    if (args.cdp_tab !== undefined && args.cdp_tab !== true) opts.cdpTab = String(args.cdp_tab);
    if (args.cdp_allow_remote) opts.cdpAllowRemote = true;
  }
  return opts;
}

function varsOf(args) {
  const vars = Object.create(null);
  for (const v of [].concat(args.var || [])) {
    const i = String(v).indexOf("=");
    if (i < 1) throw new UsageError("--var needs NAME=VALUE");
    vars[String(v).slice(0, i)] = String(v).slice(i + 1);
  }
  return vars;
}

async function cmdWorkflow(args) {
  const workflows = require("./workflows");
  const sub = args._[1];
  const name = args._[2];
  const dir = args.dir === true ? undefined : args.dir;
  const print = (o) => process.stdout.write((stringifyPageData(o, args.compact ? undefined : 2)) + "\n");
  if (sub === "list" || sub === undefined) {
    print({ dir: workflows.storeDir(dir), workflows: workflows.list(dir) });
    return 0;
  }
  if (!name) throw new UsageError(`workflow ${sub} needs a name`);
  if (sub === "show") {
    print(workflows.load(name, dir).workflow);
    return 0;
  }
  if (sub === "delete" || sub === "remove") {
    print(workflows.remove(name, dir));
    return 0;
  }
  if (sub === "save") {
    const file = args._[3];
    if (!file) throw new UsageError("workflow save needs a scenario file (or - for stdin)");
    const { runScenario, parseScenario } = require("./runner");
    let text;
    let scenario;
    try {
      text = await readInput(file);
      scenario = JSON.parse(text); // kept as written: {{PLACEHOLDERS}} stay placeholders
      if (Array.isArray(scenario)) scenario = { steps: scenario };
      else if (typeof scenario === "string") scenario = { url: scenario };
    } catch (e) {
      throw new UsageError(`cannot read scenario ${file}: ${e.message}`);
    }
    let result = null;
    if (args.verify) {
      // a workflow is worth keeping when it works: run it once, with the checks a replay will apply
      result = await runScenario(parseScenario(text, varsOf(args)), { ...sessionFlags(args), output: undefined, engine: args.engine, chromePath: args.chrome, headless: !args.headful });
      if (!result.success) {
        print({ saved: false, reason: "the scenario did not succeed, so it was not kept", failure: result.failure, steps: result.steps.map((r) => ({ i: r.index, action: r.action, status: r.status, verified: r.verified, code: r.reason ? r.reason.code : undefined })) });
        return 1;
      }
    }
    const saved = workflows.save(name, scenario, { result, description: args.description === true ? undefined : args.description, overwrite: Boolean(args.overwrite) }, dir);
    // under emet-safe the file is written to a private copy of the folder and copied to its place afterwards
    const kept = process.env.EMET_WORKFLOW_HOME ? path.join(process.env.EMET_WORKFLOW_HOME, path.basename(saved.file)) : saved.file;
    print({ saved: true, name: saved.workflow.name, file: kept, origin: saved.workflow.origin, variables: saved.workflow.variables, ...(saved.workflow.secrets_removed ? { secrets_removed: saved.workflow.secrets_removed } : {}), verified: Boolean(result), replaced: saved.replaced });
    return 0;
  }
  if (sub === "run" || sub === "replay") {
    const { workflow } = workflows.load(name, dir);
    const result = await workflows.run(workflow, { ...sessionFlags(args), engine: args.engine, chromePath: args.chrome, headless: !args.headful, vars: varsOf(args), allowDrift: Boolean(args.allow_drift), keepHtml: Boolean(args.keep_html) });
    const text = stringifyPageData(result, args.compact ? undefined : 2);
    if (args.out) fs.writeFileSync(args.out, text + "\n");
    process.stdout.write(text + "\n");
    return result.success ? 0 : 1;
  }
  throw new UsageError(`unknown workflow command: ${sub} (save, run, list, show, delete)`);
}

async function cmdRun(args) {
  const { runScenario, parseScenario } = require("./runner");
  const file = args._[1];
  if (!file) throw new UsageError("run needs a scenario file (or - for stdin)");
  let scenario;
  let source;
  try {
    source = await readInput(file);
    scenario = parseScenario(source, varsOf(args));
  } catch (e) {
    throw new UsageError(`cannot read scenario ${file}: ${e.message}`);
  }
  if (!scenario.name && file !== "-") scenario.name = path.basename(file).replace(/\.json$/i, "");
  if (args.no_map) scenario.options = { ...(scenario.options || {}), map: "none" };
  const flags = sessionFlags(args);
  if (args.save_workflow !== undefined) {
    if (args.save_workflow === true) throw new UsageError("--save-workflow needs a name");
    require("./workflows").cleanName(args.save_workflow);
  }
  let lightResult;
  if (args.light_result) {
    // stage 2 of bin/emet-safe: the light attempt was made by a restricted process; its report is data only
    try {
      lightResult = JSON.parse(fs.readFileSync(args.light_result, "utf8"));
      if (!lightResult || typeof lightResult !== "object" || !lightResult.engine || !Array.isArray(lightResult.steps)) throw new Error("not an emet result");
      delete lightResult.engine.deferred;
    } catch (e) {
      throw new UsageError(`cannot read --light-result ${args.light_result}: ${e.message}`);
    }
  }
  // the scenario as it was written, for --save-workflow: its {{PLACEHOLDERS}} must stay placeholders
  let written = null;
  if (args.save_workflow !== undefined) {
    try {
      written = JSON.parse(source);
      if (Array.isArray(written)) written = { steps: written };
      else if (typeof written === "string") written = { url: written };
    } catch {
      written = scenario;
    }
  }
  const result = await runScenario(scenario, {
    ...flags,
    ...(written ? { output: undefined } : {}),
    engine: lightResult ? "auto" : args.engine,
    chromePath: args.chrome,
    keepHtml: Boolean(args.keep_html),
    confirmFailures: args.confirm_failures,
    headless: !args.headful,
    deferChromium: Boolean(args.defer_chromium),
    lightResult,
  });
  result.timing.process_ms = Math.round(performance.now()); // everything since this process started, Node boot included
  if (args.defer_chromium && result.engine && result.engine.deferred) {
    // stage 1 of bin/emet-safe: hand the light result over and ask for the browser stage (exit code 75)
    if (!args.handoff) throw new UsageError("--defer-chromium needs --handoff FILE");
    fs.writeFileSync(args.handoff, stringifyPageData(result));
    return 75;
  }
  let shown = result;
  if (written) {
    // keep the scenario as a workflow when the run succeeded; the run's own outcome is reported either way
    if (result.success) {
      try {
        const saved = require("./workflows").save(args.save_workflow, written, { result, overwrite: Boolean(args.overwrite) }, args.dir === true ? undefined : args.dir);
        result.workflow_saved = { name: saved.workflow.name, file: saved.file, variables: saved.workflow.variables, ...(saved.workflow.secrets_removed ? { secrets_removed: saved.workflow.secrets_removed } : {}) };
      } catch (e) {
        result.workflow_saved = { saved: false, reason: e.message };
      }
    } else result.workflow_saved = { saved: false, reason: "the run did not succeed" };
    if (flags.output === "diff") {
      shown = require("./diff").compactResult(result);
      shown.workflow_saved = result.workflow_saved;
    }
  }
  const text = stringifyPageData(shown, args.compact ? undefined : 2);
  if (args.out) fs.writeFileSync(args.out, text + "\n");
  process.stdout.write(text + "\n");
  return result.success ? 0 : 1;
}

async function cmdCheck(args) {
  const url = args._[1];
  if (!url || args._.length !== 2 || !args.html) throw new UsageError("check requires one URL and --html FILE (or - for stdin)");
  const parsed = URL.parse(url);
  if (!parsed || !/^https?:\/\//i.test(url) || !/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) {
    throw new UsageError("check requires an HTTP(S) URL without credentials");
  }
  const client = require("./cloud").createCloudClient();
  if (!client.enabled) {
    process.stdout.write("null\n");
    return 0;
  }
  let html;
  try {
    const chunks = [];
    let size = 0;
    const input = args.html === "-" ? process.stdin : fs.createReadStream(args.html);
    for await (const chunk of input) {
      size += chunk.byteLength;
      if (size > 1024 * 1024) throw new Error("HTML exceeds 1 MiB");
      chunks.push(chunk);
    }
    html = Buffer.concat(chunks).toString("utf8");
  } catch (e) {
    throw new UsageError("cannot read --html input: " + e.message);
  }
  if (!html.trim()) throw new UsageError("--html input is empty");
  const result = await client.check({ url, html, task: args.task });
  process.stdout.write(stringifyPageData(result, args.compact ? undefined : 2) + "\n");
  return result && result.decision !== "ALLOW" ? 1 : 0;
}

async function cmdOpen(args) {
  const { runScenario } = require("./runner");
  let url = args._[1];
  if (!url) throw new UsageError("open needs a URL");
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = "https://" + url;
  const scenario = { name: "open", url, options: { map: args.interactive ? "interactive" : "full", javascript: !args.no_js } };
  if (args.text) scenario.extract = { text: { css: "body", optional: true } };
  const result = await runScenario(scenario, { ...sessionFlags(args), engine: args.engine, chromePath: args.chrome, headless: !args.headful, keepHtml: Boolean(args.html) });
  if (args.json) process.stdout.write(stringifyPageData(result, 2) + "\n");
  else if (args.html) process.stdout.write(((result.page && result.page.html) || "") + "\n");
  else if (args.text) process.stdout.write((result.result?.text ?? "") + "\n");
  else {
    const p = result.page || {};
    const head = `${p.title || "(no title)"}\n${p.url || url}\nstate: ${p.state ? p.state.kind : "no page"}${p.state && p.state.detail ? " — " + p.state.detail : ""} | engine: ${result.engine.used} | ${result.timing.total_ms}ms` + (p.size ? ` | map ≈${p.size.map_tokens_est} tokens vs HTML ≈${p.size.html_tokens_est}` : "");
    process.stdout.write(require("./page-data").framePageData({ header: head, map: p.map || "" }) + "\n");
    if (!result.success && result.failure) process.stderr.write(`\nFAILED: ${result.failure.code}: ${result.failure.message}\n`);
  }
  return result.success ? 0 : 1;
}

async function cmdDoctor(args) {
  const { findChromium } = require("./chromium/find");
  const lines = [];
  const [maj, min, patch] = process.versions.node.split(".").map(Number);
  const nodeOk = (maj === 22 && (min > 22 || (min === 22 && patch >= 2))) || (maj === 24 && min >= 15) || maj >= 26;
  lines.push(`${nodeOk ? "ok " : "BAD"}  Node.js ${process.versions.node}${nodeOk ? "" : "  (need 22.22.2+, 24.15+ or 26+)"}`);
  lines.push(`${typeof vm.SourceTextModule === "function" ? "ok " : "BAD"}  ES modules in pages (node:vm modules)`);
  let jsdomV = "missing";
  try {
    jsdomV = require("jsdom/package.json").version;
  } catch {
    /* missing */
  }
  lines.push(`${jsdomV === "missing" ? "BAD" : "ok "}  jsdom ${jsdomV}`);
  const chrome = findChromium(args.chrome);
  lines.push(`${chrome ? "ok " : "-- "}  Chromium for fallback: ${chrome || "not found (light engine only; set EMET_CHROME to enable)"}`);
  lines.push(`${process.permission ? "ok " : "-- "}  running under the Node permission model: ${process.permission ? "yes" : "no (use bin/emet-safe for restricted mode)"}`);
  process.stdout.write(lines.join("\n") + "\n");
  return nodeOk && jsdomV !== "missing" ? 0 : 1;
}

class UsageError extends Error {}

function enableCompileCache() {
  // Reuse compiled modules for subsequent CLI launches.
  if (process.env.EMET_NO_COMPILE_CACHE) return;
  try {
    const mod = require("node:module");
    if (typeof mod.enableCompileCache === "function") mod.enableCompileCache(process.env.EMET_COMPILE_CACHE || path.join(require("node:os").tmpdir(), "emet-compile-cache-" + (typeof process.getuid === "function" ? process.getuid() : "u")));
  } catch {
    /* read-only tmp or permission model: run without the cache */
  }
}

async function main(argv) {
  if (argv[0] === "setup") {
    process.exitCode = await require("./agent/setup").main(argv.slice(1));
    return;
  }
  if (argv[0] === "cloud") {
    process.exitCode = await require("./cloud-cli").main(argv.slice(1));
    return;
  }
  const args = parseArgs(argv);
  const cmd = args._[0];
  if (args.version) {
    process.stdout.write(require("../package.json").version + "\n");
    return;
  }
  if (!cmd || (args.help && cmd !== "mcp") || cmd === "help") {
    process.stdout.write(HELP + "\n");
    return;
  }
  // Browser commands have no use for the service credential. Keep it out
  // of page processes, scenario interpolation and child browsers.
  // MCP copies the key into a closure, then deletes it from the environment.
  if (cmd !== "check" && cmd !== "mcp") {
    delete process.env.EMET_CLOUD_API_KEY;
    reexecWithModules(argv);
  } else if (cmd === "mcp") {
    reexecWithModules(argv);
  }
  enableCompileCache();
  // Cut the one-line route from page code to the host realm (see src/light/harden.js). EMET_NO_HARDEN=1 skips it.
  if (!process.env.EMET_NO_HARDEN) require("./light/harden").harden();
  // A page script must never take the process down.
  process.on("unhandledRejection", () => {});
  process.on("uncaughtException", (e) => {
    if (process.env.EMET_DEBUG) process.stderr.write("[emet] uncaught: " + ((e && e.stack) || e) + "\n");
  });
  let code = 0;
  try {
    validateOptions(cmd, args);
    if (cmd === "run") code = await cmdRun(args);
    else if (cmd === "workflow" || cmd === "workflows") code = await cmdWorkflow(args);
    else if (cmd === "check") code = await cmdCheck(args);
    else if (cmd === "open") code = await cmdOpen(args);
    else if (cmd === "doctor") code = await cmdDoctor(args);
    else if (cmd === "mcp") code = await require("./agent/mcp").main(argv.slice(1));
    else if (cmd === "serve") code = await require("./serve").serve({ ...args, defaults: sessionFlags(args) });
    else throw new UsageError(`unknown command: ${cmd}`);
  } catch (e) {
    if (e instanceof UsageError || (e && e.usage)) {
      process.stderr.write("emet: " + e.message + "\n\n" + HELP + "\n");
      code = 2;
    } else {
      if (cmd === "check") process.stderr.write("emet: check failed: " + e.message + "\n");
      else process.stderr.write("emet: internal error: " + ((e && e.stack) || e) + "\n");
      code = 3;
    }
  }
  process.exitCode = code;
  // Do not let stray handles (keep-alive sockets, page timers) hold the process open.
  // Drain large JSON maps on asynchronous pipes before forcing the CLI to exit.
  process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
}

module.exports = { main };
