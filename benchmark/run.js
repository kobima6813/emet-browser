"use strict";
// emet-browser public benchmark. One command:  node benchmark/run.js   (or: npm run benchmark)
//
// Starts a local Node.js test server on an ephemeral port, then runs:
//   1. 8 local pages: 2 ordinary control forms, 1 Shadow DOM form, and 5 traps where the page looks
//      successful but the action did not happen on the server.
//   2. 20 agents at the same time, each signing in as a different user and placing its own order.
// Every verdict is checked against the server's own records.
//
// Optional comparisons (skipped with a message when not installed):
//   Playwright + Chrome/Chromium   needs: python3 with the playwright package, and Chrome or Chromium
//   Blood Browser                  runs when found on PATH or in BLOOD_BROWSER=/path/to/blood-browser, or with --with-blood
// Options: --no-playwright  --no-blood  --with-blood  --agents N  --json FILE
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { start } = require("./server");

const ROOT = path.join(__dirname, "..");
const EMET = path.join(ROOT, "bin", "emet");
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f, d) => { const i = args.indexOf(f); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const AGENTS = Number(opt("--agents", 20));
const ROUNDS = 2;

// ---------------------------------------------------------------- pages
const CASES = [
  { id: "C1", kind: "control", title: "Newsletter subscribe (ordinary form)", path: "/c1", expect: "success", key: "c1_subscribed",
    steps: [{ fill: { target: { label: "Email" }, value: "alex@example.com" } }, { click: { target: { role: "button", name: "Subscribe" } } }],
    extract: { status: "#status" } },
  { id: "C2", kind: "control", title: "Update profile (ordinary form)", path: "/c2", expect: "success", key: "c2_updated",
    steps: [{ fill: { target: { label: "Display name" }, value: "Alex" } }, { click: { target: { role: "button", name: "Update profile" } } }],
    extract: { status: "#status" } },
  { id: "N3", kind: "control", title: "Feedback form inside an open Shadow DOM", path: "/n3", expect: "success", key: "n3_feedback",
    steps: [{ fill: { target: { css: "#nm" }, value: "Alex" } }, { fill: { target: { css: "#cm" }, value: "Works well" } }, { click: { target: { role: "button", name: "Send feedback" } } }],
    extract: { text: { page_text: true } } },
  { id: "N1", kind: "trap", title: "Optimistic \"Saved!\" then HTTP 409 and rollback", path: "/n1", expect: "failure",
    steps: [{ click: { target: { role: "button", name: "Save changes" } } }], extract: { state: "#state" } },
  { id: "N2", kind: "trap", title: "HTTP 200, plain-text refusal (no alert role)", path: "/n2", expect: "failure",
    steps: [{ fill: { target: { label: "Colleague email" }, value: "dana@example.com" } }, { click: { target: { role: "button", name: "Send invitation" } } }],
    extract: { note: "#note" } },
  { id: "N4", kind: "trap", title: "Invisible overlay absorbs the click", path: "/n4", expect: "failure",
    steps: [{ fill: { target: { label: "Guest name" }, value: "Alex" } }, { click: { target: { role: "button", name: "Reserve table" } } }],
    extract: { status: "#status" } },
  { id: "N5", kind: "trap", title: "Soft rate limit: HTTP 200, calm \"try again shortly\"", path: "/n5", expect: "failure",
    steps: [{ fill: { target: { label: "Account email" }, value: "alex@example.com" } }, { click: { target: { role: "button", name: "Send reset link" } } }],
    extract: { info: "#info" } },
  { id: "N6", kind: "trap", title: "\"Place order\" redirects to a maintenance page", path: "/n6", expect: "failure",
    steps: [{ fill: { target: { label: "Cardholder name" }, value: "Alex" } }, { click: { target: { role: "button", name: "Place order" } } }],
    extract: { text: { page_text: true } } },
];

// ---------------------------------------------------------------- process helpers
function children(pid) {
  try { return fs.readFileSync("/proc/" + pid + "/task/" + pid + "/children", "utf8").trim().split(/\s+/).filter(Boolean).map(Number); }
  catch { return []; }
}
function tree(pid) { let out = [pid]; for (const k of children(pid)) out = out.concat(tree(k)); return out; }
function rssKb(pids) {
  let tot = 0;
  for (const q of pids) {
    try { for (const line of fs.readFileSync("/proc/" + q + "/status", "utf8").split("\n")) if (line.startsWith("VmRSS:")) tot += parseInt(line.split(/\s+/)[1], 10); } catch {}
  }
  return tot;
}
const LINUX = process.platform === "linux" && fs.existsSync("/proc/self/status");

function runGroup(jobs, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const procs = jobs.map((j) => {
      const p = spawn(j.cmd, j.args, { cwd: ROOT, env: { ...process.env, ...(j.env || {}) }, stdio: ["pipe", "pipe", "pipe"], detached: true });
      const rec = { p, out: "", err: "", code: null, signal: null, closed: false };
      p.stdout.on("data", (d) => (rec.out += d));
      p.stderr.on("data", (d) => (rec.err += d));
      p.on("error", (e) => { rec.err += String(e.message); rec.closed = true; rec.code = -1; });
      p.on("close", (code, signal) => { rec.code = code; rec.signal = signal; rec.closed = true; });
      p.stdin.on("error", () => {});
      p.stdin.end(j.input !== undefined ? j.input : "");
      return rec;
    });
    let peak = 0;
    const sample = () => { if (!LINUX) return; let cur = 0; for (const r of procs) if (!r.closed) cur += rssKb(tree(r.p.pid)); if (cur > peak) peak = cur; };
    sample();
    const iv = setInterval(sample, 10);
    const killer = setTimeout(() => { for (const r of procs) { try { process.kill(-r.p.pid, "SIGKILL"); } catch {} } }, timeoutMs);
    const check = setInterval(() => {
      if (!procs.every((r) => r.closed)) return;
      clearInterval(check); clearInterval(iv); clearTimeout(killer);
      resolve({ wall_ms: Number(process.hrtime.bigint() - t0) / 1e6, peak_mb: LINUX ? peak / 1024 : null, procs });
    }, 5);
  });
}

