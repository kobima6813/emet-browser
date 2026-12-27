"use strict";
/*
 * emet — command line.
 *   emet run <scenario.json|-> [--engine auto|light|chromium] [--out FILE] [--compact] [--no-map]
 *   emet open <url> [--map|--text|--html|--json] [--engine …]
 *   emet serve                      JSON-lines session on stdin/stdout (one page session for an agent)
 *   emet doctor                     environment check
 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function reexecWithModules(argv) {
  // ES modules in pages need node:vm modules, which sit behind a flag. Re-run ourselves with it when missing.
  if (typeof vm.SourceTextModule === "function" || process.env.EMET_NO_REEXEC) return false;
  const { spawnSync } = require("node:child_process");
  const r = spawnSync(process.execPath, ["--experimental-vm-modules", "--no-warnings", path.join(__dirname, "..", "bin", "emet"), ...argv], {
    stdio: "inherit",
    env: { ...process.env, EMET_NO_REEXEC: "1" },
  });
  process.exit(r.status === null ? 1 : r.status);
  return true;
}

function parseArgs(argv) {
  const out = { _: [] };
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
      else if (i + 1 < argv.length && !argv[i + 1].startsWith("--") && !BOOL.has(key)) val = argv[++i];
      else val = true;
      if (key === "var") out.var = (out.var || []).concat(val);
      else out[key] = val;
    } else out._.push(a);
  }
  return out;
}
const BOOL = new Set(["compact", "no_map", "map", "text", "html", "json", "help", "version", "keep_html", "pretty", "interactive", "no_js", "headful", "defer_chromium"]);

const HELP = `emet — a local, honest browser for AI agents

  emet run <scenario.json | ->      run a scenario, print the result JSON (exit 0 = success, 1 = failed)
       --engine auto|light|chromium   default: auto (light engine, Chromium only when it is needed and safe)
       --out FILE                     also write the JSON to FILE
       --compact                      single-line JSON
       --no-map                       leave the page map out of the output
       --var NAME=VALUE               fill {{NAME}} placeholders in the scenario (also read from the environment)
       --confirm-failures never|auto|always   double-check a light-engine failure in Chromium (default: auto)
       --keep-html                    include the rendered HTML in the output
  emet open <url>                   load one page and print its agent map
       --json | --text | --html       full JSON / plain page text / rendered HTML instead of the map
       --interactive                  only actionable elements
  emet serve                        keep one session open; JSON lines on stdin/stdout (see docs/SESSION.md)
  emet doctor                       check this machine (Node version, module support, Chromium)

  emet-safe <same commands>         the light engine with restrictions on the process that runs page scripts

Scenario and output formats: docs/SCENARIO.md      Security: docs/SECURITY.md`;

async function readInput(file) {
  if (file === "-" || file === undefined) {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    return Buffer.concat(chunks).toString("utf8");
  }
  return fs.readFileSync(file, "utf8");
}

async function cmdRun(args) {
  const { runScenario, parseScenario } = require("./runner");
  const file = args._[1];
  if (!file) throw new UsageError("run needs a scenario file (or - for stdin)");
  let scenario;
  try {
    const vars = {};
    for (const v of [].concat(args.var || [])) {
      const i = String(v).indexOf("=");
      if (i > 0) vars[String(v).slice(0, i)] = String(v).slice(i + 1);
    }
    scenario = parseScenario(await readInput(file), vars);
  } catch (e) {
    throw new UsageError(`cannot read scenario ${file}: ${e.message}`);
  }
  if (!scenario.name && file !== "-") scenario.name = path.basename(file).replace(/\.json$/i, "");
  if (args.no_map) scenario.options = { ...(scenario.options || {}), map: "none" };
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
  const result = await runScenario(scenario, {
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
    fs.writeFileSync(args.handoff, JSON.stringify(result));
    return 75;
  }
  const text = args.compact ? JSON.stringify(result) : JSON.stringify(result, null, 2);
  if (args.out) fs.writeFileSync(args.out, text + "\n");
  process.stdout.write(text + "\n");
  return result.success ? 0 : 1;
}

async function cmdOpen(args) {
  const { runScenario } = require("./runner");
  let url = args._[1];
  if (!url) throw new UsageError("open needs a URL");
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = "https://" + url;
  const scenario = { name: "open", url, options: { map: args.interactive ? "interactive" : "full", javascript: !args.no_js } };
  const result = await runScenario(scenario, { engine: args.engine, chromePath: args.chrome, keepHtml: Boolean(args.html) });
  if (args.json) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  else if (args.html) process.stdout.write(((result.page && result.page.html) || "") + "\n");
  else {
    const p = result.page || {};
    const head = `${p.title || "(no title)"}\n${p.url || url}\nstate: ${p.state ? p.state.kind : "no page"}${p.state && p.state.detail ? " — " + p.state.detail : ""} | engine: ${result.engine.used} | ${result.timing.total_ms}ms` + (p.size ? ` | map ≈${p.size.map_tokens_est} tokens vs HTML ≈${p.size.html_tokens_est}` : "");
    process.stdout.write(head + "\n\n" + (p.map || "") + "\n");
    if (!result.success && result.failure) process.stderr.write(`\nFAILED: ${result.failure.code}: ${result.failure.message}\n`);
  }
  return result.success ? 0 : 1;
}

async function cmdDoctor() {
  const { findChromium } = require("./chromium/find");
  const lines = [];
  const [maj, min] = process.versions.node.split(".").map(Number);
  const nodeOk = (maj === 22 && min >= 22) || (maj === 24 && min >= 15) || maj >= 26;
  lines.push(`${nodeOk ? "ok " : "BAD"}  Node.js ${process.versions.node}${nodeOk ? "" : "  (need 22.22+, 24.15+ or 26+)"}`);
  lines.push(`${typeof vm.SourceTextModule === "function" ? "ok " : "BAD"}  ES modules in pages (node:vm modules)`);
  let jsdomV = "missing";
  try {
    jsdomV = require("jsdom/package.json").version;
  } catch {
    /* missing */
  }
  lines.push(`${jsdomV === "missing" ? "BAD" : "ok "}  jsdom ${jsdomV}`);
  const chrome = findChromium();
  lines.push(`${chrome ? "ok " : "-- "}  Chromium for fallback: ${chrome || "not found (light engine only; set EMET_CHROME to enable)"}`);
  lines.push(`${process.permission ? "ok " : "-- "}  running under the Node permission model: ${process.permission ? "yes" : "no (use bin/emet-safe for restricted mode)"}`);
  process.stdout.write(lines.join("\n") + "\n");
  return nodeOk && jsdomV !== "missing" ? 0 : 1;
}

