"use strict";
/*
 * Measures the error of the built-in token estimate (src/tokens.js) against a real tokenizer (o200k_base),
 * on the page maps and the HTML of the local fixture sites.
 *   node --experimental-vm-modules bench/calibrate-tokens.js            (needs the dev dependency gpt-tokenizer)
 */
const fs = require("node:fs");
const path = require("node:path");
const { countTokens } = require("gpt-tokenizer/encoding/o200k_base");
const { startFixtures } = require("../fixtures/start");
const { LightEngine } = require("../src/light/engine");
const tokensModule = require("../src/tokens");

const PATHS = ["/docs/", "/docs/pricing", "/docs/api", "/shop/", "/shop/?page=2", "/shop/p/3", "/shop/cart", "/react/", "/vue/", "/svelte/", "/alpine/", "/htmx/", "/wc/", "/dyn/fetch-table", "/dyn/hebrew", "/dyn/jquery", "/dyn/accordion", "/dyn/modal", "/dyn/custom-select", "/trap/form", "/trap/overlay", "/trap/consent-wall", "/dyn/login", "/dyn/infinite"];
startFixtures().then(async (fixtures) => {
  const base = fixtures.base;
  const eng = new LightEngine();
  const texts = { map: [], html: [] };
  for (const p of PATHS) {
    const nav = await eng.navigate({ url: base + p });
    if (!nav.committed) continue;
    texts.map.push(eng.call("snapshot", {}).text);
    texts.html.push(eng.call("outerHTML"));
  }
  await eng.close();
  await fixtures.stop();
  // --real URL...: pages that took no part in the fit (needs network)
  const realAt = process.argv.indexOf("--real");
  const heldOut = [];
  if (realAt !== -1) {
    const eng2 = new LightEngine();
    for (const u of process.argv.slice(realAt + 1).filter((a) => /^https?:/.test(a))) {
      const nav = await eng2.navigate({ url: u });
      if (!nav.committed) continue;
      const map = eng2.call("snapshot", {}).text, html = eng2.call("outerHTML");
      heldOut.push({ url: u, map_ratio: +(tokensModule.estimateTokens(map) / countTokens(map)).toFixed(2), html_ratio: +(tokensModule.estimateTokens(html) / countTokens(html)).toFixed(2) });
    }
    await eng2.close();
  }
  const extra = process.argv.slice(2).filter((f) => fs.existsSync(f));
  for (const f of extra) texts[/\.html?$/.test(f) ? "html" : "map"].push(fs.readFileSync(f, "utf8"));
  const report = { tokenizer: "o200k_base", pages: PATHS.length, kinds: {} };
  for (const [kind, list] of Object.entries(texts)) {
    const rows = list.filter(Boolean).map((t) => ({ exact: countTokens(t), est: tokensModule.estimateTokens(t) }));
    const sumE = rows.reduce((a, r) => a + r.exact, 0), sumS = rows.reduce((a, r) => a + r.est, 0);
    const ratios = rows.map((r) => r.est / r.exact).sort((a, b) => a - b);
    report.kinds[kind] = { texts: rows.length, exact_tokens: sumE, estimated_tokens: sumS, total_error_pct: +((sumS / sumE - 1) * 100).toFixed(1), per_text_ratio: { min: +ratios[0].toFixed(2), median: +ratios[Math.floor(ratios.length / 2)].toFixed(2), max: +ratios[ratios.length - 1].toFixed(2) } };
  }
  if (heldOut.length) report.held_out_real_pages = heldOut;
  fs.writeFileSync(path.join(__dirname, "results", "token-estimate.json"), JSON.stringify(report, null, 1));
  console.log(JSON.stringify(report));
  setTimeout(() => process.exit(0), 20);
});