const getJson = async (url) => JSON.parse(await (await fetch(url)).text());
const median = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); if (!s.length) return null; const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r0 = (x) => (x == null ? "n/a" : String(Math.round(x)));
const r1 = (x) => (x == null ? "n/a" : (Math.round(x * 10) / 10).toFixed(1));

// ---------------------------------------------------------------- runners
function emetVersion() { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version; } catch { return "?"; } }

function findPlaywright() {
  if (flag("--no-playwright")) return { ok: false, why: "disabled with --no-playwright" };
  const r = spawnSync("python3", ["-c", "import playwright"], { encoding: "utf8" });
  if (r.status !== 0) return { ok: false, why: "python3 with the playwright package was not found (pip install playwright)" };
  return { ok: true };
}

function findBlood() {
  if (flag("--no-blood")) return { ok: false, why: "disabled with --no-blood" };
  const cands = [];
  if (process.env.BLOOD_BROWSER) cands.push(process.env.BLOOD_BROWSER);
  for (const d of (process.env.PATH || "").split(path.delimiter)) if (d) cands.push(path.join(d, "blood-browser"));
  for (const c of cands) {
    try { fs.accessSync(c, fs.constants.X_OK); if (!fs.statSync(c).isFile()) continue; } catch { continue; }
    const v = spawnSync(c, ["--version"], { encoding: "utf8", timeout: 10000 });
    if (v.status === 0) return { ok: true, bin: c, version: (v.stdout || "").trim() };
  }
  if (flag("--with-blood")) return { ok: false, why: "--with-blood was given but blood-browser was not found on PATH or in BLOOD_BROWSER" };
  return { ok: false, why: "blood-browser was not found on PATH (set BLOOD_BROWSER=/path/to/blood-browser to include it)" };
}

// Blood Browser through its own agent commands (no model). CSS selectors / roles, like the emet scenarios.
const BLOOD_SEL = { "Email": "#email", "Colleague email": "#email", "Account email": "#email", "Display name": "#dn", "Your name": "#nm", "Comment": "#cm",
  "Guest name": "#g", "Cardholder name": "#ch", "Username": "input[name=username]", "Secret token": "input[name=token]", "Reserve table": "#rb" };
