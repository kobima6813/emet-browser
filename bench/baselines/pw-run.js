"use strict";
/*
 * Baseline runner: the SAME scenario files, executed the way a typical agent tool drives a browser today —
 * plain Playwright calls, one after another. A step "succeeds" when the Playwright call returns without throwing.
 * No effect verification, no page-state classification: that is exactly what is being compared.
 *
 *   node bench/baselines/pw-run.js --tool chrome|blood|lightpanda --scenario FILE --base URL [--out FILE]
 *
 * chrome      Playwright launches the local Chrome (headless).
 * blood       Playwright attaches over CDP to `blood-browser serve --cdp` (started here, unprivileged).
 * lightpanda  Playwright attaches over CDP to `lightpanda serve` (started here, unprivileged).
 * Data extraction uses emet's in-page extract() injected into the baseline's page, so every tool is asked
 * the identical question in the identical way; only the engine and the action semantics differ.
 */
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { performance } = require("node:perf_hooks");
let playwright;
try {
  playwright = require("playwright");
} catch {
  playwright = require(process.env.EMET_PLAYWRIGHT || "playwright");
}
const agentLib = require("../../src/inpage/agent");
const { normalizeStep } = require("../../src/session");

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf("--" + n); return i === -1 ? d : args[i + 1]; };
const tool = opt("tool", "chrome");
const BASE = opt("base", "");
const TP = process.env.EMET_THIRDPARTY || path.join(__dirname, "..", "..", "..", "thirdparty");
const BIN = {
  blood: process.env.BLOOD_BROWSER || path.join(TP, "blood/node_modules/@context-dot-dev/blood-browser-linux-x64/bin/blood-browser"),
  lightpanda: process.env.LIGHTPANDA || path.join(TP, "lightpanda/lightpanda"),
  chrome: require("../../src/chromium/find").findChromium(),
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
async function waitPort(port, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const ok = await new Promise((resolve) => { const s = net.connect(port, "127.0.0.1"); s.on("connect", () => { s.destroy(); resolve(true); }); s.on("error", () => resolve(false)); });
    if (ok) return true;
    await sleep(15);
  }
  return false;
}
function spawnUnprivileged(bin, argv) {
  const asRoot = typeof process.getuid === "function" && process.getuid() === 0;
  const home = "/tmp/tp-home";
  fs.mkdirSync(home, { recursive: true });
  try { fs.chmodSync(home, 0o777); } catch { /* not ours */ }
  return spawn(bin, argv, { stdio: ["ignore", "ignore", "ignore"], env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin", LIGHTPANDA_DISABLE_TELEMETRY: "true" }, cwd: home, ...(asRoot ? { uid: 65534, gid: 65534 } : {}) });
}

/** Main frame first; if nothing matches there, look inside child frames (a reasonable harness would). */
async function locator(page, target) {
  const main = locatorIn(page, target);
  if (page.frames().length <= 1) return main;
  try {
    if ((await main.count()) > 0) return main;
  } catch {
    return main;
  }
  for (const f of page.frames()) {
    if (f === page.mainFrame()) continue;
    const l = locatorIn(f, target);
    try {
      if ((await l.count()) > 0) return l;
    } catch {
      /* frame went away */
    }
  }
  return main;
}
function locatorIn(page, target) {
  const t = typeof target === "string" ? target : target;
  if (typeof t === "string") {
    let m;
    if ((m = /^text=(.*)$/s.exec(t))) return page.getByText(m[1]).first();
    if ((m = /^label=(.*)$/s.exec(t))) return page.getByLabel(m[1]).first();
    if ((m = /^css=(.*)$/s.exec(t))) return page.locator(m[1]).first();
    return page.locator(t).first();
  }
  if (t.css !== undefined) return page.locator(t.css).first();
  if (t.xpath !== undefined) return page.locator("xpath=" + t.xpath).first();
  if (t.role !== undefined) return page.getByRole(t.role === "select" ? "combobox" : t.role, t.name !== undefined ? { name: t.name } : {}).first();
  if (t.label !== undefined) return page.getByLabel(t.label).first();
  if (t.placeholder !== undefined) return page.getByPlaceholder(t.placeholder).first();
  if (t.testid !== undefined) return page.getByTestId(t.testid).first();
  if (t.text !== undefined) return page.getByText(t.text, { exact: Boolean(t.exact) }).first();
  if (t.id !== undefined) return page.locator("#" + t.id).first();
  throw new Error("unsupported target " + JSON.stringify(t));
}

async function extract(page, spec, layout) {
  // retried when a navigation destroys the page context mid-call (script/meta redirects)
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await page.evaluate(`window.__bx = window.__bx || (${agentLib.source})(window, { layout: ${layout} }); 0`);
      return await page.evaluate((s) => window.__bx.extract(s), spec);
    } catch (e) {
      lastErr = e;
      if (!/context was destroyed|navigation|Cannot find context/i.test(String(e.message))) throw e;
      await page.waitForLoadState("load", { timeout: 3000 }).catch(() => {});
      await sleep(100);
    }
  }
  throw lastErr;
}

