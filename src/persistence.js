"use strict";
// A successful interaction and a successful save are separate observations.
// Keep edit history private and bounded. The action already collected the
// field states and requests, so ordinary steps need no additional page calls.
const { classifyPage } = require("./navigation-state");
const { isWrite } = require("./outcome");
const { withTimeout } = require("./timeout");
const { wrongRecord } = require("./record-evidence");
const { detectAddition, compareAddition } = require("./additions");

// Relative to the start of verification, including time spent in the reader.
// Intermediate visits are opportunities to confirm a delayed success. Never
// use them in place of the last read to declare a loss.
const READ_AT = [0, 1050, 2850, 4100];
const AUTO_BUDGET = 5000;

const EDIT = /^(fill|type|clear|select|check|uncheck)$/;
const ACTIVATE = /^(click|dblclick|submit|press)$/;
const SAVE = /\b(save|apply|update|submit|publish|commit|store|sync|guardar|enregistrer|speichern)\b|שמור|שמירה|עדכון|החל שינויים/iu;
const SAVED = /\b(saved|applied|updated|submitted|published|stored|synced|guardado|enregistré|gespeichert)\b|נשמר|עודכן|בהצלחה/iu;
const LOOKUP = /\b(search|filter|preview|calculate|validate|suggestions?|autocomplete|availability)\b/i;
const RISK = /\b(check[ -]?out|payment|pay now|place order|purchase|wizard|multi[ -]?step|one[ -]?(?:time|use|shot)|single[ -]?use|once|(?:do not|never|cannot|no) (?:reload|refresh)|magic[ -]?link|unsubscribe|log[ -]?out|sign[ -]?out|password reset|verification code)\b|תשלום|חד פעמי/iu;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const label = field => field.role + " " + JSON.stringify(field.name.slice(0, 48));
const normal = s => s.trim().replace(/\s+/g, " ").toLowerCase();