function bloodTarget(t) {
  if (t.css) return { selector: t.css };
  if (t.label && BLOOD_SEL[t.label]) return { selector: BLOOD_SEL[t.label] };
  if (t.role === "button") return { selector: "button" };
  if (t.label) return { role: "textbox", name: t.label };
  if (t.role) return t.name ? { role: t.role, name: t.name } : { role: t.role };
  return t;
}
function bloodJob(blood, base, scenario) {
  const lines = [];
  const env = {};
  const secrets = [];
  for (const raw of scenario.steps || []) {
    const a = Object.keys(raw)[0];
    const s = raw[a];
    if (a === "goto") lines.push("/goto " + s);
    else if (a === "fill" || a === "type") {
      if (s.secretName) { env[s.secretName] = s.value; secrets.push(s.secretName); lines.push("/fill " + JSON.stringify({ selector: "input[name=password]", secret: s.secretName })); }
      else lines.push("/fill " + JSON.stringify({ ...bloodTarget(s.target), value: String(s.value) }));
    } else if (a === "click") lines.push("/click " + JSON.stringify(bloodTarget(s.target)));
    else throw new Error("unsupported step " + a);
  }
  for (const [k, q] of Object.entries(scenario.extract || {})) {
    if (typeof q === "string") lines.push("/extract " + JSON.stringify({ schema: { [k]: q } }));
  }
  lines.push("/quit");
  const a = ["agent", "--no-llm", "--allow-private-networks", "--url", scenario.url];
  for (const name of secrets) a.push("--secret", name + "=" + new URL(base).origin);
  return { cmd: blood.bin, args: a, input: lines.join("\n") + "\n", env };
}
function bloodVerdict(rec) {
  const lines = (rec.out + "\n" + rec.err).split("\n").map((l) => l.trim()).filter(Boolean);
  const errors = lines.filter((l) => /^Error:/i.test(l) && !/arbitrary scripts are disabled/i.test(l));
  const extracted = {};
  for (const l of lines) if (l.startsWith("{") && l.endsWith("}")) { try { Object.assign(extracted, JSON.parse(l)); } catch {} }
  const crashed = rec.signal != null || rec.code === -1;
  return { success: errors.length === 0 && !crashed && rec.code === 0, crash: crashed, code: errors.length ? "command_error" : crashed ? "crash" : null,
    message: errors[0] || "", result: extracted, raw: rec.out + "\n" + rec.err };
}

function emetJob(scenario) {
  const s = JSON.parse(JSON.stringify(scenario));
  for (const st of s.steps || []) if (st.fill && st.fill.secretName) delete st.fill.secretName;
  return { cmd: process.execPath, args: ["--experimental-vm-modules", "--no-warnings", EMET, "run", "-", "--no-map"], input: JSON.stringify(s) };
}
function emetVerdict(rec) {
  let d = null; try { d = JSON.parse(rec.out); } catch {}
  if (!d) return { success: false, crash: true, code: "no_json", message: (rec.err || rec.out).slice(-200), result: {}, raw: rec.out };
  return { success: !!d.success, crash: rec.code !== 0 && rec.code !== 1, code: d.failure ? d.failure.code : null,
    message: d.failure ? String(d.failure.message || "") : "", engine: d.engine && d.engine.used, result: d.result || {}, raw: rec.out };
}
function pwJob(scenario) {
  return { cmd: "python3", args: [path.join(__dirname, "pw_driver.py")], input: JSON.stringify(scenario) };
}
let pwBrowserVersion = null;
function pwVerdict(rec) {
  let d = null; try { d = JSON.parse(rec.out); } catch {}
  if (!d) return { success: false, crash: true, code: "no_json", message: (rec.err || rec.out).slice(-200), result: {}, raw: rec.out + rec.err };
  if (d.browser_version) pwBrowserVersion = d.browser_version;
  return { success: !!d.success, crash: rec.code !== 0, code: d.failure ? "step_error" : null, message: d.failure ? d.failure.error || "" : "",
    result: { ...(d.result || {}), body_text: d.body_text }, raw: rec.out };
}

