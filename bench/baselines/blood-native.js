"use strict";
/*
 * Blood Browser through its OWN agent commands (no Playwright): what does it report on the trap scenarios?
 *
 *   blood-browser agent --no-llm --allow-private-networks --url URL      with /click, /fill, /select, /check,
 *                                                                        /press, /wait on standard input
 *
 * Its commands take CSS selectors, so every step's target is first resolved to a selector with emet's own
 * resolver (the light engine walks the scenario up to that step). A trap counts as "reported" when Blood
 * prints an error for one of the commands or exits with a failure status; otherwise it reported success.
 *
 *   bench/isolation/isolated.sh node --experimental-vm-modules bench/baselines/blood-native.js
 *   → bench/results/blood-native.json
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const root = path.join(__dirname, "..", "..");
const { LightEngine } = require(path.join(root, "src/light/engine"));
const { Session, normalizeStep } = require(path.join(root, "src/session"));
const TP = process.env.EMET_THIRDPARTY || path.join(root, "..", "thirdparty");
const BLOOD = process.env.BLOOD_BROWSER || path.join(TP, "blood/node_modules/@context-dot-dev/blood-browser-linux-x64/bin/blood-browser");
const dir = path.join(root, "scenarios", "dev");
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

const SELECTOR = `(el) => {
  if (!el || el.nodeType !== 1) return null;
  const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s);
  if (el.id && document.querySelectorAll("#" + esc(el.id)).length === 1) return "#" + esc(el.id);
  const parts = [];
  let n = el;
  while (n && n.nodeType === 1 && n !== document.documentElement) {
    if (n.id && document.querySelectorAll("#" + esc(n.id)).length === 1) { parts.unshift("#" + esc(n.id)); break; }
    let i = 1, s = n;
    while ((s = s.previousElementSibling)) if (s.localName === n.localName) i++;
    parts.unshift(n.localName + ":nth-of-type(" + i + ")");
    n = n.parentElement;
  }
  return parts.join(" > ");
}`;
const q = (v) => JSON.stringify(String(v));

async function plan(scenario) {
  // walk the scenario in emet's light engine and write down a selector for each step's target
  const eng = new LightEngine();
  const session = new Session(eng, { stepTimeoutMs: 3000 });
  const cmds = [];
  let note = "";
  try {
    const first = await session.step({ goto: scenario.url });
    for (const raw of scenario.steps || []) {
      const s = normalizeStep(raw);
      let sel = null;
      if (s.target !== undefined && eng.page) {
        const r = eng.call("resolve", s.target, { allowHidden: true });
        if (r && r.ok) sel = eng.page.window.eval(SELECTOR)(eng.page.api.element(r.ref));
        else if (typeof s.target === "object" && s.target.css) sel = s.target.css;
        else if (typeof s.target === "string" && !/^(@|text=|label=|xpath=)/.test(s.target)) sel = s.target;
      }
      if (s.action === "wait") {
        const c = s.for || {};
        if (c.text !== undefined) cmds.push(`/wait ${JSON.stringify({ text: String(c.text), timeoutMs: 3000 })}`);
        else if (s.ms !== undefined) cmds.push(`/wait ${Math.min(Number(s.ms), 3000)}`);
        else { note = "wait condition not expressible"; break; }
      } else if (!sel && s.target !== undefined) {
        cmds.push(`/click ${JSON.stringify(typeof s.target === "object" && s.target.name ? { role: s.target.role, name: s.target.name } : { text: String(s.target.text || s.target.label || "") })}`); // nothing in the page matches: let Blood say so
      } else if (s.action === "click") cmds.push(`/click ${JSON.stringify({ selector: sel })}`);
      else if (s.action === "fill" || s.action === "type") cmds.push(`/fill ${JSON.stringify({ selector: sel, value: String(s.value) })}`);
      else if (s.action === "select") {
        // Blood selects by option value; scenarios name the visible text. Translate when the option exists.
        let value = String(s.value);
        try {
          const el = eng.page.window.document.querySelector(sel);
          const opt = el && [...el.options].find((o) => o.textContent.trim() === value || o.value === value);
          if (opt) value = opt.value;
        } catch { /* keep the text */ }
        cmds.push(`/select ${JSON.stringify({ selector: sel, value })}`);
      }
      else if (s.action === "check") cmds.push(`/check ${JSON.stringify({ selector: sel })}`);
      else if (s.action === "press") cmds.push(`/press ${JSON.stringify({ key: String(s.key || s.value) })}`);
      else { note = "action not expressible: " + s.action; break; }
      const rec = await session.step(raw); // advance emet's copy of the page so later targets can be resolved
      if (rec.status !== "ok" && !raw.optional) break;
    }
    void first;
  } finally {
    await eng.close();
  }
  return { cmds, note };
}

