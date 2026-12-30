"use strict";
/*
 * Inspect the original response once, outside the page. Only these fixed descriptions
 * go into the network log. Never retain a reply, echo its fields or retry a write.
 */
const MAX_JSON_BYTES = 256 * 1024;
const JSON_TYPE = /^(?:application|text)\/(?:[\w.-]+\+)?json\s*(?:;|$)/i;
const HTML_TYPE = /^(?:text\/html|application\/xhtml\+xml)\b/i;
const MARKUP = /^(?:\ufeff)?\s*<(?:!doctype\s|!--|html[\s>]|head[\s>]|body[\s>]|title[\s>]|meta\s|form[\s>]|main[\s>]|div[\s>]|section[\s>])/i;

/*
 * A write that is answered with a sign-in page was not carried out. The session ended, and the server (or a proxy
 * in front of it) sent the request to its sign-in form: "302 Found" to /login, then "200 OK" with a page of HTML.
 * A script that only looks at the status reads that as success and shows "Saved!".
 *
 * Two questions are asked of the reply, and both must point the same way:
 *   is it a sign-in page?   a password field, a heading or title that says "Sign in", a form that posts to a
 *                           sign-in address, words about an ended session
 *   is that all it is?      the address it came from is a sign-in address, the page names itself a sign-in page,
 *                           or there is little on it besides the form. A page with a small sign-in form in its
 *                           header is an ordinary page (that is how a form navigation run by script looks).
 * An HTML fragment that confirms the write ("<div>Saved</div>"), an empty body and a JSON reply are not touched.
 */
