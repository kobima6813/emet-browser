"use strict";
/*
 * Page-state classification: is this the page the agent asked for, or a wall in front of it?
 * Deterministic rules over the HTTP status and DOM facts collected by the in-page library.
 */
const ERROR_WORDS = /\b(error|errors|failed|failure|fail|invalid|incorrect|wrong|denied|unable|cannot|can't|couldn't|could not|not found|required|is required|must be|must not|try again|expired|unavailable|too (short|long|many|few)|doesn't match|does not match|not allowed|forbidden|unauthori[sz]ed|out of stock|sold out|declined|rejected|problem|oops|not valid|a valid|please (enter|select|choose|provide|fill|check|confirm|correct|complete)|do(es)? not match|don't match|already (exists|taken|in use|registered))\b|שגיאה|נכשל|נכשלה|לא תקין|לא תקינה|שגוי|שגויה|חובה|נסה שוב|נסו שוב|אזל המלאי|לא נמצא|אינו תקין/i;
const SUCCESS_WORDS = /\b(success|successful|successfully|saved|added|thank you|thanks|done|sent|updated|created|welcome|confirmed|complete|completed|submitted|subscribed|copied|logged in|signed in)\b|נשמר|נוסף|תודה|בהצלחה|הושלם|נשלח|עודכן|ברוכים הבאים/i;
const LOADING_WORDS = /^(loading|please wait|saving|submitting|sending|processing|working|searching|טוען|שומר|שולח|מעבד)\b[\s.…]*$/i;

function classifyPage(info, s) {
  const status = (info && info.status) || 0;
  const out = { kind: "ok", http_status: status };
  // A browser-generated connection error can have a title, text and controls.
  // It is still a failed navigation, even without an HTTP response.
  if (info?.navigationError) {
    const { code, message } = info.navigationError;
    if (code === "blocked_page") return { ...out, kind: "blocked", reason: status === 429 ? "rate_limited" : "access_denied", detail: message };
    return { ...out, kind: "error", reason: code || "navigation_failed", detail: message };
  }
  if (!s) return out;
  const thin = s.textLength < 1500;
  const walled = status === 401 || status === 403 || status === 407 || status === 429 || status === 503;
  if (s.captcha && s.captcha.length && (thin || walled)) {
    return { ...out, kind: "blocked", reason: "captcha", detail: s.captcha[0] };
  }
  if (s.blockPhrase && (thin || walled)) {
    return { ...out, kind: "blocked", reason: "bot_or_access_block", detail: s.blockPhrase };
  }
  if (status === 429) return { ...out, kind: "blocked", reason: "rate_limited", detail: "HTTP 429" };
  if (status === 401 || status === 403 || status === 407) return { ...out, kind: "blocked", reason: "access_denied", detail: "HTTP " + status };
  if (status >= 400) return { ...out, kind: "error", reason: "http_error", detail: "HTTP " + status + (s.errorTitle ? " — " + s.errorTitle : "") };
  if (s.outage) return { ...out, kind: "error", reason: "service_unavailable", detail: s.outage };
  if (s.errorTitle && s.textLength < 2500) return { ...out, kind: "error", reason: "error_page", detail: s.errorTitle };
  if (s.errorBody && s.textLength < 400 && s.interactive < 8) return { ...out, kind: "error", reason: "error_page", detail: s.errorBody };
  if (s.consent && s.consent.present && s.consent.blocking) {
    return { ...out, kind: "consent_wall", reason: s.consent.wall ? "content_hidden_until_consent" : "consent_overlay", detail: s.consent.name, consent: slimConsent(s.consent) };
  }
  if ((s.loginForm || (s.passwordFields > 0 && s.loginPath)) && s.textLength < 3000) return { ...out, kind: "login_page", reason: "login_form", detail: s.title };
  // "Empty" means there is nothing to read or do: no text at all, or a script-driven page whose application never
  // drew itself. A page that simply says "OK" is a page with content.
  if (s.interactive === 0 && !s.media) {
    if (s.textLength === 0) return { ...out, kind: "empty", reason: "no_content", detail: "" };
    if (s.textLength < 30 && s.noscriptNotice) return { ...out, kind: "empty", reason: "javascript_required", detail: s.noscriptNotice };
    if (s.textLength < 30 && s.emptyAppRoot) return { ...out, kind: "empty", reason: "application_did_not_render", detail: "the page's application container is empty" };
  }
  if (s.consent && s.consent.present) out.consent = slimConsent(s.consent);
  return out;
}
function slimConsent(c) {
  return { blocking: Boolean(c.blocking), accept: c.accept ? { ref: c.accept, name: c.acceptName } : null, reject: c.reject ? { ref: c.reject, name: c.rejectName } : null };
}

/** Does newly appeared text say the action went wrong? */
function sentiment(text) {
  const t = String(text || "");
  const err = ERROR_WORDS.test(t);
  const ok = SUCCESS_WORDS.test(t);
  if (err && !/\b(no|without|0) (errors?|problems?)\b/i.test(t)) return ok && /\bsuccess/i.test(t) && !/\b(un|not )success/i.test(t) && !/error|fail/i.test(t) ? "success" : "error";
  if (ok) return "success";
  return "neutral";
}
const isLoadingText = (t) => LOADING_WORDS.test(String(t || "").trim());

module.exports = { classifyPage, sentiment, isLoadingText, ERROR_WORDS, SUCCESS_WORDS };
