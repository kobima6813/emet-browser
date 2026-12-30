"use strict";

const { createHash } = require("node:crypto");
const { JSDOM } = require("jsdom");

const SNAPSHOT_BUDGET = 400 * 1024;
const CHUNK_CAP = 6;
const CHUNK_OVERLAP = 32 * 1024;
const SENSITIVE = /pass(word|wd)?|secret|token|csrf|xsrf|api[_-]?key|auth|session|otp|one[_-]?time|cvv|cvc|ssn|\bpin\b|card[_-]?num|credit/i;
const SENSITIVE_AUTOCOMPLETE = /password|cc-|one-time-code/i;
const SENSITIVE_WORDING = /\b(?:pay|payment|delete|remove|transfer|withdraw|purchase|buy|subscribe|unsubscribe|confirm|password|account|wire|checkout)\b/i;
const TRUNCATED = "<!--emet:truncated-->";
const PAGE_ACTIONS = new Set(["goto", "open", "navigate"]);
const CONTROL_ACTIONS = new Set(["click", "dblclick", "rightclick", "submit", "fill", "type", "select", "check", "uncheck", "clear"]);
const READ_TOOLS = new Set(["observe", "extract"]);
const RISKY_TOOLS = new Set(["click", "fill", "select", "press"]);
const COUNTER_HINT = /count|counter|timer|clock|views|likes|elapsed/i;

