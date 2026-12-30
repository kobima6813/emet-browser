"use strict";
const { isLoadingText } = require("./navigation-state");

// Status and settlement are independent. Both engines can stop waiting for an
// old connection to become quiet, but that does not complete the request.
const isWrite = n => !/^(GET|HEAD|OPTIONS)$/i.test(n.method);
// Recognize event collectors by path structure, never by a substring in a
// hostname, query or form destination. A logging call cannot confirm a click.
const COLLECTOR = /\/(?:telemetry|analytics|beacons?)(?:\/(?:v?\d+|collect|events?|track|batch|ingest))*\/?$/i;
const VIEW_EVENT = /\/(?:logs?|analytics|telemetry|track(?:ing)?|events?)(?:\/v?\d+)?\/(?:visible|visibility|impressions?|page[-_]?views?|views?|clicks?|exposure|scroll)(?:$|[\/._-])/i;
// A batch must belong to a collector. A generic /orders/bulk or /api/json
// is still an ordinary action endpoint.
const BATCH_LOG = /\/(?:logs?|analytics|telemetry|tracking)(?:\/v?\d+)?\/(?:bulk|batch)\/?$/i;
const TRACE_LOG = /\/(?:trc|traces?)\/v?\d+\/(?:json|batch|bulk)\/?$/i;
function telemetryEndpoint(n) {
  if (!/^(POST|OPTIONS)$/i.test(n.method) || !["fetch", "xhr", "preflight"].includes(n.kind)) return false;
  try {
    const path = new URL(n.url).pathname;
    // An API route can itself end in a collector name.
    if (/\/api\//i.test(path)) return false;
    return COLLECTOR.test(path) || VIEW_EVENT.test(path) || BATCH_LOG.test(path) || TRACE_LOG.test(path);
  } catch {
    return false;
  }
}

// Only a terminal transport error or a missing collector route (HTTP 404)
// can use this exception. Never let a collector path excuse a pending write,
// another HTTP rejection, an interrupted body, a cancellation or a redirect.
const INTERNAL_METRICS = /^(?:\/v\d+(?:\.\d+)*)?\/internal\/metrics\/?$/i;
function failedTelemetry(n) {
  if (!/^(POST|OPTIONS)$/i.test(n.method) || (n.kind !== "fetch" && n.kind !== "xhr") ||
      !n.done || n.canceled || n.blocked || n.redirected || n.redirectedWrite ||
      n.jsonFailure || n.jsonUnchecked) return false;
  const transportError = Boolean(n.error) && !n.status && !n.tResp;
  if (!transportError && n.status !== 404) return false;
  if (n.status === 404 && n.error && (n.tResp || n.error !== "net::ERR_FAILED")) return false;
  let path = "";
  try { path = new URL(n.url).pathname; } catch { return false; }
  // Paths containing /api/ are action routes, even when they end in a collector name.
  if (/\/api\//i.test(path)) return false;
  if (n.telemetry) return true;
  return INTERNAL_METRICS.test(path);
}

// Only consider reads during editing. Never infer a suggestion from arbitrary
// query text, the site's hostname, or a GET that followed a write.
const SUGGESTIONS = /\/(?:auto[-_]?complete|type[-_]?ahead|suggest(?:ions?)?|open[-_]?search|search\/titles?)(?:\.(?:json|php))?\/?$/i;
function suggestionEndpoint(url) {
  try {
    const { pathname, searchParams } = new URL(url);
    return SUGGESTIONS.test(pathname) || searchParams.get("action") === "opensearch";
  } catch {
    return false;
  }
}

// Give fast responses time to arrive. A burst shares one grace period, then
// the final verdict still requires independent evidence from the rendered UI.
const backgroundGraceMs = timeoutMs => Math.min(200, timeoutMs / 3);
function pendingBackground(n, typeahead = false) {
  if (n.done || n.error || n.canceled || n.redirectedWrite) return false;
  // Once a write has headers, keep waiting for its body and checking JSON.
  if (n.telemetry) return !n.status;
  if (!typeahead || n.method !== "GET" || (n.kind !== "fetch" && n.kind !== "xhr")) return false;
  if (n.status && (n.status < 200 || n.status >= 300)) return false;
  // The idle loop can visit the same live request many times.
  return n.suggestion ??= suggestionEndpoint(n.url);
}
const completedWrite = n => isWrite(n) && !n.telemetry && n.done && !n.canceled && !n.error && !n.blocked &&
  !n.jsonFailure && !n.jsonUnchecked && !n.authPage && n.status > 0 && n.status < 400;

// A write made by script that was answered with a sign-in page, or sent on to a sign-in address that gave no
// readable answer: the session is not signed in and the write was not carried out. Navigations are judged by the
// page they land on; an event collector that asks for a sign-in says nothing about the action.
const { signInAddress } = require("./json-response");
function signInAnswer(n) {
  if ((n.kind !== "fetch" && n.kind !== "xhr") || n.blocked || n.telemetry) return null;
  if (!isWrite(n) && !n.redirectedWrite) return null;
  if (n.authPage) return n.authPage;
  if (n.redirectedWrite && n.done && !n.canceled && (n.error || !n.status) && signInAddress(n.url)) return "a redirect to a sign-in address";
  return null;
}

function requestEvidence(requests, describe, typeahead = false) {
  const failed = [], pending = [], unchecked = [], background = [];
  for (const n of requests) {
    if (n.blocked || n.stream || n.upgrade) continue;
    if (n.jsonFailure) failed.push(describe(n) + " → HTTP " + n.status + ", " + n.jsonFailure);
    else if (n.jsonUnchecked) unchecked.push(describe(n) + " → " + n.jsonUnchecked);
    else if (n.done === false || (isWrite(n) && n.canceled)) {
      (pendingBackground(n, typeahead) ? background : pending).push(describe(n));
    }
  }
  // Keep every pending request in diagnostics, with action requests first.
  return { failed, pending: pending.concat(background), unchecked, background };
}

function incompleteReason({ pending, unchecked, background }, busy, settle, observedUI = false, openedControl = null) {
  const independent = observedUI && background.length > 0 && pending.length === background.length;
  if (pending.length && !independent) return "the action still has an unfinished request: " + pending[0];
  if (unchecked.length) return "could not verify the write response: " + unchecked[0];
  if (busy?.length) return "the page is still working: " + busy.slice(0, 2).join(", ");
  if (settle?.settled === false) {
    if (settle.reason === "control-ready") {
      return openedControl && openedControl === settle.control ? null : "the new control did not remain usable";
    }
    const work = settle.pending;
    // A busy site can also be fetching non-action assets. Only a network
    // timeout after a completed render can qualify for this exception.
    if (!independent || settle.reason !== "timeout" || !(work?.network > 0) ||
        work.document || work.modules || work.loaded === false) {
      return "the page did not settle before the observation window ended";
    }
  }
  return null;
}

function unresolved(rec, message) {
  rec.status = "failed";
  rec.verified = false;
  rec.reason = { code: "outcome_unverified", message };
  (rec.effect ||= {}).summary = message;
  if (rec.settle) rec.settle.settled = false;
}

// Only compare new feedback to the same region before the action. An ordinary
// success toast can disappear, and a button can reset after copying a link.
const UNSAVED = /\b(?:unsaved|not (?:yet )?(?:saved|sent|submitted|applied|synced)|no changes saved|changes pending|dirty|sin guardar|no (?:se )?guardad[oa]s?)\b|(?:לא|טרם) נשמר/iu;
const ACK = /\b(?:sav(?:ed|ing complete)|success(?:ful(?:ly)?)?|done|completed?|sent|added|applied|created|updated|confirmed|submitted|published|synced|synchroni[sz]ed|accepted|booked|reserved|placed|paid|deleted|removed|archived|liked|followed|subscribed|guardad[oa]s?|éxito|enviado)\b|[✓✔✅]|נשמר|בהצלחה|עודכן|נוסף|נשלח|אושר/iu;
function rollback(recorded, before, after, added, wrote = false) {
  if (!recorded?.gone?.length) return null;
  const positive = text => text.length <= 160 && ACK.test(text) && !UNSAVED.test(text);
  // A separate success banner can vanish as an "Unsaved changes" status appears.
  const flash = recorded.gone.find(positive);
  if (!flash) return null;
  const dirty = added.find(line => line.length <= 160 && UNSAVED.test(line) && !/^@\d+ /.test(line));
  if (dirty) return { confirmation: flash, restored: dirty };
  for (const { text, previous, current, control } of recorded.replacements || []) {
    if (!positive(text) || current === text) continue;
    if (UNSAVED.test(current) || (!control && previous && current === previous &&
        before.lines.some(l => l.includes(previous)) && after.lines.some(l => l.includes(current)))) {
      return { confirmation: text, restored: current };
    }
  }
  // A write can update a separate value and a short-lived confirmation.
  // Require an actual A → B → A change in that region. A disappearing
  // toast, a restored button label or a spinner alone is insufficient.
  if (wrote && !after.lines.some(l => l.includes(flash))) {
    if (recorded.restoredField) return { confirmation: flash, restored: "the previous field value" };
    for (const { text, previous, current, control, busy, wasEmpty } of recorded.replacements || []) {
      if (control || busy || current !== previous || text === previous || positive(text) || isLoadingText(text) ||
          /^(?:sync(?:ing|hroni[sz]ing)|pending|uploading|updating|waiting)[.\s…]*$/i.test(text)) continue;
      if (wasEmpty && !current) return { confirmation: flash, restored: "the previous blank value" };
      if (previous && before.lines.some(l => l.includes(previous)) && after.lines.some(l => l.includes(previous))) {
        return { confirmation: flash, restored: current };
      }
    }
  }
  // A framework may replace the entire status element, or just toggle two
  // pre-rendered messages. Require the unsaved status to be visible again.
  const restored = [...(recorded.texts || []), ...(recorded.revealed || [])].find(t => UNSAVED.test(t) && t.length <= 160 &&
    before.lines.some(l => l.includes(t)) && after.lines.some(l => l.includes(t)));
  return restored ? { confirmation: flash, restored } : null;
}

module.exports = { telemetryEndpoint, failedTelemetry, pendingBackground, backgroundGraceMs, isWrite, completedWrite, signInAnswer, requestEvidence, unresolved, incompleteReason, rollback };