function formattingOnly(a, b) {
  if (normal(a) === normal(b)) return true;
  // Common numeric and phone masks can canonicalize an edit back to the
  // original display. Avoid interpreting those equivalent values as loss.
  const number = /^[+-]?\d+(?:\.\d+)?$/;
  if (number.test(a) && number.test(b)) {
    const decimal = s => s.replace(/^\+/, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
    return decimal(a) === decimal(b);
  }
  const phone = /^\+?[\d\s().-]+$/;
  const digits = a.replace(/\D/g, "");
  return digits.length >= 7 && phone.test(a) && phone.test(b) && digits === b.replace(/\D/g, "");
}

function remember(session, step, rec, { before, stateBefore, stateAfter }) {
  const field = stateAfter?.field;
  if (rec.status !== "ok" || !field || rec.resolved?.in_frame || !before) return;
  if (!EDIT.test(step.action) && !(ACTIVATE.test(step.action) &&
      rec.effect?.target?.changed?.some(k => k === "checked" || k === "pressed"))) return;
  const edits = session._edits ||= new Map();
  const previous = edits.get(field.key);
  edits.delete(field.key);
  if (step.secret || !stateBefore?.field || stateBefore.field.key !== field.key) return;
  const initial = previous?.initial ?? stateBefore.field.value;
  if (initial === field.value) return;
  // Copy just primitives out of the page realm. Retaining a DOM object or
  // its prototype can retain an entire old page.
  const edit = { ...field, initial, nonDefault: previous?.nonDefault ?? stateBefore.field.nonDefault, url: before.url };
  if (field.record) edit.record = { ...field.record };
  edits.set(field.key, edit);
  if (edits.size > 40) edits.delete(edits.keys().next().value);
  return edit;
}

// Piggyback on the two normal probes, and only when an addition is possible.
function watchCollections(session, step) {
  if (!ACTIVATE.test(step.action) || step.secret || session._edits?.size !== 1 ||
      (step.action === "press" && !/^(Enter|Return|Space| )$/i.test(step.key || step.value))) return false;
  const option = step.persist !== undefined ? step.persist : session.options.persist;
  if (option === false || option === "off" || option === null || option?.text || option?.no_text) return false;
  const [edit] = session._edits.values();
  return edit.role === "textbox" && !edit.initial.trim() && Boolean(edit.value.trim());
}

function unsafe(url, ctx, session) {
  const { before, after, stateBefore } = ctx;
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return "no safe HTTP address";
  if (ctx.method && ctx.method !== "GET") return "the document was not opened with GET";
  if (before?.tabOnly || after?.tabOnly) return "the page uses tab-only storage";
  if (before?.loginForm || after?.loginForm || stateBefore?.loginSubmit) return "sign-in form";
  if (before?.workflow?.step != null || after?.workflow?.step != null || session.workflow.trail.length)
    return "multi-step form";
  const path = (url.pathname + url.hash).replace(/[_/.-]/g, " ");
  const hints = [path, stateBefore?.name, before?.title, after?.title,
    before?.lines?.slice(0, 4).join(" "), after?.lines?.slice(0, 4).join(" ")].join(" ");
  if (RISK.test(hints) || /(?:[?&#])(?:code|ticket|token|otp|signature|nonce|state|key|session|step|once|one[_-]?time)=/i.test(url.href))
    return "sensitive or single-use page";
  return null;
}

// Only speculate on an empty target after an actual write. The Session
// disposes it if the ordinary action verdict or later safety checks say stop.
function prepareReader(session, step, before, stateBefore) {
  const engine = session.engine;
  const option = step.persist !== undefined ? step.persist : session.options.persist;
  if (step.secret ||
      option === false || option === "off" || option === null ||
      (!session._edits?.size && !stateBefore?.field) || LOOKUP.test(stateBefore?.name || "")) return;
  const last = engine.logs.net.findLast(n => n.seq === engine.lastWriteSeq);
  const url = URL.parse(before.url);
  if (last && !last.telemetry && !last.inFrame && !last.blocked && /^(fetch|xhr)$/.test(last.kind) &&
      url && !unsafe(url, { before, stateBefore }, session)) return engine.preparePeek();
}

// Navigate only to the known GET editor, never to a submit URL inferred
// from the form. A 303 can add a success flag, but changing the record,
// route or view makes the new document incomparable.
function formReturn(ctx, info, writes, edits) {
  const editor = URL.parse(ctx.before?.url);
  const landing = URL.parse(info.url);
  const post = writes[0];
  if (!editor || ctx.method !== "GET" || writes.length !== 1 || post.kind !== "document" ||
      post.method !== "POST" || post.inFrame || !post.done || post.error || post.status < 200 ||
      post.status >= 400 || URL.parse(post.url)?.origin !== editor.origin || landing?.origin !== editor.origin ||
      !edits.every(e => e.form && e.url === editor.href)) return;
  if (editor.href === landing.href) return editor;
  // A direct POST can render the original editor at its action URL. In
  // that case also require the same explicit form destination on return.
  if (post.status < 300 && landing.href === post.url && edits.every(e => e.submitTo)) return editor;
  for (const key of ["saved", "updated", "success", "ok"]) {
    if (!editor.searchParams.has(key) && landing.searchParams.getAll(key).length === 1 &&
        /^(1|true|yes)$/i.test(landing.searchParams.get(key))) landing.searchParams.delete(key);
  }
  if (landing.href === editor.href) return editor;
}

function uniqueFields(fields) {
  const byKey = new Map();
  for (const f of fields || []) byKey.set(f.key, byKey.has(f.key) ? null : f);
  return byKey;
}

// After a purported save the application may just refresh data it fetched
// before. Do not revisit a page on the strength of an unknown GET action.
function refreshOnly(engine, requests) {
  const net = engine.logs?.net || [];
  const start = net.findLastIndex(n => n.kind === "document" && !n.inFrame);
  const first = requests[0].seq;
  const known = new Set();
  for (let i = start + 1; i < net.length && net[i].seq < first; i++) {
    const n = net[i];
    if (!n.inFrame && n.method === "GET" && /^(fetch|xhr)$/.test(n.kind) && n.done && !n.error &&
        n.status >= 200 && n.status < 300) known.add(n.url);
  }
  return requests.every(n => n.method === "GET" && known.has(n.url));
}

// A write-only page can always render the old HTML defaults, even when
// storage succeeded. Only call that a loss if the page actually reads back
// the field, or another edited field proves this form was repopulated.
function compareFields(edits, seen, { writes, explicit, live, localChange, commit, returned }) {
  const fresh = uniqueFields(seen.fields);
  if (returned) for (const e of edits) {
    if (e.submitTo !== fresh.get(e.key)?.submitTo) fresh.delete(e.key);
  }
  const matched = edits.filter(e => fresh.get(e.key)?.value === e.value);
  const found = matched.map(label);
  const missing = [];
  const reads = seen.reads || [];
  const sameResource = reads.some(url => writes.some(w => w.url === url));
  for (const e of edits) {
    const f = fresh.get(e.key);
    if (!f || f.value === e.value) continue;
    const current = live.get(e.key)?.value;
    if (!explicit || current !== e.value) {
      // A local draft can precede a separate submit. A different new value
      // can be a formatting change. Neither is evidence of a lost commit.
      if (!commit || f.value !== e.initial || formattingOnly(e.value, e.initial)) continue;
      if (current !== e.value && current !== e.initial) continue;
      // A reader seeded with the current local storage still loaded the old
      // value into this field. This covers two different API endpoints and
      // an edit restored by the page itself. A reset alone proves nothing.
      const populated = f.initialized && reads.length > 0;
      const corroborated = !localChange && current === e.value &&
        (sameResource || matched.some(m => m.form === e.form));
      // A native submit replaces the editor. Seeing the old, populated
      // value both on return and on repeat GETs corroborates a drop. A
      // blank create-another form can legitimately reset after every POST.
      const restored = returned && current === e.initial && e.initial.trim() !== "" &&
        e.initial !== '[""]' && e.initial !== "[]";
      const misdirected = !localChange && wrongRecord(seen, writes, e, f);
      if (!populated && !corroborated && !restored && !misdirected) continue;
    }
    missing.push({ key: e.key, what: label(e) });
  }
  return { found, missing, complete: found.length === edits.length };
}

function compareText(texts, absent, seen) {
  const page = seen.map.toLowerCase();
  const found = [], missing = [];
  for (const [expected, list] of [[true, texts], [false, absent]]) {
    for (const text of list) {
      const what = (expected ? "text " : "no text ") + JSON.stringify(text.slice(0, 60));
      if (page.includes(text.toLowerCase()) === expected) found.push(what);
      else missing.push({ key: what, what });
    }
  }
  return { found, missing, complete: !missing.length };
}

async function check(session, step, rec, ctx, edits, writes, option, { button, ack }) {
  const commit = Boolean(writes.length || button || ack);
  const started = performance.now();
  const spec = typeof option === "object" ? option : {};
  const explicit = option === true || typeof option === "object";
  const budget = Math.min(step.timeout_ms || session.options.stepTimeoutMs || 15000, explicit ? 15000 : AUTO_BUDGET);
  const wait = Math.max(0, Math.min(10000, Number(spec.wait_ms) || 0));
  const deadline = started + wait + budget;
  const remaining = () => Math.max(0, deadline - performance.now());
  const timedOut = "not enough time to confirm the save";
  const out = rec.persistence = { checked: false, persisted: null };
  let candidates;
  const finish = (persisted, note) => {
    if (persisted === null && candidates?.length && note === timedOut) {
      out.suspected_loss = true;
      note = "Possible lost save. A fresh read missed the change, but there was not enough time to confirm it.";
      rec.action_outcome = { status: rec.status, verified: rec.verified };
      rec.verified = false;
    }
    out.persisted = persisted;
    out.ms = Math.round(performance.now() - started);
    if (note) out.note = note;
    if (persisted === true) return;
    if (persisted === null && !spec.required && !session.options.persistRequired) {
      (rec.warnings ||= []).push("persistence not confirmed: " + note);
      return;
    }
    rec.action_outcome ||= { status: rec.status, verified: rec.verified };
    rec.status = "failed";
    if (persisted === false) {
      rec.verified = true;
      rec.reason = { code: "write_not_persisted", message: "Repeated fresh reads did not show the saved change to " +
        out.missing.map(m => m.what).join(", ") };
    } else {
      rec.verified = false;
      rec.reason = { code: "persistence_unverified", message: "Could not confirm the save: " + note };
    }
  };
  try {
    const engine = session.engine;
    const texts = spec.text === undefined ? [] : [].concat(spec.text).map(String);
    const absent = spec.no_text === undefined ? [] : [].concat(spec.no_text).map(String);
    const textCheck = texts.length || absent.length;
    if (!textCheck && !edits.length) return finish(null, "no comparable edit");
    if (typeof engine.peek !== "function") return finish(null, "no independent reader");
    if (rec.resolved?.in_frame) return finish(null, "frame state is not comparable");
    const info = await engine.pageInfo({ title: false });
    if (!info?.url || info.navigationError) return finish(null, "no readable page");
    const returned = !spec.url && !textCheck && rec.effect?.navigation && !rec.effect.download &&
      formReturn(ctx, info, writes, edits);
    if (!returned && !spec.url && (rec.effect?.navigation || rec.effect?.url) && !textCheck)
      return finish(null, "the save changed pages");
    const url = returned || URL.parse(spec.url || info.url, info.url);
    if (!url) return finish(null, "no readable page");
    if (returned) {
      // Navigation bypasses the normal after-action probe. Check the new
      // page for a sign-in, tab-only storage or a multi-step flow too.
      ctx.after = await withTimeout(engine.call("probe", { workflow: true, notices: false }), remaining());
      if (!ctx.after) return finish(null, timedOut);
      if (ctx.after.url !== info.url) return finish(null, "the page changed during verification");
    }
    const risk = unsafe(url, { ...ctx, method: returned ? ctx.method : info.method || ctx.method }, session) ||
      (returned && unsafe(new URL(info.url), ctx, session));
    if (risk) return finish(null, risk);
    if (!explicit && !writes.length && ctx.requests?.length && !refreshOnly(engine, ctx.requests))
      return finish(null, "ambiguous GET action");
    const localChange = ctx.before?.storage?.split(".")[0] !== ctx.after?.storage?.split(".")[0];
    let live, addition;
    if (!textCheck) {
      const forms = new Set(edits.map(e => e.form));
      const form = ctx.stateBefore?.formKey;
      const records = new Set(edits.filter(e => e.record).map(e => e.record.kind + "/" + e.record.id));
      if (forms.size > 1 || records.size > 1 || (form && !forms.has(form)) ||
          (edits.length > 1 && ctx.stateAfter?.field && !ctx.stateBefore?.formSubmit && !explicit))
        return finish(null, "other unsaved edits");
      if (!returned && edits.some(e => e.url !== info.url)) return finish(null, "the edited page changed");
      const fields = await withTimeout(engine.call("persistenceFields"), remaining());
      if (!fields) return finish(null, timedOut);
      live = uniqueFields(fields);
      if (edits.some(e => !live.get(e.key) || (returned && e.submitTo !== live.get(e.key).submitTo)))
        return finish(null, "the edited field disappeared or became ambiguous");
      // Creating another entry can reset populated defaults, including
      // selects and checkboxes. A ready-to-use form is not a readback.
      if (returned && !explicit && edits.every(e => live.get(e.key).value === e.initial) &&
          (/\/(?:new|create|add)\/?$/i.test(returned.pathname) ||
           /\b(?:create|add another|add new|save and new)\b|הוסף חדש|צור חדש/iu.test(ctx.stateBefore?.name || "") ||
           edits.some(e => e.role === "textbox" && !e.initial.trim())))
        return finish(null, "the form may have reset for another entry");
      if (!returned && (ctx.before?.collections || ctx.after?.collections)) {
        addition = detectAddition(edits, ctx, live, writes);
        if (addition?.inconclusive) return finish(null, "the list may be incomplete or ambiguous");
        // An Add button often stages a draft for a separate Save.
        if (addition && !explicit && !writes.length && !ack)
          return finish(null, "the new item may still be a draft");
      }
    }
    // Count action settlement and reader setup towards the grace period.
    // One slightly later read catches short reversions without two loads
    // on a normal save. A mismatch must still survive a separate read.
    const end = writes.reduce((t, w) => Math.max(t, w.tResp || w.t0 + (w.ms || 0)), 0);
    const notBefore = explicit || !end ? 0 : end + 215;
    if (wait) await delay(wait);
    if (!writes.length) out.no_write_seen = true;
    const writtenUrls = writes.map(w => w.url);
    const dynamicFields = !textCheck && edits.every(e => e.nonDefault);
    let visitCost = 0;
    for (const offset of READ_AT) {
      const due = started + wait + offset;
      // A short user timeout must not turn a possibly delayed write into
      // a confirmed failure. Skip a redundant intermediate read if slow.
      if (due >= deadline) return finish(null, timedOut);
      const final = offset === READ_AT.at(-1);
      if (offset && !final && (performance.now() >= due || offset + 2 * visitCost >= READ_AT.at(-1))) continue;
      // On a busy browser use the whole interval to prepare the blank
      // context. A slow visit can also consume an optional retry slot.
      if (offset && engine.preparePeek && remaining()) ctx.reader = engine.preparePeek();
      if (due > performance.now()) await delay(Math.ceil(due - performance.now()));
      if ((await engine.pageInfo({ title: false }))?.url !== info.url) return finish(null, "the page changed during verification");
      const timeoutMs = remaining();
      if (!timeoutMs) return finish(null, timedOut);
      out.checked = true;
      out.method = "second_tab";
      out.url = url.href;
      const prepared = ctx.reader;
      ctx.reader = null; // The reader now belongs to this single visit.
      const visitStart = performance.now();
      const seen = await withTimeout(engine.peek(url.href, {
        timeoutMs, notBefore, writtenUrls, dynamicFields, fieldsOnly: !textCheck, collections: Boolean(addition), prepared,
      }), timeoutMs);
      visitCost = Math.max(visitCost, performance.now() - visitStart);
      if (!seen || !remaining() || /timed? ?out|did not settle/i.test(seen.error || "")) return finish(null, timedOut);
      if (seen.refused) out.writes_refused_during_check = seen.refused;
      if (seen.status) out.status = seen.status;
      if (seen.refused) return finish(null, "the independent reader blocked a request");
      if (!seen.ok || (textCheck ? !seen.map : !seen.fields?.length) || seen.url !== url.href || seen.readFailed)
        return finish(null, "the independent read was incomplete or redirected");
      const state = classifyPage({ url: seen.url, status: seen.status, title: seen.title }, seen.signals || {});
      if (state.kind !== "ok") return finish(null, "fresh page state: " + state.kind);
      if ((await engine.pageInfo({ title: false }))?.url !== info.url) return finish(null, "the page changed during verification");
      const comparison = textCheck ? compareText(texts, absent, seen) :
        addition ? compareAddition(addition, seen) :
        compareFields(edits, seen, { writes, explicit, live, localChange, commit, returned });
      const { found, missing, complete } = comparison;
      if (found.length) out.found = found.slice(0, 8);
      else delete out.found;
      if (complete) return finish(true);
      if (!missing.length) return finish(null, addition ? "the list changed or may be incomplete" :
        "no reliable readback for every edited field");
      // Intersect field identities across every visit. An old value in a
      // different field on a later read cannot confirm an earlier mismatch.
      candidates = candidates ? candidates.filter(m => missing.some(n => n.key === m.key)) : missing;
      if (!candidates.length) return finish(null, "inconsistent reads");
    }
    out.missing = candidates.slice(0, 8).map(({ what }) => ({ what }));
    return finish(false);
  } catch {
    return finish(null, remaining() ? "could not complete the independent read" : timedOut);
  }
}

async function verifySave(session, step, rec, ctx) {
  const action = step.action;
  const navigation = rec.effect?.navigation || rec.effect?.url || /^(goto|back|forward|reload)$/.test(action);
  const edit = remember(session, step, rec, ctx);
  const edits = Array.from(session._edits?.values() || []);
  if (navigation) session._edits?.clear();
  if (rec.status !== "ok" || (rec.already && !step.persist) || /^(goto|snapshot|expect|extract)$/.test(action)) return;
  const option = step.persist !== undefined ? step.persist : session.options.persist;
  const writes = (ctx.requests || []).filter(n => isWrite(n) && !n.telemetry && !n.blocked);
  const control = ctx.stateBefore;
  const activated = ACTIVATE.test(action) && (action !== "press" || /^(Enter|Return|Space| )$/i.test(step.key || step.value));
  const name = control?.name || ctx.before?.focusName || "";
  const button = activated && (action === "submit" || control?.formSubmit || (!edit && SAVE.test(name)));
  // For typing, require a separate confirmation mutation. The value or
  // label of the input may itself contain an acknowledgement word.
  const typing = edit && /^(fill|type|clear)$/.test(action);
  const ack = rec.effect?.content?.added?.some(line => SAVED.test(line)) &&
    (!typing || (!SAVED.test(edit.value) && ctx.feedback?.some(text => SAVED.test(text))));
  // A validation or preview POST is not a commit. Do not consume edits
  // that the following Save button still needs to verify.
  if (!option && !ack && (LOOKUP.test(name) || (writes.length && writes.every(w =>
      LOOKUP.test((URL.parse(w.url)?.pathname || "").replaceAll("_", " "))))))
    return;
  const inferred = (activated && (button || ack) && (edits.length || ack || rec.effect?.storage_changed)) ||
    (edit && (rec.effect?.storage_changed || ack));
  if (inferred) session.observedWrite = true;
  if (!writes.length && !inferred && !step.persist) return;
  if (option !== false && option !== "off" && option !== null) {
    await check(session, step, rec, ctx, edits, writes, option, { button, ack });
  }
  // Retire edits only in the scope that was submitted. A draft in another
  // form must not be compared against this write or silently forgotten.
  if (edit && !button) {
    // A local draft or an input validation request can precede a separate
    // submit. Keep the edit until there is evidence of a commit.
    if (ack || rec.persistence?.persisted ||
        writes.some(w => /^(PUT|PATCH)$/i.test(w.method))) session._edits?.delete(edit.key);
  } else if (control?.formKey) {
    for (const e of edits) if (e.form === control.formKey) session._edits.delete(e.key);
  } else session._edits?.clear();
}

module.exports = { verifySave, prepareReader, watchCollections };