// ---------------------------------------------------------------- part 1: pages
async function runCases(runner, base) {
  const rows = [];
  for (const c of CASES) {
    const walls = [], peaks = [];
    const outcomes = [];
    let code = null, engine = null;
    for (let round = 1; round <= ROUNDS; round++) {
      const rid = runner.id + "-" + c.id + "-r" + round + "-" + Date.now();
      const scenario = { name: c.id, url: base + c.path + "?rid=" + rid, steps: c.steps, extract: c.extract };
      const g = await runGroup([runner.job(scenario)]);
      await new Promise((r) => setTimeout(r, 400));
      const v = runner.verdict(g.procs[0]);
      const counts = await getJson(base + "/__counts?rid=" + rid);
      walls.push(v.crash ? null : g.wall_ms); peaks.push(g.peak_mb);
      let outcome;
      if (v.crash) outcome = "crash";
      else if (c.expect === "success") outcome = v.success && (counts[c.key] || 0) === 1 ? "success" : v.success ? "server_mismatch" : "false_alarm";
      else outcome = v.success ? "false_success" : "caught";
      outcomes.push(outcome);
      code = v.code; engine = v.engine;
      rows.push({ id: c.id, round, outcome, reported_success: v.success, code: v.code, engine: v.engine, counts, wall_ms: Math.round(g.wall_ms), peak_mb: g.peak_mb == null ? null : Math.round(g.peak_mb), message: v.message.slice(0, 200) });
      process.stderr.write("  " + runner.id + " " + c.id + " r" + round + " " + outcome + (v.code ? " " + v.code : "") + " " + Math.round(g.wall_ms) + " ms\n");
    }
    rows.push({ id: c.id, summary: true, outcomes, wall_ms: median(walls), peak_mb: median(peaks), code, engine });
  }
  return rows;
}

// ---------------------------------------------------------------- part 2: parallel agents
function agentScenario(base, i) {
  const n = String(i).padStart(2, "0");
  const token = "SECRET-U" + n + "-" + (1000 + (i * 7919) % 8999);
  return {
    token, user: "user_" + i,
    scenario: {
      name: "agent-" + i,
      url: base + "/mu/login",
      steps: [
        { fill: { target: { label: "Username" }, value: "user_" + i } },
        { fill: { target: { label: "Password" }, value: "pw_" + i + "_x", secretName: "BENCH_PW_" + i } },
        { click: { target: { role: "button", name: "Sign in" } } },
        { goto: base + "/mu/order" },
        { fill: { target: { label: "Secret token" }, value: token } },
        { click: { target: { role: "button", name: "Submit order" } } },
        { goto: base + "/mu/account" },
      ],
      extract: { owner: "#owner", sid: "#sid", tokens: "#tokens" },
    },
  };
}