class UsageError extends Error {}

function enableCompileCache() {
  // V8 bytecode cache for our ~900 modules: cuts cold start by roughly a third after the first run.
  if (process.env.EMET_NO_COMPILE_CACHE) return;
  try {
    const mod = require("node:module");
    if (typeof mod.enableCompileCache === "function") mod.enableCompileCache(process.env.EMET_COMPILE_CACHE || path.join(require("node:os").tmpdir(), "emet-compile-cache-" + (typeof process.getuid === "function" ? process.getuid() : "u")));
  } catch {
    /* read-only tmp or permission model: run without the cache */
  }
}

async function main(argv) {
  enableCompileCache();
  const args = parseArgs(argv);
  const cmd = args._[0];
  if (args.version) {
    process.stdout.write(require("../package.json").version + "\n");
    return;
  }
  if (!cmd || args.help || cmd === "help") {
    process.stdout.write(HELP + "\n");
    return;
  }
  if (cmd !== "doctor" && reexecWithModules(argv)) return;
  // Cut the one-line route from page code to the host realm (see src/light/harden.js). EMET_NO_HARDEN=1 skips it.
  if (!process.env.EMET_NO_HARDEN) require("./light/harden").harden();
  // A page script must never take the process down.
  process.on("unhandledRejection", () => {});
  process.on("uncaughtException", (e) => {
    if (process.env.EMET_DEBUG) process.stderr.write("[emet] uncaught: " + ((e && e.stack) || e) + "\n");
  });
  let code = 0;
  try {
    if (cmd === "run") code = await cmdRun(args);
    else if (cmd === "open") code = await cmdOpen(args);
    else if (cmd === "doctor") code = await cmdDoctor();
    else if (cmd === "serve") code = await require("./serve").serve(args);
    else throw new UsageError(`unknown command: ${cmd}`);
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write("emet: " + e.message + "\n\n" + HELP + "\n");
      code = 2;
    } else {
      process.stderr.write("emet: internal error: " + ((e && e.stack) || e) + "\n");
      code = 3;
    }
  }
  process.exitCode = code;
  // Do not let stray handles (keep-alive sockets, page timers) hold the process open.
  setImmediate(() => process.exit(code));
}

module.exports = { main };
