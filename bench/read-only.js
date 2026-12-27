"use strict";
/*
 * Read-only comparison through every tool's OWN command line: "give me this page for a model".
 * This is the fairest view of Blood Browser's footprint, because nothing of Playwright is involved.
 *   blood-browser markdown URL      emet open URL --engine light      chrome --headless --dump-dom URL
 * Cold process per page; wall time and peak PSS of the whole process tree, sampled every 40 ms.
 *   bench/isolation/isolated.sh node bench/read-only.js        → bench/results/read-only.json
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const root = path.join(__dirname, "..");
const TP = process.env.EMET_THIRDPARTY || path.join(root, "..", "thirdparty");
const BLOOD = process.env.BLOOD_BROWSER || path.join(TP, "blood/node_modules/@context-dot-dev/blood-browser-linux-x64/bin/blood-browser");
const CHROME = require("../src/chromium/find").findChromium();
const PATHS = ["/docs/pricing", "/shop/", "/shop/p/7", "/react/", "/vue/", "/svelte/", "/wc/", "/dyn/hebrew", "/trap/overlay", "/shop/checkout", "/alpine/", "/dyn/fetch-table"];
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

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
  for (const pid of pids) { try { const m = /^Pss:\s+(\d+) kB/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8")); if (m) kb += Number(m[1]); } catch { /* ended */ } }
  return kb;
}
function run(cmd, argv, opts) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = spawn(cmd, argv, { stdio: ["ignore", "pipe", "ignore"], ...opts });
    let out = 0, peak = 0;
    child.stdout.on("data", (d) => (out += d.length));
    const sample = () => { const kb = pssKb(tree(child.pid)); if (kb > peak) peak = kb; };
    const timer = setInterval(sample, 40);
    setTimeout(sample, 6);
    const killer = setTimeout(() => { for (const pid of tree(child.pid).reverse()) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } } }, 30000);
    child.on("exit", (code) => { clearInterval(timer); clearTimeout(killer); resolve({ code, ms: Math.round(performance.now() - t0), mb: +(peak / 1024).toFixed(1), bytes: out }); });
  });
}

(async () => {
  const server = spawn(process.execPath, [path.join(root, "fixtures", "server.js"), "0"], { stdio: ["ignore", "pipe", "inherit"] });
  const BASE = await new Promise((resolve) => server.stdout.on("data", (d) => { const m = /FIXTURES_URL=(\S+)/.exec(String(d)); if (m) resolve(m[1]); }));
  const home = "/tmp/tp-home";
  fs.mkdirSync(home, { recursive: true });
  try { fs.chmodSync(home, 0o777); } catch { /* not ours */ }
  const unpriv = { cwd: home, env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin" }, ...(isRoot ? { uid: 65534, gid: 65534 } : {}) };
  const tools = {
    blood: (u) => run(BLOOD, ["markdown", u], unpriv),
    emet: (u) => run(path.join(root, "bin", "emet"), ["open", u, "--engine", "light"], { cwd: root }),
    chrome: (u) => run(CHROME, ["--headless=new", ...(isRoot ? ["--no-sandbox"] : []), "--disable-gpu", "--no-first-run", "--disable-background-networking", "--disable-component-update", `--user-data-dir=${fs.mkdtempSync("/tmp/ro-chrome-")}`, "--virtual-time-budget=3000", "--dump-dom", u], {}),
  };
  const result = { generated: new Date().toISOString(), pages: PATHS.length, repeats: 3, tools: {} };
  for (const [name, fn] of Object.entries(tools)) {
    const rows = [];
    for (let k = 0; k < result.repeats; k++) for (const p of PATHS) rows.push({ page: p, ...(await fn(BASE + p)) });
    const ok = rows.filter((r) => r.code === 0 && r.bytes > 0);
    result.tools[name] = { runs: rows.length, ok: ok.length, median_ms: ok.length ? median(ok.map((r) => r.ms)) : null, median_mb: ok.length ? median(ok.map((r) => r.mb)) : null, max_mb: ok.length ? Math.max(...ok.map((r) => r.mb)) : null };
    console.log(name.padEnd(7), JSON.stringify(result.tools[name]));
  }
  server.kill();
  fs.writeFileSync(path.join(__dirname, "results", "read-only.json"), JSON.stringify(result, null, 1));
  for (const d of fs.readdirSync("/tmp")) if (d.startsWith("ro-chrome-")) fs.rmSync(path.join("/tmp", d), { recursive: true, force: true });
  process.exit(0);
})();