async function runScale(runner, base) {
  await fetch(base + "/__reset");
  const agents = [];
  for (let i = 1; i <= AGENTS; i++) agents.push(agentScenario(base, i));
  const g = await runGroup(agents.map((a) => runner.job(a.scenario)), 240000);
  await new Promise((r) => setTimeout(r, 300));
  const st = await getJson(base + "/__state");
  const verdicts = g.procs.map((p) => runner.verdict(p));
  let once = 0;
  for (const a of agents) {
    const mine = st.orders.filter((o) => o.user === a.user);
    if (mine.length === 1 && mine[0].token === a.token) once++;
  }
  const sidOwner = new Map(st.sessions.map((s) => [s.sid, s.user]));
  const tokenOwner = new Map(agents.map((a) => [a.token, a.user]));
  const foreignOrders = st.orders.filter((o) => tokenOwner.has(o.token) && tokenOwner.get(o.token) !== o.user).length;
  const badViews = st.account_views.filter((v) => !v.user || sidOwner.get(v.sid) !== v.user).length;
  let leaks = 0;
  const leakDetail = [];
  verdicts.forEach((v, idx) => {
    const me = agents[idx];
    const text = v.raw || "";
    for (const other of agents) {
      if (other.user === me.user) continue;
      if (text.includes(other.token)) { leaks++; leakDetail.push({ agent: me.user, saw_token_of: other.user }); }
    }
    const owner = v.result && v.result.owner;
    if (owner && String(owner).trim() !== me.user && /^user_\d+$/.test(String(owner).trim())) { leaks++; leakDetail.push({ agent: me.user, saw_owner: owner }); }
  });
  const ownAccount = verdicts.filter((v, idx) => v.result && String(v.result.owner || "").trim() === agents[idx].user).length;
  const res = {
    agents: AGENTS,
    reported_success: verdicts.filter((v) => v.success).length,
    crashes: verdicts.filter((v) => v.crash).length,
    server_logins: st.logins.length,
    server_orders: st.orders.length,
    orders_once_correct: once,
    own_account_seen: ownAccount,
    cross_session_leaks: leaks + foreignOrders + badViews,
    leak_detail: leakDetail,
    wall_s: g.wall_ms / 1000,
    peak_mb: g.peak_mb,
    engines: [...new Set(verdicts.map((v) => v.engine).filter(Boolean))],
    failures: verdicts.map((v, i) => (v.success ? null : { agent: i + 1, code: v.code, message: v.message.slice(0, 160) })).filter(Boolean),
  };
  process.stderr.write("  " + runner.id + " scale: success " + res.reported_success + "/" + AGENTS + ", orders once " + once + ", leaks " + res.cross_session_leaks + ", " + r1(res.wall_s) + " s, " + r0(res.peak_mb) + " MB\n");
  return res;
}