function blood(url, cmds) {
  return new Promise((resolve) => {
    const home = "/tmp/tp-home";
    fs.mkdirSync(home, { recursive: true });
    const child = spawn(BLOOD, ["agent", "--no-llm", "--allow-private-networks", "--url", url], { cwd: home, env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin" }, stdio: ["pipe", "pipe", "pipe"], ...(isRoot ? { uid: 65534, gid: 65534 } : {}) });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const killer = setTimeout(() => child.kill("SIGKILL"), 20000);
    child.on("exit", (code, signal) => { clearTimeout(killer); resolve({ code, signal, out }); });
    child.stdin.end(cmds.concat("/quit").join("\n") + "\n");
  });
}

(async () => {
  const server = spawn(process.execPath, [path.join(root, "fixtures", "server.js"), "0"], { stdio: ["ignore", "pipe", "inherit"] });
  const BASE = await new Promise((resolve) => server.stdout.on("data", (d) => { const m = /FIXTURES_URL=(\S+)/.exec(String(d)); if (m) resolve(m[1]); }));
  const version = spawnSync(BLOOD, ["--version"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: "/tmp/tp-home" }, ...(isRoot ? { uid: 65534, gid: 65534 } : {}) }).stdout.trim();
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).scenarios.filter((m) => !m.expect_success);
  const rows = [];
  for (const m of manifest) {
    const scenario = JSON.parse(fs.readFileSync(path.join(dir, m.file), "utf8").replace(/\{\{BASE\}\}/g, BASE));
    const row = { name: m.name, group: m.group };
    try {
      const { cmds, note } = await plan(scenario);
      if (note) { row.status = "not_run"; row.note = note; rows.push(row); continue; }
      const r = await blood(scenario.url, cmds);
      const lines = r.out.split("\n").map((l) => l.trim()).filter(Boolean);
      row.commands = cmds.map((c) => c.replace(BASE, ""));
      row.output = lines.slice(-Math.max(1, cmds.length + 1)).map((l) => l.slice(0, 200).replace(BASE, ""));
      const errors = lines.filter((l) => /^Error:/i.test(l));
      if (r.signal === "SIGKILL") {
        row.status = "no_answer";
        row.note = "no answer within 20 s (stopped by the harness)";
      } else if (errors.length && errors.every((l) => /Never enter a literal password/i.test(l))) {
        // Blood refuses to type a password that is written in a command. A sound policy, and not a verdict
        // on the page, so these scenarios cannot be compared.
        row.status = "refused";
        row.note = "refuses a literal password in a command";
      } else row.status = errors.length || (r.code !== 0 && r.code !== null) ? "reported_failure" : "reported_success";
    } catch (e) {
      row.status = "not_run";
      row.note = String(e.message || e).slice(0, 120);
    }
    rows.push(row);
    console.log(row.status.padEnd(17), m.name.padEnd(27), (row.output || [row.note]).slice(-1)[0]);
  }
  server.kill();
  const count = (s) => rows.filter((r) => r.status === s).length;
  const result = { generated: new Date().toISOString(), tool: "blood-browser agent --no-llm", version, traps: rows.length, reported_failure: count("reported_failure"), reported_success: count("reported_success"), refused: count("refused"), no_answer: count("no_answer"), not_run: count("not_run"), rows };
  fs.writeFileSync(path.join(__dirname, "..", "results", "blood-native.json"), JSON.stringify(result, null, 1));
  console.log(`\nBlood Browser's own agent commands on ${rows.length} traps: reported failure ${result.reported_failure}, reported success ${result.reported_success}, refused (password policy) ${result.refused}, no answer ${result.no_answer}, not run ${result.not_run}`);
  process.exit(0);
})();
