"use strict";
/*
 * Warm-session benchmark: the browser (or emet process) is already running; every scenario gets fresh state.
 * This is how an agent that keeps a session open experiences each tool. Measured per scenario inside the
 * runner; memory is the peak PSS of the runner's whole process tree, sampled from outside every 40 ms.
 *
 *   bench/isolation/isolated.sh node bench/warm.js --tool emet-light|pw-chrome|pw-blood|pw-lightpanda
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf("--" + n); return i === -1 ? d : args[i + 1]; };
const tool = opt("tool", "emet-light");
const root = path.join(__dirname, "..");
const dir = path.join(root, "scenarios", opt("set", "dev"));
const outFile = path.join(__dirname, "results", "warm.json");

function tree(rootPid) {
  const children = new Map();
  for (const pid of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      if (!children.has(ppid)) children.set(ppid, []);
      children.get(ppid).push(Number(pid));
    } catch { /* ended */ }
  }
  const out = [];
  const stack = [rootPid];
  while (stack.length) { const p = stack.pop(); out.push(p); for (const c of children.get(p) || []) stack.push(c); }
  return out;
}
function pssKb(pids) {
  let kb = 0;
  for (const pid of pids) {
    try { const m = /^Pss:\s+(\d+) kB/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8")); if (m) kb += Number(m[1]); } catch { /* ended */ }
  }
  return kb;
}
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

(async () => {
  const repeats = Number(opt("repeat", 3));
  const server = spawn(process.execPath, [path.join(root, "fixtures", "server.js"), "0"], { stdio: ["ignore", "pipe", "inherit"] });
  const BASE = await new Promise((resolve) => server.stdout.on("data", (d) => { const m = /FIXTURES_URL=(\S+)/.exec(String(d)); if (m) resolve(m[1]); }));
  const tmp = path.join(fs.mkdtempSync("/tmp/emet-warm-"), "out.json");
  const argv = tool.startsWith("emet-")
    ? ["--experimental-vm-modules", "--no-warnings", path.join(__dirname, "warm-emet.js"), dir, BASE, tmp, tool.slice(5)]
    : [path.join(__dirname, "baselines", "pw-run.js"), "--tool", tool.slice(3), "--warm-dir", dir, "--base", BASE, "--out", tmp];
  let rounds = [];
  if (args.includes("--append")) {
    try { rounds = JSON.parse(fs.readFileSync(outFile, "utf8"))[tool].rounds || []; } catch { rounds = []; }
  }
  let last = null;
  for (let k = 0; k < repeats; k++) {
    const child = spawn(process.execPath, argv, { stdio: ["ignore", "inherit", "inherit"], cwd: root });
    let peak = 0;
    const timer = setInterval(() => { const kb = pssKb(tree(child.pid)); if (kb > peak) peak = kb; }, 40);
    await new Promise((resolve) => child.on("exit", resolve));
    clearInterval(timer);
    const r = JSON.parse(fs.readFileSync(tmp, "utf8"));
    const tasks = r.runs.filter((x) => x.expect_success), traps = r.runs.filter((x) => !x.expect_success);
    last = { r, tasks, traps };
    rounds.push({
      startup_ms: r.startup_ms, tasks_ok: tasks.filter((x) => x.success).length, false_ok: traps.filter((x) => x.success).length,
      median_ms_tasks: median(tasks.filter((x) => x.success).map((x) => x.ms)), median_ms_all: median(r.runs.map((x) => x.ms)),
      sum_ms_tasks_ok: tasks.filter((x) => x.success).reduce((a, x) => a + x.ms, 0), peak_pss_mb: +(peak / 1024).toFixed(1),
    });
  }
  server.kill();
  const { r, tasks, traps } = last;
  const entry = {
    tool, isolation: r.isolation, scenarios: r.runs.length, repeats: rounds.length,
    tasks: tasks.length, tasks_ok: Math.min(...rounds.map((x) => x.tasks_ok)), traps: traps.length, false_ok: Math.max(...rounds.map((x) => x.false_ok)),
    traps_reported: traps.length - Math.max(...rounds.map((x) => x.false_ok)),
    startup_ms: median(rounds.map((x) => x.startup_ms)),
    median_ms_tasks: median(rounds.map((x) => x.median_ms_tasks)), median_ms_tasks_range: [Math.min(...rounds.map((x) => x.median_ms_tasks)), Math.max(...rounds.map((x) => x.median_ms_tasks))],
    median_ms_all: median(rounds.map((x) => x.median_ms_all)),
    peak_pss_mb: median(rounds.map((x) => x.peak_pss_mb)), peak_pss_mb_range: [Math.min(...rounds.map((x) => x.peak_pss_mb)), Math.max(...rounds.map((x) => x.peak_pss_mb))],
    rounds, last_round_runs: r.runs,
  };
  let all = {};
  try { all = JSON.parse(fs.readFileSync(outFile, "utf8")); } catch { all = {}; }
  all[tool] = entry;
  all.updated = new Date().toISOString();
  fs.writeFileSync(outFile, JSON.stringify(all, null, 1));
  const { last_round_runs, ...short } = entry;
  console.log(JSON.stringify(short));
  process.exit(0);
})();