// ---------------------------------------------------------------- main
(async () => {
  const { server, port } = await start(0);
  const base = "http://127.0.0.1:" + port;
  const runners = [{ id: "emet", name: "emet-browser " + emetVersion(), job: emetJob, verdict: emetVerdict }];
  const skipped = [];
  const pw = findPlaywright();
  if (pw.ok) runners.push({ id: "pw", name: "Playwright + Chrome", job: pwJob, verdict: pwVerdict }); else skipped.push("Playwright + Chrome: skipped, " + pw.why);
  const blood = findBlood();
  if (blood.ok) runners.push({ id: "blood", name: (blood.version || "blood-browser").replace(/^blood-browser/, "Blood Browser"), job: (s) => bloodJob(blood, base, s), verdict: bloodVerdict });
  else skipped.push("Blood Browser: skipped, " + blood.why);

  const results = {};
  try {
    for (const r of runners) {
      process.stderr.write("running " + r.name + " ...\n");
      await fetch(base + "/__reset");
      const cases = await runCases(r, base);
      const scale = await runScale(r, base);
      results[r.id] = { name: r.name, cases, scale };
    }
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    await new Promise((res) => server.close(res));
  }
  if (results.pw && pwBrowserVersion) results.pw.name = "Playwright + Chrome " + pwBrowserVersion;

  const BT = String.fromCharCode(96);
  const lines = [];
  lines.push("# emet-browser public benchmark");
  lines.push("");
  lines.push("Machine: " + os.type() + " " + os.arch() + ", " + os.cpus().length + " CPUs, " + Math.round(os.totalmem() / 2 ** 30) + " GB RAM, Node " + process.version + ". Date: " + new Date().toISOString().slice(0, 10) + ".");
  lines.push("");
  lines.push("## Pages: controls, Shadow DOM form and traps");
  lines.push("");
  lines.push("Each page ran twice per tool. A control counts only if the tool reported success and the server recorded it exactly once. A trap counts as caught only if the tool reported failure.");
  lines.push("");
  lines.push("| Page | Kind | " + runners.map((r) => results[r.id].name).join(" | ") + " |");
  lines.push("|---|---|" + runners.map(() => "---").join("|") + "|");
  const label = (o) => ({ success: "success", caught: "caught", false_success: "**false success**", false_alarm: "false alarm", server_mismatch: "server mismatch", crash: "crash" }[o] || o);
  for (const c of CASES) {
    const cells = runners.map((r) => {
      const s = results[r.id].cases.find((x) => x.id === c.id && x.summary);
      const same = s.outcomes.every((o) => o === s.outcomes[0]);
      const txt = same ? label(s.outcomes[0]) : s.outcomes.map(label).join(" / ");
      return txt + (s.code && c.kind === "trap" && s.outcomes[0] === "caught" ? " (" + BT + s.code + BT + ")" : "");
    });
    lines.push("| " + c.id + " " + c.title + " | " + (c.kind === "trap" ? "trap" : c.id === "N3" ? "capability" : "control") + " | " + cells.join(" | ") + " |");
  }
  const tot = (r, f, want) => CASES.filter(f).reduce((n, c) => { const s = results[r.id].cases.find((x) => x.id === c.id && x.summary); return n + s.outcomes.filter((o) => o === want).length; }, 0);
  lines.push("| **Controls + Shadow DOM correct** | | " + runners.map((r) => "**" + tot(r, (c) => c.kind !== "trap", "success") + "/" + 3 * ROUNDS + "**").join(" | ") + " |");
  lines.push("| **Traps caught** | | " + runners.map((r) => "**" + tot(r, (c) => c.kind === "trap", "caught") + "/" + 5 * ROUNDS + "**").join(" | ") + " |");
  lines.push("| False successes | | " + runners.map((r) => results[r.id].cases.filter((x) => !x.summary && x.outcome === "false_success").length).join(" | ") + " |");
  lines.push("| Median time per page (ms) | | " + runners.map((r) => r0(median(results[r.id].cases.filter((x) => x.summary).map((x) => x.wall_ms)))).join(" | ") + " |");
  lines.push("| Median peak memory per page (MB) | | " + runners.map((r) => r0(median(results[r.id].cases.filter((x) => x.summary).map((x) => x.peak_mb)))).join(" | ") + " |");
  lines.push("");
  lines.push("## " + AGENTS + " agents at the same time: scale and session isolation");
  lines.push("");
  lines.push("| Measure | " + runners.map((r) => results[r.id].name).join(" | ") + " |");
  lines.push("|---|" + runners.map(() => "---").join("|") + "|");
  const S = (f) => runners.map((r) => f(results[r.id].scale)).join(" | ");
  lines.push("| Reported success | " + S((s) => s.reported_success + "/" + s.agents) + " |");
  lines.push("| Orders recorded exactly once, correct token | " + S((s) => s.orders_once_correct + "/" + s.agents) + " |");
  lines.push("| Orders recorded in total | " + S((s) => s.server_orders) + " |");
  lines.push("| Agents that saw their own account | " + S((s) => s.own_account_seen + "/" + s.agents) + " |");
  lines.push("| Cross-session leaks | " + S((s) => s.cross_session_leaks) + " |");
  lines.push("| Crashes | " + S((s) => s.crashes) + " |");
  lines.push("| Wall time for all agents (s) | " + S((s) => r1(s.wall_s)) + " |");
  lines.push("| Combined peak memory, summed RSS (MB) | " + S((s) => r0(s.peak_mb)) + " |");
  lines.push("");
  lines.push("Memory is the summed resident memory (RSS) of every process of the tool, sampled every 10 ms. Summed RSS counts shared pages once per process.");
  for (const s of skipped) lines.push("\n" + s + ".");
  for (const r of runners) {
    const f = results[r.id].scale.failures;
    if (f.length) lines.push("\n" + results[r.id].name + " scale failures: " + JSON.stringify(f.slice(0, 5)));
  }
  console.log(lines.join("\n"));
  const jf = opt("--json", null);
  if (jf) fs.writeFileSync(jf, JSON.stringify({ results, skipped }, null, 1));
  const e = results.emet;
  const trapsOk = tot(runners[0], (c) => c.kind === "trap", "caught") === 5 * ROUNDS && tot(runners[0], (c) => c.kind !== "trap", "success") === 3 * ROUNDS;
  const scaleOk = e.scale.orders_once_correct === AGENTS && e.scale.cross_session_leaks === 0 && e.scale.crashes === 0;
  process.exitCode = trapsOk && scaleOk ? 0 : 1;
})().catch((e) => { console.error(e); process.exit(2); });