const SIGN_IN_WORDS = /\b(?:sign[\s-]?in|log[\s-]?in|log[\s-]?on|sign[\s-]?on|authenticat(?:e|ion)|single sign[\s-]?on)\b|\bSSO\b|התחבר|כניסה (?:למערכת|לחשבון)|הזדהות|iniciar sesi[oó]n|inicio de sesi[oó]n|se connecter|connexion|anmelden|einloggen|accedi|войти|вход в|登录|登入|ログイン|로그인|تسجيل الدخول/i;
const SESSION_OVER = /\b(?:session (?:has |is |was )?(?:expired|timed out|ended|no longer valid|invalid)|(?:been |were |are )(?:signed|logged) out|(?:sign|log) in (?:again|to continue|to proceed)|please (?:sign|log) in|(?:must|need to|have to) (?:sign|log) in|not (?:signed|logged) in|authentication (?:is )?required|re-?authenticate)\b|פג תוקף ה?(?:חיבור|סשן|הפעלה|כניסה)|(?:יש|נא|עליך) להתחבר(?: מחדש)?/i;
const SIGN_IN_PATH = /(?:^|\/)(?:log[-_]?in|log[-_]?on|sign[-_]?in|sign[-_]?on|sso|auth|authenticate|session\/new|sessions\/new|users\/sign_in|accounts?\/login|j_security_check)(?:\.[a-z0-9]+)?\/?$/i;
const HAND_OFF_PATH = /(?:^|\/)(?:oauth2?|authorize|authorise|saml2?|adfs|openid-connect|oidc|cas|idp)(?:\/|$)/i;
const HAND_OFF_KEYS = /[?&](?:client_id|response_type|redirect_uri|samlrequest|relaystate|wtrealm|returnto|return_to|next|continue|service)=/i;
const SIGN_IN_FORM = /<form\b[^>]*\baction\s*=\s*["']?[^"'\s>]*?(?:log[-_]?in|log[-_]?on|sign[-_]?in|sign[-_]?on|sso|authenticate|sessions?(?:\/|["'\s>?]|$)|j_security_check|oauth2?\/|saml)/i;
const PASSWORD_FIELD = /<input\b[^>]*\btype\s*=\s*["']?password\b/i;
const OTHER_PROVIDER = /\b(?:sign|log|continue) (?:in |on )?with (?:google|microsoft|apple|github|facebook|okta|sso|saml|your (?:company|work|organi[sz]ation|school)\b)/i;

/** Is this address one that only serves signing in? */
function signInAddress(url) {
  try {
    const u = new URL(url);
    if (SIGN_IN_PATH.test(u.pathname)) return true;
    return HAND_OFF_PATH.test(u.pathname) && HAND_OFF_KEYS.test(u.search);
  } catch {
    return false;
  }
}

const plain = (html) => html.replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, " ").replace(/<[^>]*>/g, " ").replace(/&(?:nbsp|#160);/gi, " ").replace(/\s+/g, " ").trim();

/** How much the page says outside the form that asks for the password. */
const FORM_BLOCK = /<form\b[^>]*>[\s\S]*?<\/form\s*>/gi;
const besidesTheForm = (html) => plain(html.slice(0, 131072).replace(FORM_BLOCK, (block) => (PASSWORD_FIELD.test(block) ? " " : block))).length;

/**
 * What kind of sign-in page this HTML is, or null.
 * @param {string} html      the reply (at most the inspection limit of it)
 * @param {string} url       the address that answered (the last hop of a redirect)
 * @param {boolean} redirected  the write was sent on to this address
 */
function signInPage(html, url, redirected) {
  const head = html.slice(0, 16384);
  const isDocument = /<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]|<title[\s>]/i.test(head);
  const title = plain((/<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(html) || [])[1] || "");
  const heading = plain((/<h[12]\b[^>]*>([\s\S]{0,400}?)<\/h[12]>/i.exec(html) || [])[1] || "");
  const named = (title.length <= 120 && SIGN_IN_WORDS.test(title)) || (heading.length <= 120 && SIGN_IN_WORDS.test(heading));
  const password = PASSWORD_FIELD.test(html);
  const form = SIGN_IN_FORM.test(html);
  const address = signInAddress(url);
  const text = plain(html.slice(0, 131072));
  const thin = text.length <= 1200; // a short page
  const over = SESSION_OVER.test(text.slice(0, 4000));
  // A page that does not call itself a sign-in page, at an address that does not say so either: the form has to
  // be all there is. A short catalogue or cart with a sign-in form in its header says more than that besides it.
  const lone = thin && besidesTheForm(html) <= 600;
  if (password && (named || address || (over && thin) || (form && lone))) return "a sign-in form";
  if (redirected && address && (isDocument || named || form)) return "a page at a sign-in address";
  if (over && thin && (isDocument || form) && (named || form || /<a\b[^>]*\bhref\s*=\s*["'][^"']*(?:log[-_]?in|sign[-_]?in|sso|auth)\b/i.test(html))) return "a notice that the session has ended";
  if (named && thin && (form || OTHER_PROVIDER.test(text))) return "a sign-in page";
  return null;
}

function wantsBody(rec) {
  if (rec.kind !== "fetch" && rec.kind !== "xhr" && rec.kind !== "document") return false;
  if (!rec.redirectedWrite && /^(GET|HEAD|OPTIONS)$/i.test(rec.method)) return false;
  if (rec.status < 200 || rec.status >= 300 || rec.status === 204 || rec.status === 205) return false;
  // Some endpoints omit Content-Type or return JSON as ordinary text.
  return !rec.contentType || JSON_TYPE.test(rec.contentType) || /^(?:text\/|application\/(?:octet-stream|javascript|xhtml\+xml)\b)/i.test(rec.contentType);
}

/** A page of HTML is looked at for one thing only (a sign-in form), and that stands at its top: a prefix is enough. */
const htmlReply = (rec) => HTML_TYPE.test(String(rec.contentType || ""));

function unchecked(rec, why) {
  if (JSON_TYPE.test(rec.contentType)) rec.jsonUnchecked = why;
}

function nonempty(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "string") return Boolean(value.trim());
  if (value && typeof value === "object") return Object.keys(value).length > 0;
  return Boolean(value);
}

// POST also carries searches and filters. A status can describe the records
// returned, especially when the response itself is an identified record.
function identifiedRecord(item) {
  return item != null && typeof item === "object" && (item.id != null || item.uuid != null);
}

function failureStatus(value) {
  if (typeof value.status !== "string" || !/^(error|fail|failed|failure)$/i.test(value.status)) return false;
  if (value.ok === true || value.success === true || identifiedRecord(value)) return false;
  // An explicit error can carry partial results. Scalar items aren't evidence
  // of success. Preserve identified domain records when no diagnostic is given.
  if (/^error$/i.test(value.status)) {
    if (value.message || value.reason || value.code || value.detail || value.details) return true;
    if (identifiedRecord(value.data) || identifiedRecord(value.result)) return false;
    return !Object.values(value).some(items =>
      Array.isArray(items) && items.length > 0 && items.every(identifiedRecord));
  }
  // "failed" and similar statuses are common filters. Require a status-only
  // or diagnostic response before inferring a failure from these words.
  return Object.keys(value).every(key =>
    /^(status|message|reason|code|detail|details|error|errors|timestamp|request_?id|trace_?id)$/i.test(key) ||
    ((key === "data" || key === "result") && value[key] === null));
}

function failure(value, type) {
  // Only inspect response envelopes. A nested record (e.g. a saved log entry)
  // may legitimately contain fields named "error", "ok" or "status".
  if (!value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    const batch = value.every((item) => item && typeof item === "object" && ("data" in item || "errors" in item));
    return batch && value.some((item) => Array.isArray(item.errors) && item.errors.length) ? "JSON batch contains non-empty errors" : null;
  }
  if (value.ok === false) return "JSON ok=false";
  if (value.success === false) return "JSON success=false";
  if (nonempty(value.error)) return "JSON contains a non-empty error field";
  if (Array.isArray(value.errors) && value.errors.length) return "JSON contains a non-empty errors array";
  if (value.errors && typeof value.errors === "object" && Object.values(value.errors).some(nonempty)) return "JSON contains non-empty errors";
  if (failureStatus(value)) return "JSON status indicates failure";
  if (/^application\/problem\+json\b/i.test(type) && Number.isInteger(value.status) && value.status >= 400 && value.status < 600)
    return "JSON problem response indicates failure";
  return null;
}

function inspectBody(rec, body) {
  const size = typeof body === "string" ? Buffer.byteLength(body) : body?.byteLength || 0;
  const html = htmlReply(rec);
  if (size > MAX_JSON_BYTES && !html) return unchecked(rec, "JSON response exceeds the inspection limit");
  // Some APIs send a successful empty 200 with their usual JSON header.
  // An observed EOF is different from a missing body or malformed JSON.
  if (!size) return body == null ? unchecked(rec, "JSON response unavailable") : undefined;
  const text = (typeof body === "string" ? (html ? body.slice(0, MAX_JSON_BYTES) : body) : Buffer.from(body.buffer, body.byteOffset, Math.min(size, MAX_JSON_BYTES)).toString("utf8")).trimStart();
  if (!JSON_TYPE.test(rec.contentType) && (html || MARKUP.test(text))) {
    // The answer to a write made by script is a page. Only a navigation is judged by the page it lands on.
    if (rec.kind === "fetch" || rec.kind === "xhr") {
      const kind = signInPage(text, rec.url, Boolean(rec.redirected));
      if (kind) rec.authPage = kind;
    }
    return;
  }
  if (!JSON_TYPE.test(rec.contentType) && text[0] !== "{" && text[0] !== "[") return;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return unchecked(rec, "invalid JSON response");
  }
  const reason = failure(value, rec.contentType);
  if (reason) rec.jsonFailure = reason;
}

module.exports = { MAX_JSON_BYTES, wantsBody, inspectBody, unchecked, htmlReply, signInPage, signInAddress };
