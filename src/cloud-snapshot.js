"use strict";

const { createHash } = require("node:crypto");
const { REQUEST_LIMIT } = require("./cloud");

const SENSITIVE = /pass(word|wd)?|secret|token|csrf|xsrf|api[_-]?key|auth|session|otp|one[_-]?time|cvv|cvc|ssn|\bpin\b|card[_-]?num|credit/i;
const SENSITIVE_AUTOCOMPLETE = /password|cc-|one-time-code/i;
const TRUNCATED = "<!--emet:truncated-->";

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

function fits(body) {
  return body.html.length <= REQUEST_LIMIT && Buffer.byteLength(JSON.stringify(body)) <= REQUEST_LIMIT;
}

function fitSnapshot({ url, html, action, task }) {
  const cleanUrl = redactUrl(url);
  let cleanHtml = redactHtml(html);
  if (!cleanHtml.trim()) cleanHtml = "<!--empty-->";
  let body = wireBody(cleanUrl, cleanHtml, action, task);
  if (fits(body)) return { ...body, truncated: false };
  cleanHtml = cleanHtml.replace(/<!--[\s\S]*?-->/g, "");
  body = wireBody(cleanUrl, cleanHtml || "<!--empty-->", action, task);
  if (fits(body)) return { ...body, truncated: true };
  let lo = 0, hi = cleanHtml.length, best = TRUNCATED;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = cleanHtml.slice(0, mid) + TRUNCATED;
    if (fits(wireBody(cleanUrl, candidate, action, task))) {
      best = candidate;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  body = wireBody(cleanUrl, best, action, task);
  if (!fits(body)) throw new RangeError("Cloud check exceeds 1 MiB");
  return { ...body, truncated: true };
}

function snapshotKey(body) {
  return createHash("sha256").update(JSON.stringify({
    url: body.url, html: body.html, task: body.task, action: body.action,
  })).digest("hex");
}

function clip(value, max) {
  const text = String(value || "").trim();
  if (!text) return undefined;
  return text.length > max ? text.slice(0, max) : text;
}

function actionPayload(type, resolved, target) {
  const action = { type: clip(type, 64) };
  const ref = resolved?.ref !== undefined && resolved?.ref !== null ? "@" + resolved.ref : clip(target, 128);
  const name = clip(resolved?.name, 512);
  if (ref) action.ref = ref;
  if (name) action.name = name;
  return action;
}

module.exports = { redactHtml, redactUrl, fitSnapshot, snapshotKey, actionPayload, TRUNCATED };
