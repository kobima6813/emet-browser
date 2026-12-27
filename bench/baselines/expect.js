"use strict";
/* Expectation checks for the baseline runner — same semantics as emet's runner. */
const PAGE_KEYS = new Set(["url_contains", "url_matches", "url", "title_contains", "text", "no_text"]);
function checkValue(name, value, cond) {
  const fails = [];
  const c = cond !== null && typeof cond === "object" && !Array.isArray(cond) ? cond : { equals: cond };
  const str = value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
  const num = typeof value === "number" ? value : Number(String(str).replace(/[^0-9.+-eE]/g, ""));
  for (const [op, want] of Object.entries(c)) {
    if (op === "equals") { if (typeof want === "object" ? JSON.stringify(value) !== JSON.stringify(want) : String(str).trim() !== String(want).trim()) fails.push(`${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(value)}`); }
    else if (op === "contains") { if (!str.toLowerCase().includes(String(want).toLowerCase())) fails.push(`${name}: does not contain ${JSON.stringify(want)}`); }
    else if (op === "matches") { if (!new RegExp(want, "i").test(str)) fails.push(`${name}: does not match /${want}/`); }
    else if (op === "not_empty") { if (want && (value === null || value === undefined || str === "")) fails.push(`${name}: empty`); }
    else if (op === "length") { const len = Array.isArray(value) ? value.length : str.length; if (len !== want) fails.push(`${name}: length ${len} != ${want}`); }
    else if (op === "min_length") { const len = Array.isArray(value) ? value.length : str.length; if (len < want) fails.push(`${name}: length ${len} < ${want}`); }
    else if (op === "gt") { if (!(num > want)) fails.push(`${name}: not > ${want}`); }
    else if (op === "lt") { if (!(num < want)) fails.push(`${name}: not < ${want}`); }
    else fails.push(`${name}: unknown check ${op}`);
  }
  return fails;
}
async function checkExpectations(page, expect, result) {
  const fails = [];
  for (const [k, cond] of Object.entries(expect)) {
    if (PAGE_KEYS.has(k) && !(k in result)) {
      const url = page.url();
      if (k === "url_contains" && !url.includes(cond)) fails.push(`url ${url} does not contain ${cond}`);
      else if (k === "url_matches" && !new RegExp(cond).test(url)) fails.push(`url does not match ${cond}`);
      else if (k === "text" || k === "no_text") {
        for (const t of [].concat(cond)) {
          const has = await page.evaluate((s) => window.__bx ? window.__bx.hasText(s) : document.body.innerText.toLowerCase().includes(String(s).toLowerCase()), t).catch(() => false);
          if (k === "text" && !has) fails.push(`text not found: ${t}`);
          if (k === "no_text" && has) fails.push(`unexpected text: ${t}`);
        }
      }
    } else if (k in result) fails.push(...checkValue(k, result[k], cond));
    else fails.push(`${k}: nothing extracted`);
  }
  return fails;
}
module.exports = { checkExpectations, checkValue };
