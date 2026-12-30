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

function svgAgentText(svg) {
  const bits = [];
  const label = (svg.getAttribute("aria-label") || svg.getAttribute("title") || "").trim();
  if (label) bits.push(label);
  for (const node of svg.querySelectorAll("text, title, desc, foreignObject, [aria-label]")) {
    const aria = (node.getAttribute("aria-label") || "").trim();
    if (aria) bits.push(aria);
    const text = String(node.textContent || "").replace(/\s+/g, " ").trim();
    if (text) bits.push(text);
  }
  return [...new Set(bits)].join(" ");
}

function dropNoise(html) {
  const source = String(html || "");
  if (!/<(?:svg|noscript|template|iframe)\b/i.test(source)) {
    return source
      .replace(/<script\b[\s\S]*?<\/script>/gi, "")
      .replace(/<style\b[\s\S]*?<\/style>/gi, "")
      .replace(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "");
  }
  const dom = new JSDOM(source);
  const document = dom.window.document;
  for (const node of [...document.querySelectorAll("script, style, link[rel='stylesheet']")]) node.remove();
  for (const svg of [...document.querySelectorAll("svg")]) {
    const span = document.createElement("span");
    span.textContent = svgAgentText(svg);
    svg.replaceWith(span);
  }
  for (const node of [...document.querySelectorAll("noscript, template")]) {
    const span = document.createElement("span");
    const source = node.tagName === "TEMPLATE" ? node.content?.textContent || node.innerHTML : node.textContent;
    span.textContent = String(source || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    node.replaceWith(span);
  }
  for (const frame of document.querySelectorAll("iframe[srcdoc]")) {
    const span = document.createElement("span");
    span.textContent = String(frame.getAttribute("srcdoc") || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    frame.append(span);
  }
  const walker = document.createTreeWalker(document, 128);
  const comments = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  for (const comment of comments) comment.remove();
  return "<!DOCTYPE html>" + document.documentElement.outerHTML;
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
  const nodes = [...dom.window.document.querySelectorAll("a[href], button, input, select, textarea, [role='button'], [role='link'], [role='textbox'], [role='checkbox'], [role='combobox']")];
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
  if (tool !== "click") return false;
  if (!target || (target.tag !== "a" && target.role !== "link")) return false;
  if (target.inForm) return false;
  if (!target.href || /^(javascript:|data:|#)/i.test(target.href)) return false;
  if (SENSITIVE_WORDING.test(target.name || "") || SENSITIVE_WORDING.test(target.href)) return false;
  return sameSite(pageUrl, target.href);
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

let cleanCache = { raw: null, cleaned: null };
let coverageCache = { raw: null, text: null };

function cleanHtml(html) {
  if (html === cleanCache.raw) return cleanCache.cleaned;
  const cleaned = dropNoise(redactHtml(html));
  const value = cleaned.trim() ? cleaned : "<!--empty-->";
  cleanCache = { raw: html, cleaned: value };
  return value;
}

function jsonContentBytes(value) {
  let extra = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) extra += 1;
    else if (code < 0x20) extra += 5;
  }
  return Buffer.byteLength(value) + extra + 2;
}

function bodyBytes(url, html, action, task) {
  const empty = Buffer.byteLength(JSON.stringify(wireBody(url, "", action, task)));
  return empty - 2 + jsonContentBytes(html);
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

let domCache = { cleaned: null, dom: null, parts: null };

function parsedClean(html) {
  if (domCache.cleaned === html) return domCache;
  const dom = new JSDOM(html);
  const root = dom.window.document.body || dom.window.document.documentElement;
  const parts = [...root.childNodes].flatMap(node => splitOversized(node.outerHTML || node.textContent || "", SNAPSHOT_BUDGET)).filter(Boolean);
  domCache = { cleaned: html, dom, parts: parts.length ? parts : [html] };
  return domCache;
}

function splitElements(html) {
  return parsedClean(html).parts;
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
    let end = start;
    let html = "";
    let htmlBytes = 2;
    const chunkAction = chunks.length ? undefined : action;
    const baseBytes = bodyBytes(cleanUrl, "", chunkAction, task) - 2;
    while (end < parts.length) {
      const partBytes = jsonContentBytes(parts[end]) - 2;
      if (html && end >= index && baseBytes + htmlBytes + partBytes > budget) break;
      html += parts[end];
      htmlBytes += partBytes;
      end++;
    }
    if (end <= index) {
      html = parts[index];
      end = index + 1;
    }
    if (!html || baseBytes + htmlBytes > budget) {
      throw new RangeError("Cloud check exceeds snapshot budget");
    }
    chunks.push({
      ...wireBody(cleanUrl, html, chunkAction, task),
      truncated: end < parts.length,
    });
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

function coverageFrom(root) {
  let out = "";
  const walk = node => {
    if (node.nodeType === 3) {
      out += node.nodeValue;
      return;
    }
    if (node.nodeType !== 1) return;
    const hint = [node.id, node.className, node.getAttribute("aria-label"), node.getAttribute("role")].join(" ");
    if (COUNTER_HINT.test(hint) && /^\d+$/.test(visibleText(node))) {
      out += "#";
      return;
    }
    for (const child of node.childNodes) walk(child);
  };
  walk(root);
  return out
    .replace(/\b\d{1,2}:\d{2}:\d{2}\b|\b\d{1,2}:\d{2}\b/g, "")
    .replace(/\b\d+\s*(?:ms|s|sec|secs|seconds)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function coverageText(html) {
  if (html === coverageCache.raw) return coverageCache.text;
  const cleaned = cleanHtml(html);
  const { dom } = parsedClean(cleaned);
  const text = coverageFrom(dom.window.document.body || dom.window.document.documentElement);
  coverageCache = { raw: html, text };
  return text;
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
  const prepared = disambiguateHtml(html, resolved);
  const action = { type: clip(type, 64) };
  const ref = resolved?.ref !== undefined && resolved?.ref !== null ? "@" + resolved.ref : undefined;
  if (ref) action.ref = clip(ref, 128);
  if (prepared.name) action.name = clip(prepared.name, 512);
  return { action, html: prepared.html, name: prepared.name };
}

module.exports = {
  SNAPSHOT_BUDGET, CHUNK_CAP, CHUNK_OVERLAP, PAGE_ACTIONS, CONTROL_ACTIONS, READ_TOOLS, RISKY_TOOLS,
  redactHtml, redactUrl, dropNoise, fitSnapshot, snapshotChunks, snapshotKey, pageFingerprint,
  snapshotControls, uniqueName, actionPayload, disambiguateHtml, lowRiskFallback,
  coverageText, coveredBy, accessibleName, TRUNCATED,
};