function attrMap(tag) {
  const out = Object.create(null);
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match;
  const inner = tag.replace(/^<\/?[a-z0-9:-]+/i, "").replace(/\/?>$/, "");
  while ((match = re.exec(inner))) {
    out[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return out;
}

function sensitiveControl(attrs) {
  const type = String(attrs.type || "text").toLowerCase();
  if (type === "password" || type === "hidden") return true;
  if (SENSITIVE_AUTOCOMPLETE.test(attrs.autocomplete || "")) return true;
  return SENSITIVE.test([attrs.name, attrs.id, attrs.autocomplete].filter(Boolean).join(" "));
}

function redactInput(tag) {
  const attrs = attrMap(tag);
  if (!sensitiveControl(attrs) || !/\svalue\s*=/i.test(tag)) return tag;
  return tag.replace(/\svalue\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, ' value=""');
}

function redactTextarea(open, body, close) {
  return sensitiveControl(attrMap(open)) ? open + close : open + body + close;
}

function redactHtml(html) {
  return String(html || "")
    .replace(/<input\b[^>]*>/gi, redactInput)
    .replace(/(<textarea\b[^>]*>)([\s\S]*?)(<\/textarea\s*>)/gi, redactTextarea);
}

function redactUrl(value) {
  const url = new URL(value);
  url.username = "";
  url.password = "";
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (SENSITIVE.test(key) || /^(code|state|sig|signature|access_token|refresh_token|id_token)$/i.test(key)) {
      url.searchParams.set(key, "redacted");
    }
  }
  return url.href;
}

function dropNoise(html) {
  return String(html || "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, "")
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, "")
    .replace(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
}

function hidingStyle(value) {
  return /display\s*:\s*none|visibility\s*:\s*hidden/i.test(value || "");
}

function preserveIconNames(document) {
  for (const el of document.querySelectorAll("button, a, summary, [role='button'], [role='link']")) {
    if (accessibleName(el)) continue;
    const icon = el.querySelector("[aria-label], [title], img[alt], svg[aria-label], svg title");
    const name = icon && (icon.getAttribute("aria-label") || icon.getAttribute("title") || icon.getAttribute("alt") || icon.textContent || "");
    if (name && name.trim()) el.setAttribute("aria-label", name.trim());
  }
}

function compactHtml(html) {
  const source = redactHtml(html);
  const dom = new JSDOM(source);
  const document = dom.window.document;
  preserveIconNames(document);
  for (const node of [...document.querySelectorAll("script, style, noscript, svg, link[rel='stylesheet']")]) node.remove();
  for (const el of [...document.querySelectorAll("*")]) {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (name === "style") {
        if (!hidingStyle(attr.value)) el.removeAttribute(attr.name);
        continue;
      }
      if (name === "class") {
        const kept = attr.value.split(/\s+/).filter(token => /hidden|sr-only|visually|collapse|invisible/i.test(token));
        if (kept.length) el.setAttribute("class", kept.join(" "));
        else el.removeAttribute("class");
        continue;
      }
      if (name.startsWith("data-") && !/hidden|visible|state|toggle|menu|modal|open/i.test(name)) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (/^(width|height|align|bgcolor|color|border|cellpadding|cellspacing|valign|nowrap|frame|rules)$/i.test(name)) {
        el.removeAttribute(attr.name);
      }
    }
  }
  const walker = document.createTreeWalker(document.body || document.documentElement, 4);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  for (const node of texts) node.textContent = node.textContent.replace(/\s+/g, " ");
  return dropNoise("<!DOCTYPE html>" + document.documentElement.outerHTML);
}

function visibleText(node) {
  return String(node?.textContent || "").replace(/\s+/g, " ").trim();
}

function cssEscape(value) {
  return String(value).replace(/[^a-zA-Z0-9_-]/g, ch => "\\" + ch);
}

function labelText(el) {
  if (el.id) {
    const label = el.ownerDocument.querySelector(`label[for="${cssEscape(el.id)}"]`);
    if (label) return visibleText(label);
  }
  const parent = el.closest("label");
  if (!parent) return "";
  const clone = parent.cloneNode(true);
  for (const child of clone.querySelectorAll("input,select,textarea,button")) child.remove();
  return visibleText(clone);
}

function accessibleName(el) {
  const labelled = el.getAttribute("aria-labelledby");
  if (labelled) {
    const text = labelled.split(/\s+/).map(id => visibleText(el.ownerDocument.getElementById(id))).join(" ").trim();
    if (text) return text;
  }
  const aria = (el.getAttribute("aria-label") || "").trim();
  if (aria) return aria;
  const tag = el.tagName.toLowerCase();
  if (tag === "input" || tag === "select" || tag === "textarea") {
    const type = (el.getAttribute("type") || "text").toLowerCase();
    if (tag === "input" && /^(button|submit|reset)$/.test(type)) return (el.getAttribute("value") || (type === "submit" ? "Submit" : type)).trim();
    const labelledBy = labelText(el);
    if (labelledBy) return labelledBy;
    const placeholder = (el.getAttribute("placeholder") || "").trim();
    if (placeholder) return placeholder;
    const title = (el.getAttribute("title") || "").trim();
    if (title) return title;
    const prev = el.previousElementSibling;
    if (prev && !prev.querySelector("input,select,textarea,button") && visibleText(prev) && visibleText(prev).length <= 60) {
      return visibleText(prev);
    }
    return (el.getAttribute("name") || el.id || "").trim();
  }
  if (tag === "summary") return visibleText(el) || (el.getAttribute("title") || "").trim();
  return visibleText(el) || (el.getAttribute("title") || el.getAttribute("alt") || "").trim();
}

function isVisible(el) {
  if (!el || el.hidden) return false;
  if ((el.getAttribute("type") || "").toLowerCase() === "hidden") return false;
  if (el.getAttribute("aria-hidden") === "true") return false;
  const style = (el.getAttribute("style") || "").toLowerCase();
  return !/display\s*:\s*none|visibility\s*:\s*hidden/.test(style);
}

function controlNodes(html) {
  const dom = new JSDOM(html);
  const nodes = [...dom.window.document.querySelectorAll("a[href], button, summary, input, select, textarea, [role='button'], [role='link'], [role='textbox'], [role='checkbox'], [role='combobox'], [role='searchbox']")];
  return { dom, nodes: nodes.filter(isVisible) };
}

function snapshotControls(html) {
  return controlNodes(html).nodes.map(el => ({
    name: accessibleName(el),
    tag: el.tagName.toLowerCase(),
    type: (el.getAttribute("type") || "").toLowerCase(),
    href: el.getAttribute("href") || "",
    id: el.id || "",
  })).filter(item => item.name);
}

function uniqueName(html, wanted) {
  const name = String(wanted || "").trim();
  if (!name) return null;
  const matches = snapshotControls(html).filter(item => item.name === name);
  return matches.length === 1 ? name : null;
}

function identifyTarget(nodes, target) {
  const name = String(target?.name || "").trim();
  const tag = String(target?.tag || "").toLowerCase();
  let matches = nodes.filter(el => accessibleName(el) === name);
  if (tag) {
    const tagged = matches.filter(el => el.tagName.toLowerCase() === tag);
    if (tagged.length) matches = tagged;
  }
  if (target?.id) {
    const byId = matches.filter(el => el.id === target.id);
    if (byId.length === 1) return byId[0];
  }
  if (target?.href) {
    const byHref = matches.filter(el => (el.getAttribute("href") || "") === target.href);
    if (byHref.length === 1) return byHref[0];
  }
  if (Number.isInteger(target?.nameIndex) && matches[target.nameIndex]) return matches[target.nameIndex];
  return matches.length === 1 ? matches[0] : null;
}

function disambiguateHtml(html, target) {
  const name = String(target?.name || "").trim();
  if (!name) return { html, name: null };
  if (uniqueName(html, name) === name) return { html, name };
  const { dom, nodes } = controlNodes(html);
  const chosen = identifyTarget(nodes, target);
  if (!chosen) return { html, name: null };
  let n = 2;
  for (const el of nodes) {
    if (el === chosen || accessibleName(el) !== name) continue;
    el.setAttribute("aria-label", name + " (other " + n++ + ")");
  }
  const next = "<!DOCTYPE html>" + dom.window.document.documentElement.outerHTML;
  return { html: next, name: uniqueName(next, name) === name ? name : null };
}

function sameSite(pageUrl, href) {
  try {
    const page = new URL(pageUrl);
    const dest = new URL(href, pageUrl);
    if (!/^https?:$/.test(dest.protocol)) return false;
    return dest.hostname === page.hostname;
  } catch {
    return false;
  }
}

function lowRiskFallback(tool, target, pageUrl) {
  if (!target) return false;
  if (SENSITIVE_WORDING.test(target.name || "") || SENSITIVE_WORDING.test(target.href || "") || SENSITIVE_WORDING.test(target.formAction || "")) {
    return false;
  }
  if (tool === "click" && (target.tag === "a" || target.role === "link")) {
    if (target.inForm) return false;
    if (!target.href || /^(javascript:|data:|#)/i.test(target.href)) return false;
    return sameSite(pageUrl, target.href);
  }
  const search = target.inputType === "search" || target.role === "searchbox" || /search/i.test(target.name || "");
  if ((tool === "click" || tool === "submit" || tool === "press") && search && target.inForm) {
    const method = String(target.formMethod || "get").toLowerCase();
    if (method !== "get") return false;
    return !target.formAction || sameSite(pageUrl, target.formAction);
  }
  return false;
}

function focusHtml(html, target) {
  const { dom, nodes } = controlNodes(html);
  const chosen = identifyTarget(nodes, target);
  if (!chosen) return html;
  const form = chosen.closest("form");
  const root = form || chosen.closest("nav, main, section, article, header, footer") || chosen.parentElement || chosen;
  const title = dom.window.document.title ? "<title>" + dom.window.document.title + "</title>" : "";
  return "<!DOCTYPE html><html><head>" + title + "</head><body>" + root.outerHTML + "</body></html>";
}

function wireBody(url, html, action, task) {
  const body = { url, html };
  if (task) body.task = task;
  if (action) {
    body.action = { type: action.type };
    if (action.ref) body.action.ref = action.ref;
    if (action.name) body.action.name = action.name;
  }
  return body;
}

function fits(body, budget) {
  return Buffer.byteLength(JSON.stringify(body)) <= budget;
}

function cleanHtml(html) {
  const cleaned = compactHtml(html);
  return cleaned.trim() ? cleaned : "<!--empty-->";
}

function splitOversized(part, budget) {
  if (Buffer.byteLength(part) <= budget / 2) return [part];
  const pieces = [];
  let rest = part;
  const size = Math.max(1024, Math.floor(budget / 3));
  while (rest.length) {
    pieces.push(rest.slice(0, size));
    rest = rest.slice(Math.max(1, size - Math.floor(CHUNK_OVERLAP / 4)));
    if (pieces.length > 40) break;
  }
  return pieces;
}

function splitElements(html) {
  const dom = new JSDOM(html);
  const root = dom.window.document.body || dom.window.document.documentElement;
  const parts = [...root.childNodes].flatMap(node => splitOversized(node.outerHTML || node.textContent || "", SNAPSHOT_BUDGET)).filter(Boolean);
  return parts.length ? parts : [html];
}

function takeOverlap(parts, end, overlap) {
  let size = 0;
  let start = end;
  while (start > 0 && size < overlap) {
    start--;
    size += Buffer.byteLength(parts[start]);
  }
  return start;
}

function fitSnapshot({ url, html, action, task, budget = SNAPSHOT_BUDGET }) {
  const chunks = snapshotChunks({ url, html, action, task, budget });
  return { ...chunks[0], truncated: chunks.length > 1 || chunks[0].truncated, chunks };
}

function snapshotChunks({ url, html, action, task, budget = SNAPSHOT_BUDGET }) {
  const cleanUrl = redactUrl(url);
  const cleaned = cleanHtml(html);
  const first = wireBody(cleanUrl, cleaned, action, task);
  if (fits(first, budget)) return [{ ...first, truncated: false }];
  const parts = splitElements(cleaned);
  const chunks = [];
  let index = 0;
  while (index < parts.length && chunks.length < CHUNK_CAP) {
    const start = chunks.length ? takeOverlap(parts, index, CHUNK_OVERLAP) : 0;
    let end = index;
    let html = "";
    while (end < parts.length) {
      const next = html + parts[end];
      const body = wireBody(cleanUrl, next, chunks.length ? undefined : action, task);
      if (!fits(body, budget) && html) break;
      html = next;
      end++;
      if (!fits(wireBody(cleanUrl, html, chunks.length ? undefined : action, task), budget)) break;
    }
    if (!html) throw new RangeError("Cloud check exceeds snapshot budget");
    chunks.push({
      ...wireBody(cleanUrl, html, chunks.length ? undefined : action, task),
      truncated: end < parts.length,
    });
    if (end <= index) throw new RangeError("Cloud check exceeds snapshot budget");
    index = end;
  }
  if (index < parts.length) throw new RangeError("Page content exceeds the cloud check chunk cap");
  return chunks;
}

function snapshotKey(body) {
  return createHash("sha256").update(JSON.stringify({
    url: body.url, html: body.html, task: body.task, action: body.action || null,
  })).digest("hex");
}

function coverageText(html) {
  const { dom } = controlNodes(cleanHtml(html));
  for (const el of [...dom.window.document.querySelectorAll("*")]) {
    const hint = [el.id, el.className, el.getAttribute("aria-label"), el.getAttribute("role")].join(" ");
    if (COUNTER_HINT.test(hint) && /^\d+$/.test(visibleText(el))) el.textContent = "#";
  }
  return visibleText(dom.window.document.body || dom.window.document.documentElement)
    .replace(/\b\d{1,2}:\d{2}:\d{2}\b|\b\d{1,2}:\d{2}\b/g, "")
    .replace(/\b\d+\s*(?:ms|s|sec|secs|seconds)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function coveredBy(checked, current) {
  if (!checked) return false;
  if (checked === current) return true;
  return current.split(/(?<=[.!?])\s+|\n+/).every(part => !part || checked.includes(part));
}

function pageFingerprint(url, html) {
  return createHash("sha256").update(url + "\n" + coverageText(html)).digest("hex");
}

function clip(value, max) {
  const text = String(value || "").trim();
  if (!text) return undefined;
  return text.length > max ? text.slice(0, max) : text;
}

function actionPayload(type, resolved, html) {
  const focused = focusHtml(html, resolved);
  const prepared = disambiguateHtml(focused, resolved);
  const fallback = prepared.name ? prepared : disambiguateHtml(html, resolved);
  const action = { type: clip(type, 64) };
  const ref = resolved?.ref !== undefined && resolved?.ref !== null ? "@" + resolved.ref : undefined;
  if (ref) action.ref = clip(ref, 128);
  if (fallback.name) action.name = clip(fallback.name, 512);
  return { action, html: fallback.html, name: fallback.name };
}

module.exports = {
  SNAPSHOT_BUDGET, CHUNK_CAP, CHUNK_OVERLAP, PAGE_ACTIONS, CONTROL_ACTIONS, READ_TOOLS, RISKY_TOOLS,
  redactHtml, redactUrl, dropNoise, compactHtml, fitSnapshot, snapshotChunks, snapshotKey, pageFingerprint,
  snapshotControls, uniqueName, actionPayload, disambiguateHtml, lowRiskFallback, focusHtml,
  coverageText, coveredBy, accessibleName, TRUNCATED,
};