/** Runs one scenario on an open page: steps, final extraction, expectations, final page capture. */
async function runOnPage(page, scenario, out, capture = true) {
  const o = scenario.options || {};
  const stepTimeout = o.step_timeout_ms || 5000;
  page.setDefaultTimeout(stepTimeout);
  page.setDefaultNavigationTimeout(o.nav_timeout_ms || 30000);
  page.on("dialog", (d) => d.accept().catch(() => {}));

  const steps = [];
  if (scenario.url) steps.push({ action: "goto", url: scenario.url });
  for (const s of scenario.steps || []) steps.push(normalizeStep(s));
  const layout = tool !== "lightpanda";
  for (const [i, s] of steps.entries()) {
    const rec = { index: i, action: s.action, status: "ok" };
    const ts = performance.now();
    try {
      switch (s.action) {
        case "goto": await page.goto(s.url || s.target, { waitUntil: "load" }); break;
        case "click": await (await locator(page, s.target)).click(); break;
        case "dblclick": await (await locator(page, s.target)).dblclick(); break;
        case "fill": await (await locator(page, s.target)).fill(String(s.value)); break;
        case "type": await (await locator(page, s.target)).pressSequentially(String(s.value)); break;
        case "select": await (await locator(page, s.target)).selectOption({ label: String(s.value) }); break;
        case "check": await (await locator(page, s.target)).check(); break;
        case "uncheck": await (await locator(page, s.target)).uncheck(); break;
        case "press": if (s.target) await (await locator(page, s.target)).press(s.key || s.value); else await page.keyboard.press(s.key || s.value); break;
        case "hover": await (await locator(page, s.target)).hover(); break;
        case "scroll": await page.evaluate((to) => window.scrollTo(0, to === "top" ? 0 : document.documentElement.scrollHeight), s.to); await sleep(150); break;
        case "back": await page.goBack(); break;
        case "reload": await page.reload(); break;
        case "wait": {
          const c = s.for || {};
          const timeout = s.timeout_ms || stepTimeout;
          if (s.ms !== undefined && s.for === undefined) await sleep(s.ms);
          else if (c.text !== undefined) await page.getByText(c.text).first().waitFor({ state: "visible", timeout });
          else if (c.target !== undefined) await locatorIn(page, c.target).waitFor({ state: "visible", timeout });
          else if (c.url_contains !== undefined) await page.waitForURL((u) => String(u).includes(c.url_contains), { timeout });
          break;
        }
        case "extract": {
          const res = await extract(page, s.query, layout);
          for (const [k, v] of Object.entries(res)) out.result[k] = v.value;
          // same rule as emet's own runner: an element that exists but is hidden is reported, and does not fail the step
          const missing = Object.entries(res).filter(([k, v]) => !v.found && !(v.reason === "not_visible" && !(s.query && s.query[k] && s.query[k].required))).map(([k]) => k);
          if (missing.length) throw new Error("nothing extracted for " + missing.join(", "));
          break;
        }
        default: throw new Error("unsupported action " + s.action);
      }
    } catch (e) {
      rec.status = "failed";
      rec.error = String(e.message || e).split("\n")[0].slice(0, 200);
    }
    rec.ms = Math.round(performance.now() - ts);
    out.steps.push(rec);
    if (rec.status !== "ok" && !s.optional) {
      out.failure = { step: i, action: s.action, code: "playwright_error", message: rec.error };
      break;
    }
    if (s.action !== "wait" && s.action !== "extract") await page.waitForLoadState("load", { timeout: stepTimeout }).catch(() => {});
  }

  // final extraction + expectations (same checks as emet's runner)
  let extractionOk = true;
  if (!out.failure && scenario.extract) {
    // poll (up to 2s) until every required field is found, so asynchronous UI gets a fair chance
    let res;
    const tx = performance.now();
    for (;;) {
      res = await extract(page, scenario.extract, layout);
      const hiddenOnly = (k, v) => v.reason === "not_visible" && !(scenario.extract[k] && scenario.extract[k].required);
      const missing = Object.entries(res).some(([k, v]) => !v.found && !(scenario.extract[k] && scenario.extract[k].optional) && !hiddenOnly(k, v));
      if (!missing || performance.now() - tx > 2000) break;
      await sleep(50);
    }
    for (const [k, v] of Object.entries(res)) {
      out.result[k] = v.value;
      if (!v.found && !(scenario.extract[k] && scenario.extract[k].optional) && !(v.reason === "not_visible" && !(scenario.extract[k] && scenario.extract[k].required))) extractionOk = false;
    }
    if (!extractionOk) out.failure = { step: null, code: "extraction_empty", message: "nothing found for: " + Object.entries(res).filter(([k, v]) => !v.found && !(v.reason === "not_visible" && !(scenario.extract[k] && scenario.extract[k].required))).map(([k]) => k).join(", ") };
  }
  if (!out.failure && scenario.expect) {
    const { checkExpectations } = require("./expect");
    const fails = await checkExpectations(page, scenario.expect, out.result);
    if (fails.length) out.failure = { step: null, code: "expectation_failed", message: fails.join("; ").slice(0, 300) };
  }
  out.success = out.failure === null;
  if (capture) try {
    out.page.url = page.url();
    // bounded: a page that is still stuck in a navigation must not hold the harness
    const html = await Promise.race([page.content(), sleep(3000).then(() => null)]);
    if (html) out.page.html = html;
    if (html && process.env.BENCH_ARIA !== "0") out.page.aria = await Promise.race([page.locator("body").ariaSnapshot({ timeout: 3000 }).catch(() => null), sleep(3500).then(() => null)]);
  } catch {
    /* page gone */
  }
}

