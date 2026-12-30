"use strict";

const { createHash } = require("node:crypto");
const { JSDOM } = require("jsdom");

const SNAPSHOT_BUDGET = 400 * 1024;
const SENSITIVE = /pass(word|wd)?|secret|token|csrf|xsrf|api[_-]?key|auth|session|otp|one[_-]?time|cvv|cvc|ssn|\bpin\b|card[_-]?num|credit/i;
const SENSITIVE_AUTOCOMPLETE = /password|cc-|one-time-code/i;
const TRUNCATED = "<!--emet:truncated-->";
const PAGE_ACTIONS = new Set(["goto", "open", "navigate"]);
const CONTROL_ACTIONS = new Set(["click", "dblclick", "rightclick", "submit", "fill", "type", "select", "check", "uncheck", "clear"]);
const READ_TOOLS = new Set(["observe", "extract"]);
const RISKY_TOOLS = new Set(["click", "fill", "select", "press"]);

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
  return parent ? visibleText(parent) : "";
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
    return (el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("name") || el.id || "").trim();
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

function snapshotControls(html) {
  const dom = new JSDOM(html);
  const nodes = [...dom.window.document.querySelectorAll("a[href], button, input, select, textarea, [role='button'], [role='link'], [role='textbox'], [role='checkbox'], [role='combobox']")];
  return nodes.filter(isVisible).map(el => ({
    name: accessibleName(el),
    tag: el.tagName.toLowerCase(),
    type: (el.getAttribute("type") || "").toLowerCase(),
  })).filter(item => item.name);
}

function uniqueName(html, wanted) {
  const name = String(wanted || "").trim();
  if (!name) return null;
  const matches = snapshotControls(html).filter(item => item.name === name);
  return matches.length === 1 ? name : null;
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

function fitSnapshot({ url, html, action, task, budget = SNAPSHOT_BUDGET }) {
  const cleanUrl = redactUrl(url);
  let cleanHtml = dropNoise(redactHtml(html));
  if (!cleanHtml.trim()) cleanHtml = "<!--empty-->";
  let body = wireBody(cleanUrl, cleanHtml, action, task);
  if (fits(body, budget)) return { ...body, truncated: false };
  const controls = [];
  cleanHtml = cleanHtml.replace(/<(form|button|input|select|textarea|label|a|h[1-6])\b[\s\S]*?(?:<\/\1\s*>|\/>)/gi, (block) => {
    controls.push(block);
    return `<!--emet:keep${controls.length - 1}-->`;
  });
  let lo = 0, hi = cleanHtml.length, best = TRUNCATED;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = cleanHtml.slice(0, mid).replace(/<!--emet:keep(\d+)-->/g, (_, i) => controls[Number(i)] || "") + TRUNCATED;
    if (fits(wireBody(cleanUrl, candidate, action, task), budget)) {
      best = candidate;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  body = wireBody(cleanUrl, best, action, task);
  if (!fits(body, budget)) {
    const kept = controls.join("") + TRUNCATED;
    body = wireBody(cleanUrl, kept, action, task);
  }
  if (!fits(body, budget)) throw new RangeError("Cloud check exceeds snapshot budget");
  return { ...body, truncated: true };
}

function snapshotKey(body) {
  return createHash("sha256").update(JSON.stringify({
    url: body.url, html: body.html, task: body.task, action: body.action || null,
  })).digest("hex");
}

function pageFingerprint(url, html) {
  const text = dropNoise(html).replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, "").replace(/\s+/g, " ").trim();
  const controls = snapshotControls(html).map(item => item.name).sort().join("\n");
  return createHash("sha256").update(url + "\n" + controls + "\n" + text).digest("hex");
}

function clip(value, max) {
  const text = String(value || "").trim();
  if (!text) return undefined;
  return text.length > max ? text.slice(0, max) : text;
}

function actionPayload(type, resolved, html) {
  const action = { type: clip(type, 64) };
  const ref = resolved?.ref !== undefined && resolved?.ref !== null ? "@" + resolved.ref : undefined;
  const name = uniqueName(html, resolved?.name);
  if (ref) action.ref = clip(ref, 128);
  if (name) action.name = clip(name, 512);
  return action;
}

module.exports = {
  SNAPSHOT_BUDGET, PAGE_ACTIONS, CONTROL_ACTIONS, READ_TOOLS, RISKY_TOOLS,
  redactHtml, redactUrl, dropNoise, fitSnapshot, snapshotKey, pageFingerprint,
  snapshotControls, uniqueName, actionPayload, TRUNCATED,
};
