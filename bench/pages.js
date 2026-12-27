"use strict";
/*
 * Page-representation benchmark: what does each tool hand to the model for the same page, how many tokens is it,
 * and does it still contain the facts and controls that matter?
 *   node --experimental-vm-modules bench/pages.js --set real|local [--base URL]  →  bench/results/pages-<set>.json
 * Representations: Chrome rendered HTML, Playwright ariaSnapshot (the "standard accessibility tree" agents use),
 * Blood Browser markdown (local set only, run without network), emet map (light engine) and emet map (Chromium).
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const { countTokens } = require("gpt-tokenizer/encoding/o200k_base");
const { estimateTokens } = require("../src/tokens");
const { runScenario } = require("../src/runner");
let playwright;
try { playwright = require("playwright"); } catch { playwright = require(process.env.EMET_PLAYWRIGHT || "playwright"); }
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf("--" + n); return i === -1 ? d : args[i + 1]; };
const set = opt("set", "local");
const BASE = opt("base", "");
const BLOOD = process.env.BLOOD_BROWSER || path.join(process.env.EMET_THIRDPARTY || path.join(__dirname, "..", "..", "thirdparty"), "blood/node_modules/@context-dot-dev/blood-browser-linux-x64/bin/blood-browser");
const norm = (s) => String(s).replace(/[\s\u00a0]+/g, " ").toLowerCase();

const REAL = [
  { name: "pypi-requests", url: "https://pypi.org/project/requests/", must: ["Python HTTP for Humans", "pip install requests", "Release history", "Search PyPI", "Requests is a simple, yet elegant, HTTP library", "Copy PIP instructions"] },
  { name: "pypi-numpy", url: "https://pypi.org/project/numpy/", must: ["pip install numpy", "Fundamental package for array computing in Python", "Release history", "Release files"] },
  { name: "pypi-django-history", url: "https://pypi.org/project/Django/#history", must: ["pip install Django", "Release history", "Search PyPI"] },
  { name: "pypi-home", url: "https://pypi.org/", must: ["Find, install and publish Python packages", "Search PyPI", "Log in", "Register"] },
  { name: "pypi-stats", url: "https://pypi.org/stats/", must: ["Statistics", "Top projects by total package size", "Search PyPI"] },
  { name: "pypi-pip", url: "https://pypi.org/project/pip/", must: ["pip install pip", "The PyPA recommended tool for installing Python packages", "Release history"] },
  { name: "pypi-flask-files", url: "https://pypi.org/project/Flask/#files", must: ["pip install Flask", "Source Distribution", "Built Distribution"] },
];
const LOCAL = [
  { name: "docs-pricing", path: "/docs/pricing", must: ["Team", "$49", "Support hours", "09:00–17:00 UTC", "API reference"], mustNot: ["STAFF50"] },
  { name: "shop-listing", path: "/shop/", must: ["Copper Kettle 1.5L", "$64.00", "Search products", "Category", "Apply", "Next", "Price: low to high"] },
  { name: "shop-product", path: "/shop/p/7", must: ["Studio Headphones H2", "$129.00", "SKU-1042", "Add to cart", "Quantity"] },
  { name: "react-tasks", path: "/react/", must: ["Quarterly report", "Filter tasks", "Archive all", "6 of 6 tasks", "New task"] },
  { name: "vue-product", path: "/vue/", must: ["Studio Headphones H2", "Reviews", "Subscribe", "Battery (h)", "Bluetooth Speaker Mini"] },
  { name: "svelte-article", path: "/svelte/", must: ["three winters of wrecks", "142 steps", "the last lighthouse keeper", "Count a visitor", "Add item"] },
  { name: "wc-shadow", path: "/wc/", must: ["Studio Headphones H2", "$129", "$189", "Reveal code", "Add H2 to wishlist"] },
  { name: "hebrew-form", path: "/dyn/hebrew", must: ["יצירת קשר", "שם מלא", "נושא הפנייה", "שליחה", "09:00–13:00"] },
  { name: "cookie-overlay", path: "/trap/overlay", must: ["Claim offer", "Reject all", "Accept all", "We value your privacy"] },
  { name: "checkout-form", path: "/shop/checkout", must: ["Full name", "ZIP code", "Shipping", "Express (next day)", "I accept the terms of sale", "Place order"] },
  { name: "alpine-account", path: "/alpine/", must: ["Account", "Usage", "Invoices", "Nickname", "Storage used: 41.2 GB"], mustNot: ["INV-0091"] },
  { name: "fetch-table", path: "/dyn/fetch-table", must: ["Traffic by city", "Visits", "Bounce rate", "Next page", "Page 1 of 4"] },
];

function score(text, page) {
  const hay = norm(text || "");
  const missing = (page.must || []).filter((m) => !hay.includes(norm(m)));
  const leaked = (page.mustNot || []).filter((m) => hay.includes(norm(m)));
  return { recall: page.must.length ? +((page.must.length - missing.length) / page.must.length).toFixed(3) : 1, missing, hidden_leaked: leaked };
}
const rep = (text, page, ms) => (text === null || text === undefined ? null : { bytes: Buffer.byteLength(text), tokens: countTokens(text), tokens_est: estimateTokens(text), ms: ms === undefined ? undefined : Math.round(ms), ...score(text, page) });

(async () => {
  const only = opt("only", "");
  const pages = (set === "real" ? REAL : LOCAL).map((p) => ({ ...p, url: p.url || BASE + p.path })).filter((p) => !only || only.split(",").includes(p.name));
  const out = { set, generated: new Date().toISOString(), tokenizer: "o200k_base (gpt-tokenizer)", pages: [] };
  const browser = await playwright.chromium.launch({ executablePath: require("../src/chromium/find").findChromium(), headless: true });
  for (const page of pages) {
    const row = { name: page.name, url: page.url, must: page.must.length, reps: {} };
    // Chrome via Playwright: rendered HTML + ariaSnapshot
    let t0 = performance.now();
    try {
      const ctx = await browser.newContext();
      const p = await ctx.newPage();
      await p.goto(page.url, { waitUntil: "load", timeout: 30000 });
      await p.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
      const ms = performance.now() - t0;
      const html = await p.content();
      const aria = await p.locator("body").ariaSnapshot({ timeout: 5000 }).catch(() => null);
      const text = await p.evaluate(() => document.body.innerText).catch(() => null);
      row.reps.chrome_html = rep(html, page, ms);
      // for recall, HTML is judged on its text (tags removed) so inline markup does not count as "missing"
      Object.assign(row.reps.chrome_html, score(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, " "), page));
      row.reps.chrome_aria = rep(aria, page, ms);
      row.reps.chrome_innertext = rep(text, page, ms);
      await ctx.close();
    } catch (e) {
      row.reps.chrome_error = String(e.message).split("\n")[0];
    }
    // emet, both engines
    for (const engine of ["light", "chromium"]) {
      t0 = performance.now();
      try {
        const r = await runScenario({ url: page.url, options: { nav_timeout_ms: 30000 } }, { engine });
        const key = engine === "light" ? "emet_light_map" : "emet_chromium_map";
        row.reps[key] = rep(r.page ? r.page.map : "", page, performance.now() - t0);
        row.reps[key].state = r.page && r.page.state ? r.page.state.kind : "none";
        row.reps[key].fidelity = r.engine.fidelity.level;
        row.reps[key].issues = r.engine.fidelity.issues.map((i) => i.kind);
        row.reps[key].success = r.success;
      } catch (e) {
        row.reps["emet_" + engine + "_error"] = String(e.message).split("\n")[0];
      }
    }
    // Blood Browser's own agent-facing output (never given network access here: local pages only)
    if (set === "local" && fs.existsSync(BLOOD)) {
      for (const [key, cmd] of [["blood_markdown", "markdown"], ["blood_html", "html"]]) {
        t0 = performance.now();
        const r = spawnSync(BLOOD, [cmd, page.url], { encoding: "utf8", timeout: 20000, cwd: "/tmp/tp-home", env: { HOME: "/tmp/tp-home", PATH: "/usr/bin:/bin" }, ...(process.getuid() === 0 ? { uid: 65534, gid: 65534 } : {}) });
        if (r.status === 0) row.reps[key] = rep(r.stdout, page, performance.now() - t0);
        else row.reps[key + "_error"] = (r.stderr || "exit " + r.status).slice(0, 160);
      }
    }
    out.pages.push(row);
    const R = row.reps;
    const f = (k) => (R[k] ? `${String(R[k].tokens).padStart(6)}t r=${R[k].recall}` : "     n/a      ");
    console.log(page.name.padEnd(20), "html", f("chrome_html"), "| aria", f("chrome_aria"), "| blood-md", f("blood_markdown"), "| emet-light", f("emet_light_map"), R.emet_light_map ? R.emet_light_map.fidelity : "", "| emet-chromium", f("emet_chromium_map"));
    for (const k of Object.keys(R)) if (R[k] && R[k].missing && R[k].missing.length && k !== "chrome_innertext") console.log("     ", k, "missing:", JSON.stringify(R[k].missing));
    for (const k of Object.keys(R)) if (R[k] && R[k].hidden_leaked && R[k].hidden_leaked.length) console.log("     ", k, "shows hidden text:", JSON.stringify(R[k].hidden_leaked));
  }
  await browser.close();
  fs.mkdirSync(path.join(__dirname, "results"), { recursive: true });
  // --only runs a few pages and merges them into the existing file (keeps every command short)
  const file = path.join(__dirname, "results", `pages-${set}.json`);
  if (only && fs.existsSync(file)) {
    const prev = JSON.parse(fs.readFileSync(file, "utf8"));
    const byName = new Map(prev.pages.map((p) => [p.name, p]));
    for (const p of out.pages) byName.set(p.name, p);
    out.pages = [...byName.values()];
  }
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  process.exit(0);
})();