async function main() {
  const file = opt("scenario");
  // hard watchdog: a baseline that hangs is recorded as a failure instead of blocking the whole benchmark
  const watchdog = setTimeout(() => {
    const text = JSON.stringify({ tool: "playwright+" + tool, scenario: path.basename(file, ".json"), success: false, failure: { step: null, code: "hang", message: "no result within " + (Number(opt("watchdog", 45000)) / 1000) + "s" }, result: {}, steps: [], timing: { total_ms: Number(opt("watchdog", 45000)) }, page: {} });
    if (opt("out")) fs.writeFileSync(opt("out"), text);
    else process.stdout.write(text + "\n");
    process.exit(0);
  }, Number(opt("watchdog", 45000)));
  watchdog.unref();
  const scenario = JSON.parse(fs.readFileSync(file, "utf8").replace(/\{\{BASE\}\}/g, BASE));
  const o = scenario.options || {};
  const stepTimeout = o.step_timeout_ms || 5000;
  const out = { tool: "playwright+" + tool, scenario: scenario.name, success: false, failure: null, result: {}, steps: [], timing: { startup_ms: Math.round(performance.now()) }, page: {} };
  const t0 = performance.now();
  let browser, child, page;
  try {
    if (tool === "chrome") {
      browser = await playwright.chromium.launch({ executablePath: BIN.chrome, headless: true });
    } else {
      const port = await freePort();
      if (tool === "blood") child = spawnUnprivileged(BIN.blood, ["serve", "--cdp", `--port=${port}`, "--allow-private-networks", "--token=bench"]);
      else child = spawnUnprivileged(BIN.lightpanda, ["serve", "--host", "127.0.0.1", "--port", String(port)]);
      if (!(await waitPort(port, 8000))) throw new Error(tool + " did not start listening");
      browser = await playwright.chromium.connectOverCDP(tool === "blood" ? `ws://127.0.0.1:${port}/?token=bench` : `ws://127.0.0.1:${port}`, { timeout: 8000 });
    }
    // Lightpanda's startup target is not a real page: it needs a fresh context and page.
    const context = tool === "lightpanda" ? await browser.newContext() : browser.contexts()[0] || (await browser.newContext());
    page = tool === "lightpanda" ? await context.newPage() : context.pages()[0] || (await context.newPage());
    out.timing.launch_ms = Math.round(performance.now() - t0);
    await runOnPage(page, scenario, out);
  } catch (e) {
    out.failure = { step: null, code: "harness_error", message: String(e.message || e).split("\n")[0].slice(0, 300) };
  } finally {
    out.timing.total_ms = Math.round(performance.now() - t0);
    try {
      if (browser) await Promise.race([browser.close(), sleep(1500)]);
    } catch {
      /* ignore */
    }
    if (child) try { child.kill("SIGKILL"); } catch { /* gone */ }
  }
  const text = JSON.stringify(out);
  if (opt("out")) fs.writeFileSync(opt("out"), text);
  else process.stdout.write(text + "\n");
  process.exit(0);
}
/** Warm mode: the browser is started once; every scenario gets a fresh context and page. Times exclude startup. */
async function warm() {
  const dir = opt("warm-dir");
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).scenarios;
  const result = { tool: "playwright+" + tool, mode: "warm", runs: [] };
  let browser, child;
  const t0 = performance.now();
  if (tool === "chrome") {
    browser = await playwright.chromium.launch({ executablePath: BIN.chrome, headless: true });
  } else {
    const port = await freePort();
    if (tool === "blood") child = spawnUnprivileged(BIN.blood, ["serve", "--cdp", `--port=${port}`, "--allow-private-networks", "--token=bench"]);
    else child = spawnUnprivileged(BIN.lightpanda, ["serve", "--host", "127.0.0.1", "--port", String(port)]);
    if (!(await waitPort(port, 8000))) throw new Error(tool + " did not start listening");
    browser = await playwright.chromium.connectOverCDP(tool === "blood" ? `ws://127.0.0.1:${port}/?token=bench` : `ws://127.0.0.1:${port}`, { timeout: 8000 });
  }
  result.startup_ms = Math.round(performance.now() - t0);
  let isolation = "new context per scenario";
  for (const m of manifest) {
    const scenario = JSON.parse(fs.readFileSync(path.join(dir, m.file), "utf8").replace(/\{\{BASE\}\}/g, BASE));
    const out = { success: false, failure: null, result: {}, steps: [], page: {} };
    const ts = performance.now();
    let context = null, own = false;
    try {
      await Promise.race([
        (async () => {
          try {
            context = await browser.newContext();
            own = true;
          } catch {
            // engines without separate contexts: reuse the default one and clear its cookies
            context = browser.contexts()[0];
            isolation = "shared context, cookies cleared";
            await context.clearCookies().catch(() => {});
          }
          const page = await context.newPage();
          await runOnPage(page, scenario, out, false);
          if (!own) await page.close().catch(() => {});
        })(),
        sleep(40000).then(() => { if (!out.failure && !out.success) out.failure = { step: null, code: "hang", message: "no result within 40s" }; }),
      ]);
    } catch (e) {
      out.failure = { step: null, code: "harness_error", message: String(e.message || e).split("\n")[0].slice(0, 200) };
    }
    if (own && context) await Promise.race([context.close().catch(() => {}), sleep(1500)]);
    out.success = out.failure === null && out.success;
    result.runs.push({ name: m.name, expect_success: m.expect_success, success: out.success, ms: Math.round(performance.now() - ts), failure: out.failure ? out.failure.code : null });
  }
  result.isolation = isolation;
  result.total_ms = Math.round(performance.now() - t0);
  fs.writeFileSync(opt("out"), JSON.stringify(result));
  try { await Promise.race([browser.close(), sleep(1500)]); } catch { /* ignore */ }
  if (child) try { child.kill("SIGKILL"); } catch { /* gone */ }
  process.exit(0);
}

if (opt("warm-dir")) warm().catch((e) => { console.error(e); process.exit(1); });
else main();
