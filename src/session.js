"use strict";
/*
 * Session: engine-agnostic verified actions.
 *
 * Every action goes through the same pipeline:
 *   resolve target -> actionability check -> snapshot state -> perform trusted input -> wait for quiescence
 *   -> follow navigation -> snapshot state again -> decide from OBSERVED differences what really happened.
 *
 * An action is "ok" only when its effect was observed. Otherwise it is reported as
 *   blocked    it could not be performed (missing / hidden / disabled / covered / read-only target)
 *   no_effect  it was performed and nothing observable happened
 *   failed     it was performed and the outcome is an error (error page, validation, exception, failed request…)
 */
const { classifyPage, sentiment, isLoadingText } = require("./classify");
const { estimateTokens } = require("./tokens");
const { WorkflowTracker } = require("./workflow");

const stripRefs = (l) => l.replace(/@\d+/g, "@");
function diffLines(before, after) {
  const count = new Map();
  for (const l of before) {
    const k = stripRefs(l);
    count.set(k, (count.get(k) || 0) + 1);
  }
  const added = [];
  for (const l of after) {
    const k = stripRefs(l);
    const c = count.get(k) || 0;
    if (c > 0) count.set(k, c - 1);
    else added.push(l);
  }
  const count2 = new Map();
  for (const l of after) {
    const k = stripRefs(l);
    count2.set(k, (count2.get(k) || 0) + 1);
  }
  const removed = [];
  for (const l of before) {
    const k = stripRefs(l);
    const c = count2.get(k) || 0;
    if (c > 0) count2.set(k, c - 1);
    else removed.push(l);
  }
  return { added, removed };
}
const short = (s, n = 160) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const sameSite = (a, b) => {
  try {
    const ha = new URL(a).hostname.split(".").slice(-2).join(".");
    const hb = new URL(b).hostname.split(".").slice(-2).join(".");
    return ha === hb;
  } catch {
    return false;
  }
};
const pathOf = (u) => {
  try {
    const x = new URL(u);
    return x.pathname + x.search;
  } catch {
    return u;
  }
};

// An address whose last part names a sign-in page: opening it on purpose is not "being sent to a sign-in wall".
// ("/accounts/login/" yes; "/auth/account" no: that is a page behind the sign-in.)
const LOGIN_ADDRESS = /(^|\/)(log[-_]?in|sign[-_]?in|sso|auth|authenticate|session\/new|users\/sign_in)(\.[a-z0-9]+)?\/?$/i;
const RETURN_PARAM = /[?&](next|return|returnto|return_to|redirect|redirect_uri|continue|goto|r)=/i;
const pathOnly = (u) => pathOf(u).split("?")[0];
const AUTH_ACTION = /^(?:(?:(?:go to|open|show|continue to|please) )?(?:sign[ -]?(?:in|out)|log[ -]?(?:in|out)|authenticate|switch account)\b|(?:כניסה|התחברות|התחברו?|להתחבר|יציאה|התנתקות|התנתקו?|החלפת חשבון)(?:\s|$))/i;

// A script can jump directly to /login, so the redirect chain alone cannot tell us
// whether the user asked for this destination. Look at the control before the click.
function expectsLogin(before, control, step) {
  if (step.allow_login_redirect) return true;
  const label = control ? control.name || control.text : step.action === "press" ? before.focusName : "";
  if (AUTH_ACTION.test(String(label || "").trim())) return true;
  if (control && control.linkPath && LOGIN_ADDRESS.test(control.linkPath) && /^(?:my )?account$|^החשבון שלי$/i.test(label)) return true;
  return Boolean(before.loginForm && (step.action === "submit" || step.action === "press" || control?.loginSubmit));
}

function loginRequired(url, message) {
  return { code: "login_required", message, url };
}

// Word families used to tell "the page confirms what the control said" ("Reject all" → "cookies rejected")
// from "the page reports a failure" ("Pay" → "payment rejected").
const WORD_FAMILIES = [/fr[eo]z/i, /connect/i, /fail/i, /declin/i, /refus/i, /reject/i, /den(?:y|ie)/i, /expir/i, /error/i, /\bb?lock/i, /invalid/i, /wrong/i, /missing/i, /problem/i, /avail/i, /stock|sold/i, /forbid/i, /suspend/i, /revok/i, /disabl|deactivat/i, /\bclos/i, /\bend/i, /cancel/i, /\bfull\b/i, /allow|permit/i, /requir/i, /limit|quota|maximum|cap\b/i, /support/i, /eligib/i, /דח[הית]|נדח/, /כשל/, /שגי/, /חסו?[םמ]|חסימ|נחס/, /סרב|סירוב|סורב/, /תוקף|פג/, /סגר|נסגר|סגור/, /ב[יוה]?טל/, /נעל|ננעל|נעיל/, /סיי?ם|הסתיי/, /השע|הושע/, /זמינ/, /מלאי|אזל/];
// Controls whose whole point is to show content: what appears after them is what was asked for, even when it mentions
// problems ("Show error log", "Next", "Read more", "Why was I charged?").
const ASKS_FOR_CONTENT = /^(?:show|hide|view|see|display|more|less|details?|expand|collapse|toggle|open|close|read more|learn more|load more|show more|see more|next|previous|prev|back|forward|older|newer|first|last|page \d+|\d+|help|info|about|faq|what|why|how|when|where|who|which|search|find|filter|browse|preview|refresh|reload|sort|compare|calculate|estimate)\b|\?\s*$|^[\s«»‹›<>←→↑↓+−-]+$|^(?:הצג|הצגת|הסתר|הראה|צפה|צפייה|פרטים|לפרטים|עוד|מידע|למידע|עזרה|שאלות|למה|מה|איך|מתי|פתח|סגור|קרא עוד|הבא|הקודם|טען עוד|חפש|חיפוש|סנן|סינון|רענן|השווה|חשב|מיין)(?=\s|$)/i;
// A control named after a topic ("Return policy", "Password requirements", "Order status", "Check availability") shows
// what is known about it; one that starts with a verb of doing ("Submit report") is an action whatever it ends with.
const NAMES_A_TOPIC = /\b(?:policy|policies|details|rules|requirements|terms|conditions|info|information|notes|guidelines|limits|restrictions|fees|pricing|prices|hours|tips|instructions|description|specs|specifications|features|summary|history|logs?|status|availability|disclaimer|legend|glossary|changelog|report|levels?|stock|balance|usage|weather|forecast|timetable|menu|stats|statistics|scores?|results|ranking|leaderboard|progress|directions|location|news)\s*$|(?:מדיניות|תנאים|תקנון|דרישות|הנחיות|הגבלות|עמלות|מחירון|שעות|סטטוס|זמינות|היסטוריה|תיאור|מפרט)\s*$/i;
const STARTS_WITH_ACTION = /^(?:submit|send|save|apply|pay|add|book|buy|order|delete|remove|create|update|confirm|cancel|start|stop|register|sign|log ?(?:in|out)|join|subscribe|upload|download|export|import|generate|run|set|change|reset|request|file|post|publish|share|accept|decline|approve|reject|reserve|redeem|claim|renew|upgrade|transfer|withdraw|deposit|connect|verify|validate|שלח|שמור|החל|שלם|הוסף|הזמן|קנה|מחק|הסר|צור|עדכן|אשר|בטל|התחל|הירשם|הרשם|העלה|הורד|ייצא|ייבא|הפק|שנה|אפס|בקש|פרסם|שתף|אמת)(?![\w\u05D0-\u05EA])/i;
// nouns that are verbs when they stand alone ("Schedule") and topics after other words ("Check holiday schedule")
const TOPIC_AFTER_WORDS = /\s(?:schedule|calendar|agenda|plan|list|contact)\s*$/i;
// "Order status", "Request history": in front of a topic noun these are nouns, not orders to do something
const NOUN_OR_VERB = /^(?:order|request|file|post|share|report|book|log|export|import|download|upload|transfer|deposit|claim)\s+(?:status|history|info|information|details|summary|policy|terms|availability|hours|fees|pricing|rules)$/i;
// A control whose whole name is one plural noun ("Orders", "Reviews", "Invoices") opens that section of the page.
const PLURAL_NOUN = /^[a-z]{3,}(?<!ss|us|is)s$/i;
const SECTION_NAME = /^(?:activity|billing|inbox|profile|account|my account|dashboard|overview|security|privacy|home|team|usage|plan|subscription|payment methods|preferences|general|advanced|התראות|הזמנות|חשבון|פרופיל|הגדרות|פעילות|חיובים|ביקורות|תגובות|הודעות)$/i;
// Controls that ask a question of the data: an empty answer ("No results for …") is an answer, not a failure.
const ASKS_A_QUERY = /^(?:search|find|filter|browse|sort|compare|חפש|חיפוש|סנן|סינון|השווה|מיין)(?![\w\u05D0-\u05EA])/i;
const EMPTY_ANSWER = /\b(?:no|0|zero)\s+(?:[\w-]+\s+){0,3}(?:results?|match(?:es)?|items?|products?|records?|entries|hits|listings?)\b|\b(?:couldn['’]t|could not|didn['’]t|did not|unable to|can['’]t|cannot) find\b|\bnothing (?:found|matche[ds]|to show)\b|\bnot found\b|לא נמצאו?|אין תוצאות|לא מצאנו/i;
// Words that say the action was carried out. A reaction that says so and only mentions a rule next to it
// ("Message sent. It cannot be edited later.") is not a refusal.
const DONE_WORDS = /\b(?:success(?:ful(?:ly)?)?|done|completed?|saved|sent|added|applied|created|updated|deleted|removed|cleared|confirmed|booked|reserved|submitted|received|accepted|approved|activated|enabled|scheduled|published|copied|moved|archived|restored|subscribed|unsubscribed|signed (?:in|out|up)|logged (?:in|out)|thank(?:s| you)|welcome|congrat\w*|enjoy|all set|all caught up|you['’]re in|you are in|great|awesome|perfect|good news|on its way|started|joined|placed|paid|purchased|enrolled|installed|imported|exported|uploaded|downloaded|deployed|merged|linked|verified|unlocked|granted|issued|refunded|delivered|registered|recorded|posted|shared|invited|assigned|resolved|is (?:now )?(?:live|active|ready|open))\b|[✓✔✅]|\u{1F389}|\u{1F44D}|נשמר|נוסף|נוספה|נשלח|נשלחה|עודכן|עודכנה|נמחק|נמחקה|הוסר|הוסרה|אושר|אושרה|הוזמן|הוזמנה|התקבל|התקבלה|הופעל|הופעלה|בהצלחה|תודה|הושלם|הושלמה|בוצע|בוצעה/iu;
const NEGATED_DONE = /\b(?:not|never|nothing|none|isn['’]t|wasn['’]t|weren['’]t|aren['’]t|hasn['’]t|haven['’]t|couldn['’]t|can['’]t|cannot|won['’]t|unable to|failed to|could not|no)\s+(?:(?:yet|been|be|was|were|being|have|has)\s+){0,2}[\w-]+|(?:לא|טרם|אינ[וה])\s+\S+/gi;
/** Does the reaction say that the action was done? Its own verb in the past ("Archive" → "Archived"), or a word of success. */
function saysDone(controlName, text, words) {
  // Negated forms keep their length ("not added" → blanks) so that positions stay comparable.
  const t = String(text || "").replace(NEGATED_DONE, (m) => " ".repeat(m.length)).toLowerCase();
  // A word of success counts when it comes before the first word of failure: "Sent. It cannot be edited later." says
  // done; "Extension not possible: the item is reserved by another reader" does not.
  let firstBad = t.length;
  for (const w of words || []) {
    const i = t.indexOf(String(w).toLowerCase());
    if (i !== -1 && i < firstBad) firstBad = i;
  }
  // …and when the clause it stands in does not itself report the failure: "Slot was just booked by someone else" has
  // the control's verb, but in the sentence that says why it did not work.
  const badAt = [];
  for (const w of words || []) {
    const needle = String(w).toLowerCase();
    for (let i = t.indexOf(needle); i !== -1; i = t.indexOf(needle, i + 1)) badAt.push(i);
  }
  const cleanClause = (index) => {
    let from = 0;
    let to = t.length;
    const edge = /[.!?;:,—–]|\sbut\s|\s-\s/g;
    let e;
    while ((e = edge.exec(t))) {
      if (e.index < index) from = e.index + 1;
      else {
        to = e.index;
        break;
      }
    }
    return !badAt.some((i) => i >= from && i < to);
  };
  const counts = (index) => index < firstBad && cleanClause(index);
  const m = DONE_WORDS.exec(t);
  if (m && counts(m.index)) return true;
  // A whole sentence before the first word of failure that restates the control ("Turn off sync" → "Sync is off.
  // New changes are not uploaded."): the page describes the state the control asked for.
  const lead = t.slice(0, firstBad);
  const cut = Math.max(lead.lastIndexOf(". "), lead.lastIndexOf("! "), lead.lastIndexOf(": "));
  if (cut > 0) {
    const sentence = lead.slice(0, cut);
    const own = (String(controlName || "").toLowerCase().match(/[a-z]{3,}/g) || []).filter((w) => !/^(?:the|and|for|all|your|this|that|with|from|into)$/.test(w));
    if (own.length >= 2 && own.filter((w) => new RegExp("\\b" + w.replace(/e$/, "")).test(sentence)).length >= 2) return true;
  }
  // Hebrew: the control's verb in another form ("השתק" → "הושתקו", "שמור" → "נשמרו")
  const bones = (w) => {
    let x = w;
    if (x.length > 3 && /^[הנמתי]/.test(x)) x = x.slice(1);
    if (x.length > 3 && x[0] === "ו") x = x.slice(1);
    x = x.replace(/(?:נו|תי|ים|ות|תם|תן|[והת])$/, (sfx) => (x.length - sfx.length >= 3 ? "" : sfx));
    return x.replace(/[וי]/g, "");
  };
  const heControl = (String(controlName || "").match(/[\u05D0-\u05EA]{3,}/g) || []).slice(0, 1).map((w) => ({ w, b: bones(w) })).filter((c) => c.b.length >= 3); // its first word: the verb
  if (heControl.length) {
    const re = /[\u05D0-\u05EA]{3,}/g;
    let hm;
    while ((hm = re.exec(lead))) {
      const b = bones(hm[0]);
      if (heControl.some((c) => c.b === b && c.w !== hm[0])) return true;
    }
  }
  for (const w of String(controlName || "").toLowerCase().match(/[a-z]{3,}/g) || []) {
    const stem = w.replace(/e$/, "");
    if (stem.length < 3) continue;
    const last = stem[stem.length - 1];
    const e = new RegExp(`\\b${stem}(?:${last})?e?d\\b`).exec(t);
    if (e && counts(e.index)) return true;
    for (const past of PAST_OF[w] || []) {
      const i = t.search(new RegExp(`\\b${past}\\b`));
      if (i !== -1 && counts(i)) return true;
    }
    // "Unfollow" → "You are no longer following Dana": the opposite, negated
    if (/^un[a-z]{3,}$/.test(w) && new RegExp(`(?:no longer|not|never|n['’]t)\\b[^.!?]{0,24}\\b${w.slice(2).replace(/e$/, "")}`).test(String(text || "").toLowerCase())) return true;
  }
  return false;
}
// "Upload complete. Files over 10 MB are rejected." states a general
// policy. Preserve actual partial failures ("Payment was rejected.").
function resultIsPolicy(name, text, words) {
  const end = text.search(/[.!]\s+/);
  if (end < 0 || !saysDone(name, text.slice(0, end), words)) return false;
  const rest = text.slice(end + 1).trim();
  return /^(?:[a-z-]+s)\s+(?:over|under|above|below|outside|without|with|from|after|before|that|which|exceeding)\b[^.!?]{1,80}\bare (?:not |automatically )?(?:rejected|refused|blocked|accepted|allowed|supported)[.!]?$/i.test(rest);
}
const FIELD_ROLES = /^(textbox|searchbox|combobox|listbox|spinbutton|slider|select)$/;
// A message that opens by saying the request itself went wrong. It counts even after a control that only asks to
// see something ("Load more" → "Failed to load more items", "Open report" → "Access denied").
const SAYS_REQUEST_FAILED = /^(?:error\b(?!\s+(?:code|log|logs|report|reports|rate|rates|messages?|counts?|budget|handling)\b)|oops\b|sorry\b|unfortunately\b|something went wrong|access (?:is |was )?denied|permission denied|forbidden\b|unauthori[sz]ed\b|not authori[sz]ed|(?:we |i )?(?:could(?:n['’]t| not)|can(?:['’]t|not)|were unable to|was unable to|are unable to)\b|unable to\b|failed to\b|failure to\b|(?:the |this |your )?(?:request|page|content|data|file|report|invoice|list|items?|results?|connection) (?:(?:could not|couldn['’]t|cannot|can['’]t) be (?:loaded|displayed|shown|found|retrieved|fetched|opened|read|generated|downloaded|reached|processed)|failed|is unavailable|was not found|timed out))|\b(?:failed|unable|could not|couldn['’]t|cannot|can['’]t) (?:to )?(?:load|fetch|retrieve|generate|open|display|show|download|find|connect|reach)\b|\b(?:loading|generation|download|request|connection|retrieval|lookup) (?:has )?failed\b|\btry again\b|^(?:שגיאה|אירעה (?:שגיאה|תקלה)|משהו השתבש|לא ניתן|אין (?:לך )?הרשאה|הגישה נדחתה|מצטערים|לצערנו|אופס|נכשל)/i;
const IRREGULAR = { frozen: "freez", sold: "sell", lost: "lose", broken: "break", withdrawn: "withdraw", taken: "take", held: "hold", paid: "pay", sent: "send" };
// past forms that do not end in -ed, by the verb a control would use
const PAST_OF = { leave: ["left"], send: ["sent"], pay: ["paid"], sell: ["sold"], buy: ["bought"], freeze: ["frozen", "froze"], hide: ["hidden", "hid"], withdraw: ["withdrawn", "withdrew"], take: ["taken", "took"], begin: ["begun", "began"], run: ["ran", "run"], hold: ["held"], break: ["broken", "broke"], set: ["set"], put: ["put"], quit: ["quit"], shut: ["shut"], make: ["made"], give: ["given", "gave"], write: ["written", "wrote"], choose: ["chosen", "chose"], bring: ["brought"], build: ["built"], spend: ["spent"], lend: ["lent"], keep: ["kept"], find: ["found"], get: ["got"], go: ["gone", "went"], do: ["done", "did"], win: ["won"], meet: ["met"], read: ["read"], draw: ["drawn", "drew"], throw: ["thrown", "threw"], swap: ["swapped"], forget: ["forgotten", "forgot"] };
// Controls that end, remove or switch something off. Negation and "ended"/"closed"/"off" are what their success
// looks like ("Unfollow" → "You are no longer following Dana").
const NEGATIVE_INTENT = /^(?:unfollow|unsubscribe|unfriend|uninstall|unlink|unpin|unassign|unpublish|unshare|unsave|unstar|unwatch|unregister|unenrol+|unlike|unmatch|leave|remove|delete|hide|mute|disable|deactivate|turn off|switch off|stop|cancel|block|sign out|log ?out|disconnect|revoke|opt out|decline|reject|dismiss|ignore|skip|close|end|pause|suspend|freeze|lock|restrict|archive|clear|empty|forget|erase|exit|quit|deny|ban|kick|expire|void|withdraw from|הסר|מחק|הסתר|השתק|בטל|חסום|התנתק|נתק|עזוב|סגור|השהה|נעל|דחה|התעלם|דלג|נקה|אפס)(?![\w\u05D0-\u05EA])/i;
const stemOf = (w) => {
  const x = String(w).toLowerCase().replace(/[^a-z]/g, "");
  if (IRREGULAR[x]) return IRREGULAR[x];
  return x
    .replace(/(?:ations?|ions?|ing|ed|es|ly|ment|s)$/, "")
    .replace(/([b-df-hj-np-tv-z])\1$/, "$1") // stopp(ed) → stop
    .replace(/e$/, "");
};
/**
 * Does the page only say what the control itself does? "Decline invitation" → "Invitation declined", "Freeze card" →
 * "Card frozen. No payments will go through." What counts is the first word of failure in the text: when that is the
 * control's own verb, the rest describes the result of it.
 */
function repeatsTheControl(controlName, words, text) {
  const name = String(controlName || "").trim();
  if (!name || !words.length) return false;
  const parts = name.split(/\s+/);
  let verb = parts.length <= 2 ? name : parts[0]; // the control's own verb: its first word, or a short name as a whole
  // "Mark as failed", "Move to rejected": the state the control sets is part of what it says it does
  const sets = /^(?:mark|flag|set|tag|label|report|move|change|log|record)\b.*?\b(?:as|to)\s+(.+)$/i.exec(name);
  if (sets) verb += " " + sets[1];
  const same = (w) => {
    // "not connected" after "Connect" is the opposite of what the control does
    if (/\b(?:not|never|no longer|no more|unable|cannot|can['’]t)\b|n['’]t\b|(?:^|\s)(?:לא|אין|אינ[וךהם]|טרם)(?=\s)/i.test(w)) return false;
    if (WORD_FAMILIES.some((re) => re.test(w) && re.test(verb))) return true;
    // the same word in another form: "restricted" ~ "Restrict access", "disabled" ~ "Disable alerts"
    if (/\s/.test(String(w).trim())) return false;
    const stem = stemOf(w);
    return stem.length >= 4 && new RegExp("(?:^|[^a-z])" + stem, "i").test(verb);
  };
  if (text) {
    const lower = String(text).toLowerCase();
    let first = null;
    let at = Infinity;
    for (const w of words) {
      const i = lower.indexOf(String(w).toLowerCase());
      if (i !== -1 && i < at) {
        at = i;
        first = w;
      }
    }
    if (first !== null) return same(first);
  }
  return words.every(same);
}

const ACTION_ALIASES = { navigate: "goto", open: "goto", tap: "click", input: "fill", enter: "fill", choose: "select", key: "press", "wait_for": "wait", sleep: "wait", assert: "expect", "accept_cookies": "dismiss_consent", consent: "dismiss_consent" };
const KNOWN = new Set(["goto", "click", "dblclick", "rightclick", "fill", "type", "clear", "select", "check", "uncheck", "press", "hover", "focus", "scroll", "submit", "wait", "back", "forward", "reload", "extract", "expect", "dismiss_consent", "snapshot"]);

/** Accept {action:"click",...} and the shorthand {"click": "#id"} / {"fill": {...}}. */
function normalizeStep(step) {
  if (typeof step === "string") {
    const m = /^(\w+)\s+(.*)$/s.exec(step.trim());
    step = m ? { action: m[1], target: m[2] } : { action: step.trim() };
  }
  let s = { ...step };
  if (!s.action) {
    const key = Object.keys(s).find((k) => KNOWN.has(k) || ACTION_ALIASES[k]);
    if (key) {
      const v = s[key];
      delete s[key];
      const action = ACTION_ALIASES[key] || key;
      if (v !== null && typeof v === "object" && !Array.isArray(v) && (v.target !== undefined || v.value !== undefined || v.url !== undefined || v.for !== undefined || v.key !== undefined || v.ms !== undefined || action === "wait" || action === "expect" || action === "extract" || action === "scroll" || action === "dismiss_consent")) {
        if (action === "wait" && v.for === undefined && v.ms === undefined) s = { ...s, action, for: v };
        else if (action === "expect" && v.that === undefined) s = { ...s, action, that: v };
        else if (action === "extract" && v.query === undefined) s = { ...s, action, query: v };
        else s = { ...s, ...v, action };
      } else if (action === "goto") s = { ...s, action, url: v };
      else if (action === "press") s = { ...s, action, key: v };
      else if (action === "wait") s = typeof v === "number" ? { ...s, action, ms: v } : { ...s, action, for: typeof v === "string" ? { text: v } : v };
      else if (action === "back" || action === "forward" || action === "reload" || action === "snapshot" || action === "dismiss_consent") s = { ...s, action };
      else s = { ...s, action, target: v };
    }
  }
  if (s.action) s.action = ACTION_ALIASES[s.action] || s.action;
  if (s.selector !== undefined && s.target === undefined) s.target = s.selector;
  if (s.text !== undefined && s.value === undefined && (s.action === "fill" || s.action === "type")) s.value = s.text;
  if (s.option !== undefined && s.value === undefined) s.value = s.option;
  return s;
}

class Session {
  constructor(engine, options = {}) {
    this.engine = engine;
    this.options = { strict: false, mapChars: 0, stepTimeoutMs: 15000, ...options };
    this.nav = null; // last navigation outcome
    this.steps = [];
    this.workflow = new WorkflowTracker();
    this.observedWrite = false;
    this.layout = options.layout || null; // LayoutChecker (auto mode): answers "is this element covered?" for the light engine
    this.typed = []; // text this session typed into fields (text that is merely echoed back is not a message from the page)
  }

  get sentNonGet() {
    return this.observedWrite || Boolean(this.engine.sentNonGet);
  }

  // ------------------------------------------------------------------ observation
  async pageState() {
    return (await this._assessPage()).state;
  }

  async _assessPage(workflow = false, reply = false) {
    const info = await this.engine.pageInfo();
    if (!info) return { state: { kind: "no_page" } };
    let signals = null;
    try {
      signals = await this.engine.call("pageSignals", { workflow, reply });
    } catch (e) {
      return { state: { kind: "unknown", detail: String(e.message || e) } };
    }
    return { state: classifyPage(info, signals), signals };
  }

  async observe(opts = {}) {
    const info = await this.engine.pageInfo();
    if (!info) return { url: null, title: "", state: { kind: "no_page" }, map: "" };
    const mode = opts.map === undefined ? "full" : opts.map;
    const state = await this.pageState();
    let map = "";
    let snap = { interactive: 0, truncated: false, lines: 0 };
    if (mode !== "none") {
      snap = await this.engine.call("snapshot", { mode, maxChars: opts.maxChars || this.options.mapChars || 0, links: opts.links || "auto" });
      map = snap.text;
    }
    const out = { url: info.url, title: info.title, http_status: info.status, state, map, interactive: snap.interactive, truncated: Boolean(snap.truncated) };
    if (opts.sizes !== false) {
      const html = await this.engine.call("outerHTML");
      const htmlBytes = Buffer.byteLength(html);
      const mapBytes = Buffer.byteLength(map);
      const htmlTokens = estimateTokens(html);
      const mapTokens = estimateTokens(map);
      out.size = {
        map_bytes: mapBytes,
        map_tokens_est: mapTokens,
        html_bytes: htmlBytes,
        html_tokens_est: htmlTokens,
        token_reduction_vs_html: htmlTokens ? +(1 - mapTokens / htmlTokens).toFixed(4) : 0,
      };
      if (opts.keepHtml) out.html = html;
    }
    return out;
  }

  async extract(spec) {
    const raw = await this.engine.call("extract", spec);
    return raw;
  }

  // ------------------------------------------------------------------ step entry point
  async step(input) {
    const step = normalizeStep(input);
    const t0 = Date.now();
    const rec = { index: this.steps.length, action: step.action, status: "failed", reason: null, verified: false };
    if (step.target !== undefined) rec.target = step.target;
    if (step.note) rec.note = step.note;
    try {
      if (!step.action || !KNOWN.has(step.action)) {
        rec.reason = { code: "unknown_action", message: `unknown action ${JSON.stringify(input).slice(0, 120)}` };
      } else {
        await this._dispatch(step, rec);
      }
    } catch (e) {
      rec.status = "failed";
      rec.reason = { code: "internal_error", message: String((e && e.stack) || e).split("\n").slice(0, 3).join(" | ") };
    }
    if (rec.status === "ok" && step.expect) {
      const ex = await this._expect(step.expect);
      rec.expect = ex;
      if (!ex.pass) {
        rec.status = "failed";
        rec.reason = { code: "expectation_failed", message: ex.failures.join("; ") };
      }
    }
    if (rec.status === "no_effect" && step.allow_no_effect) {
      rec.status = "ok";
      rec.verified = false;
      rec.note = (rec.note ? rec.note + "; " : "") + "no observable effect (allowed by scenario)";
    }
    if (step.optional) rec.optional = true;
    rec.ms = Date.now() - t0;
    this.steps.push(rec);
    return rec;
  }

  async _dispatch(step, rec) {
    if (["goto", "back", "forward", "reload"].includes(step.action)) this.workflow.reset();
    switch (step.action) {
      case "goto":
        return this._goto(step, rec);
      case "back":
      case "forward":
      case "reload":
        return this._history(step, rec);
      case "wait":
        return this._wait(step, rec);
      case "extract":
        return this._extractStep(step, rec);
      case "expect":
        return this._expectStep(step, rec);
      case "snapshot": {
        const o = await this.observe({ map: step.mode || "full", sizes: false });
        rec.status = "ok";
        rec.verified = true;
        rec.map = o.map;
        return undefined;
      }
      case "dismiss_consent":
        return this._consent(step, rec);
      default:
        return this._act(step, rec);
    }
  }

  // ------------------------------------------------------------------ navigation
  async _judgeNavigation(nav, rec, { formSubmit = false, before = null, requested = null, allowLoginRedirect = false, control = null, step = null, allowPageErrors = false } = {}) {
    this.nav = nav;
    const effect = rec.effect || (rec.effect = {});
    effect.navigation = { url: nav.url, status: nav.status, via: nav.source, chain: nav.chain && nav.chain.length > 1 ? nav.chain : undefined, new_tab_opened_in_place: nav.newTab || undefined, ms: nav.ms };
    if (nav.download) {
      effect.download = nav.download;
      rec.status = nav.ok ? "ok" : "failed";
      rec.verified = true;
      effect.summary = `download: ${nav.download.filename} (${nav.download.contentType}, ${nav.download.bytes} bytes)`;
      if (!nav.ok) rec.reason = { code: "http_error", message: `download answered HTTP ${nav.status}` };
      return;
    }
    if (nav.noContent) {
      rec.status = "no_effect";
      rec.verified = true;
      effect.summary = `server answered HTTP ${nav.status} with no content; page unchanged`;
      rec.reason = { code: "no_content", message: effect.summary };
      return;
    }
    if (nav.error || !nav.committed) {
      rec.status = "failed";
      rec.verified = true;
      rec.reason = { code: (nav.error && nav.error.code) || "navigation_failed", message: (nav.error && nav.error.message) || "navigation did not produce a page", url: nav.url };
      effect.summary = "navigation failed: " + rec.reason.message;
      return;
    }
    const byAction = Boolean(step);
    const checkReply = byAction && !allowPageErrors && !control?.disclosure &&
      (formSubmit || step.action === "submit" || control?.role === "button" ||
       (step.action === "press" && /^Enter$/i.test(step.key)) ||
       (control?.role === "link" && STARTS_WITH_ACTION.test(control.name || "")));
    const { state, signals: sig } = await this._assessPage(byAction, checkReply);
    rec.page_state = state;
    rec.verified = true;
    if (nav.settle && nav.settle.settled === false) (rec.warnings = rec.warnings || []).push(`page did not become quiet within the time limit (${JSON.stringify(nav.settle.pending || {})}); snapshot may be incomplete`);
    if (byAction && !sig) {
      rec.status = "failed";
      rec.verified = false;
      rec.reason = { code: "navigation_unverified", message: "could not inspect the page reached by the action", url: nav.url };
    } else if (byAction && (state.kind === "login_page" || (sig.loginForm && (nav.status === 401 || nav.status === 403))) && !expectsLogin(before, control, step)) {
      rec.status = "failed";
      rec.reason = loginRequired(nav.url, "the action led to a sign-in page instead of completing");
    } else if (state.kind === "blocked") {
      rec.status = "failed";
      rec.reason = { code: "blocked_page", message: `the site answered with a block page (${state.reason}${state.detail ? ": " + state.detail : ""})`, url: nav.url };
    } else if (state.kind === "error") {
      rec.status = "failed";
      rec.reason = { code: state.reason === "http_error" ? "http_error" : "error_page", message: state.detail || "error page", url: nav.url };
    } else if (state.kind === "empty") {
      rec.status = "failed";
      rec.reason = { code: "empty_page", message: state.reason === "javascript_required" ? "page needs JavaScript that did not run: " + state.detail : state.reason === "application_did_not_render" ? "the page's application did not draw anything (its container is empty)" : "the page has no content", url: nav.url };
    } else {
      rec.status = "ok";
      // A control that performs something (a form, a button) and lands on a new page: errors that page shows, and that
      // the page before did not show, are the outcome of the action. A plain link only opens content.
      const acted = formSubmit || (byAction && !allowPageErrors && control && control.role === "button" && !control.disclosure);
      if (acted && sig) {
        const errs = (sig.errors || []).filter((e) => e.kind === "invalid-field" || sentiment(e.text) === "error" || (formSubmit && e.kind === "error-style" && sentiment(e.text) !== "success"));
        const prior = new Set(((before && before.errors) || []).map((e) => e.text));
        const fresh = errs.filter((e) => !prior.has(e.text));
        if (fresh.length) {
          rec.status = "failed";
          rec.reason = { code: "page_reported_error", message: (formSubmit ? "the page shown after submitting reports: " : "the page reached by this action reports: ") + fresh.slice(0, 3).map((e) => short(e.text, 120)).join(" | ") };
          (rec.signals = rec.signals || {}).page_errors = fresh.slice(0, 5).map((e) => e.text);
        }
      }
      // Any action (link or button) that lands on a short page whose main heading reports a failed outcome:
      // "Payment declined", "This invitation has expired".
      if (rec.status === "ok" && byAction && sig && !allowPageErrors) {
        const oh = sig.outcomeHeading;
        if (oh) {
          const thin = !oh.info && oh.around < 600 && oh.sentences <= 5;
          const echo = control && repeatsTheControl(control.name, oh.words);
          if (thin && !echo && !(control && control.disclosure)) {
            rec.status = "failed";
            rec.reason = { code: "page_reported_error", message: `the page reached by this action says: ${short(oh.text, 120)}`, url: nav.url };
            (rec.signals = rec.signals || {}).page_errors = [oh.text];
          } else {
            (rec.signals = rec.signals || {}).possible_page_errors = [oh.text];
            (rec.warnings = rec.warnings || []).push(`the heading of the new page mentions a problem ("${short(oh.text, 80)}") but it was not treated as an error: ${thin ? "it repeats what the control itself says" : "it reads as a help text, not as a short result page"}`);
          }
        }
      }
      if (state.kind === "consent_wall") (rec.warnings = rec.warnings || []).push("a consent screen covers this page; use dismiss_consent");
      if (state.kind === "login_page") {
        const first = requested || nav.chain?.[0]?.url || nav.url;
        const bounced = !byAction && !LOGIN_ADDRESS.test(pathOnly(first)) && (pathOnly(first) !== pathOnly(nav.url) || RETURN_PARAM.test(nav.url));
        if (bounced && !allowLoginRedirect) {
          rec.status = "failed";
          rec.reason = loginRequired(nav.url, `the site redirected to a sign-in page instead of the requested page (${pathOf(first)})`);
        } else (rec.warnings = rec.warnings || []).push(bounced || step?.allow_login_redirect ? "the site redirected to a sign-in page (allowed by the step)" : "this is a login page");
      }
      if (byAction && rec.status === "ok") {
        const regression = this.workflow.transition(before, sig, control, step);
        if (regression) {
          rec.status = "failed";
          rec.reason = regression;
        }
      }
      // The server can answer in a plain paragraph below a neutral heading.
      // Compare visible lines, so unchanged instructions on the form don't count.
      if (rec.status === "ok" && checkReply && state.kind === "ok" && sig.replyLines?.length) {
        const { added } = diffLines(before.lines, sig.replyLines);
        if (added.length && added.length <= 6) {
          const { failures } = await this._messageVerdict({ before, after: sig, added, control, action: step.action, landing: true });
          if (failures.length) {
            rec.status = "failed";
            rec.reason = { code: "page_reported_error", message: "the page reached by this action says: " + short(failures[0].text), url: nav.url };
            (rec.signals = rec.signals || {}).page_messages = failures.slice(0, 5).map(f => short(f.text, 200));
          }
        }
      }
    }
    effect.summary = `${rec.status === "ok" ? "navigated to" : "landed on"} ${pathOf(nav.url)} (HTTP ${nav.status})`;
  }

  async _goto(step, rec) {
    let url = step.url || step.target;
    if (!url) {
      rec.reason = { code: "bad_step", message: "goto needs a url" };
      return;
    }
    const info = await this.engine.pageInfo();
    try {
      url = new URL(url, info ? info.url : undefined).href;
    } catch {
      rec.reason = { code: "invalid_url", message: `not a valid URL: ${url}` };
      return;
    }
    rec.url = url;
    // Same rule in both engines: local files are opened only when the scenario says so (options.allow_file).
    if (/^file:/i.test(url) && !(this.engine.options && this.engine.options.allowFile)) {
      rec.reason = { code: "invalid_url", message: "file: URLs are disabled (set options.allow_file to open local files)" };
      return;
    }
    if (!/^(https?|file|data|about):/i.test(url)) {
      rec.reason = { code: "invalid_url", message: `cannot open ${url.split(":")[0]}: URLs` };
      return;
    }
    const nav = await this.engine.navigate({ url, method: "GET", source: "goto" });
    await this._judgeNavigation(nav, rec, { requested: url, allowLoginRedirect: Boolean(step.allow_login_redirect) });
  }

  async _history(step, rec) {
    const nav = await (step.action === "back" ? this.engine.back() : step.action === "forward" ? this.engine.forward() : this.engine.reload());
    if (nav.error && nav.error.code === "no_history") {
      rec.status = "blocked";
      rec.reason = nav.error;
      return;
    }
    if (nav.sameDocument) {
      rec.status = "ok";
      rec.verified = true;
      rec.effect = { summary: `history ${step.action} within the page → ${pathOf(nav.url)}` };
      return;
    }
    await this._judgeNavigation(nav, rec);
  }

  // ------------------------------------------------------------------ waiting / assertions / extraction
  async _wait(step, rec) {
    const timeoutMs = step.timeout_ms || this.options.stepTimeoutMs;
    if (step.ms !== undefined && step.for === undefined) {
      const r = await this.engine.advance(Number(step.ms));
      rec.status = "ok";
      rec.verified = true;
      rec.effect = { summary: `waited ${step.ms}ms of page time (${r.realMs !== undefined ? r.realMs + "ms real" : "real time"})` };
      return;
    }
    let cond = step.for === undefined ? {} : step.for;
    if (typeof cond === "string") cond = { text: cond };
    if (cond.selector !== undefined) cond = { target: cond.selector };
    if (cond.gone !== undefined) cond = typeof cond.gone === "string" && !/^(@|css=|xpath=|#|\.|\[)/.test(cond.gone) ? { text_gone: cond.gone } : { target_gone: cond.gone };
    const r = await this.engine.waitCondition(cond, { timeoutMs });
    rec.wait = { for: cond, ms: r.ms };
    rec.verified = true;
    if (r.ok) {
      rec.status = "ok";
      rec.effect = { summary: "condition met after " + r.ms + "ms" };
    } else {
      rec.status = "failed";
      rec.reason = {
        code: "timeout",
        message: r.reason === "page-idle" ? `condition not met and the page went idle (nothing pending could make it true) after ${r.ms}ms` : `condition not met within ${timeoutMs}ms`,
        waited_for: cond,
      };
      if (await this._staticPage()) rec.reason.certain = true; // no scripts: nothing can ever change this page
    }
  }

  /** A page without any script: what it contains is the same in every engine. */
  async _staticPage() {
    if (this.engine.kind !== "light") return false;
    try {
      const sig = await this.engine.call("pageSignals");
      return sig.scripts === 0 && sig.frames === 0;
    } catch {
      return false;
    }
  }

  async _expect(conditions) {
    const failures = [];
    const info = await this.engine.pageInfo();
    const url = info ? info.url : "";
    for (const [key, want] of Object.entries(conditions)) {
      if (key === "url_contains") {
        if (!url.includes(want)) failures.push(`url ${url} does not contain ${JSON.stringify(want)}`);
      } else if (key === "url_matches") {
        if (!new RegExp(want).test(url)) failures.push(`url ${url} does not match /${want}/`);
      } else if (key === "url") {
        if (url !== want) failures.push(`url is ${url}, expected ${want}`);
      } else if (key === "title_contains") {
        if (!String(info ? info.title : "").toLowerCase().includes(String(want).toLowerCase())) failures.push(`title ${JSON.stringify(info ? info.title : "")} does not contain ${JSON.stringify(want)}`);
      } else if (key === "text") {
        for (const t of [].concat(want)) if (!(await this.engine.call("hasText", t))) failures.push(`text not found: ${JSON.stringify(t)}`);
      } else if (key === "no_text") {
        for (const t of [].concat(want)) if (await this.engine.call("hasText", t)) failures.push(`unexpected text present: ${JSON.stringify(t)}`);
      } else if (key === "target" || key === "visible") {
        for (const t of [].concat(want)) {
          const r = await this.engine.call("resolve", t);
          if (!r.ok || r.hidden) failures.push(`not present/visible: ${JSON.stringify(t)}`);
        }
      } else if (key === "no_target" || key === "hidden") {
        for (const t of [].concat(want)) {
          const r = await this.engine.call("resolve", t);
          if (r.ok && !r.hidden) failures.push(`unexpectedly present: ${JSON.stringify(t)}`);
        }
      } else if (key === "value") {
        const r = await this.engine.call("resolve", want.target);
        if (!r.ok) failures.push(`value check: ${r.message}`);
        else {
          const st = await this.engine.call("state", r.ref);
          if (want.equals !== undefined && String(st.value) !== String(want.equals)) failures.push(`value is ${JSON.stringify(st.value)}, expected ${JSON.stringify(want.equals)}`);
          if (want.checked !== undefined && Boolean(st.checked) !== Boolean(want.checked)) failures.push(`checked is ${st.checked}, expected ${want.checked}`);
        }
      } else if (key === "state") {
        const st = await this.pageState();
        if (st.kind !== want) failures.push(`page state is ${st.kind}, expected ${want}`);
      } else {
        failures.push(`unknown expectation ${key}`);
      }
    }
    return { pass: failures.length === 0, failures };
  }

  async _expectStep(step, rec) {
    const ex = await this._expect(step.that || {});
    rec.verified = true;
    rec.expect = ex;
    if (ex.pass) rec.status = "ok";
    else rec.reason = { code: "expectation_failed", message: ex.failures.join("; ") };
  }

  async _extractStep(step, rec) {
    const res = await this.extract(step.query || {});
    rec.extraction = res;
    rec.verified = true;
    const query = step.query || {};
    const required = (k) => Boolean(query[k] && typeof query[k] === "object" && query[k].required);
    // An element that is in the page but hidden is reported as exactly that. It does not stop the run: the steps
    // before it happened, and the steps after it may be what makes the element visible.
    const hidden = Object.entries(res).filter(([k, v]) => !v.found && v.reason === "not_visible" && !required(k)).map(([k]) => k);
    const missing = Object.entries(res).filter(([k, v]) => !v.found && !hidden.includes(k)).map(([k]) => k);
    if (hidden.length) (rec.warnings = rec.warnings || []).push(`no visible content for: ${hidden.join(", ")} (the element exists but is hidden)`);
    if (missing.length && !step.allow_missing) {
      rec.status = "failed";
      rec.reason = { code: "not_found", message: "nothing extracted for: " + missing.map((k) => k + (res[k].reason === "not_visible" ? " (hidden)" : "")).join(", ") };
    } else rec.status = "ok";
  }

  // ------------------------------------------------------------------ covers the light engine cannot rule out
  /**
   * The light engine found a positioned layer that may lie over the target and has no geometry to decide.
   * With a layout checker (auto mode) the question is answered by a real layout engine on a copy of the page as it
   * is now. Without one, the step is not confirmed: either the estimate is reported, or the element is not clicked.
   */
  async _coverVerdict(ref, chk, rec) {
    const why = chk.cover_risk || [chk.by];
    const note = (rec.layout_check = { asked_because: why, verdict: "not_checked" });
    if (this.layout) {
      const snap = await this.engine.call("serializeForLayout", ref);
      if (snap.ok) {
        const v = await this.layout.check(snap);
        note.verdict = v.verdict;
        note.ms = v.ms;
        if (v.by) note.by = v.by;
        if (v.verdict === "inconclusive") note.detail = v.message;
        if (v.verdict === "clear") return { ok: true };
        if (v.verdict === "obscured") return { ok: false, code: "obscured", message: `another element receives the click: ${v.by} (checked with the layout of the full browser engine)`, by: v.by, certain: true };
        if (v.verdict === "hidden") return { ok: false, code: "not_visible", message: `${v.message} (checked with the layout of the full browser engine)`, certain: true };
      } else {
        note.verdict = "inconclusive";
        note.detail = snap.reason;
      }
    }
    if (chk.needs_layout) return { ...chk, needs_layout: undefined, ok: false }; // very likely covered: reported as the estimate it is
    return {
      ok: false,
      code: "not_verifiable_without_layout",
      message: `a positioned layer may lie over this element (${why.join("; ")}). The light engine has no layout to check that, so the element was not clicked and the step is not confirmed`,
      maybe_by: why,
      unverified: true,
    };
  }

  // ------------------------------------------------------------------ new plain-text messages
  /**
   * Text that appeared with this action and reports that it went wrong, although nothing marks it as an error
   * (no role, no error class). `failures` fail the step; `hints` are only reported.
   */
  async _messageVerdict({ before, after, added, transient, inserted, written, control, action, landing = false }) {
    const failures = [];
    const hints = [];
    const b = before.notices || { list: [] };
    const a = after.notices || { list: [] };
    const addedChars = added.reduce((sum, l) => sum + l.length, 0);
    const smallReaction = added.length <= 6 && addedChars <= 600; // the page answered with a few lines, not with a block of content
    // the whole reaction is a line or two: a short answer to the action, not content
    const tiny = added.length <= 3 && addedChars <= 240;
    // what kind of control was used
    const name = control ? String(control.name || control.text || "") : "";
    const label = name.trim();
    const namesTopic = ((NAMES_A_TOPIC.test(label) || TOPIC_AFTER_WORDS.test(label)) && (!STARTS_WITH_ACTION.test(label) || NOUN_OR_VERB.test(label))) || PLURAL_NOUN.test(label) || SECTION_NAME.test(label);
    const asksForContent = Boolean(control && (control.disclosure || ASKS_FOR_CONTENT.test(label) || /^(?:שאלות|פרטי)(?:\s|$)/.test(label) || namesTopic));
    const isField = Boolean(control && FIELD_ROLES.test(control.role || "")) && (action === "click" || action === "dblclick"); // clicking into a field only focuses it
    const classify = async (texts) => {
      try {
        return await this.engine.call("classifyTexts", texts);
      } catch {
        return texts.map(() => ({ v1: [], v2: [], ask: false }));
      }
    };
    /** Is the problem only mentioned inside text that this session typed itself (a comment that is echoed back)? */
    const echoOfTyped = async (text) => {
      const lower = text.toLowerCase();
      let rest = lower;
      for (const t of this.typed) if (t.length >= 4 && rest.includes(t.toLowerCase())) rest = rest.split(t.toLowerCase()).join(" ");
      if (rest === lower) return false;
      const [c] = await classify([rest]);
      return !c || (!c.v1.length && !c.v2.length);
    };
    // the new lines other than the message itself ("Order placed" above "Not available for pick-up")
    const otherLines = (text) => added.filter((l) => !l.includes(text.slice(0, 30))).join(" ");
    const asksQuery = ASKS_A_QUERY.test(name.trim());
    const negativeIntent = NEGATIVE_INTENT.test(name.trim());
    const verdict = async ({ text, v1, v2, isNew, n }) => {
      const neg = (n && n.neg) || [];
      const words = [...v1, ...v2];
      // Strong words ("declined", "failed", "expired", "could not"…) count as they are. Rule-like words ("invalid",
      // "not available", "sold out", "must", "cannot") count where a message is expected: next to a field, freshly
      // written into a message area, or when they are the whole answer of the page and nothing says the action was done.
      // Plain negation ("Printer not connected", "already a member") is the weakest sign: it counts only as a
      // freshly written whole answer.
      const inMessagePlace = Boolean(n && (n.field || (isNew && n.cue)));
      // After a control that ends or removes something, negation and "ended"/"closed"/"off" describe its success:
      // there only the other rule-like words count ("not possible", "wrong password").
      const usable = negativeIntent ? v2.length - (n ? n.endings || 0 : 0) : v2.length;
      const answers = Boolean(n) && tiny && ((usable > 0 && (isNew || n.cue || n.states > 0)) || (!negativeIntent && neg.length > 0 && (isNew || n.cue)));
      const wholeAnswer = answers && !saysDone(name, text, [...words, ...neg]) && !saysDone(name, otherLines(text), []);
      // "Status: cancelled", "Opening hours: closed on Sundays" — a state shown as the value of a label is data
      const valueOfLabel = Boolean(n && n.labelled) && v1.length === 0 && v2.length > 0 && n.endings === v2.length;
      const strong = v1.length > 0 || (v2.length > 0 && inMessagePlace && !valueOfLabel) || (wholeAnswer && !valueOfLabel);
      if (!strong && !words.length) return; // plain negation in ordinary text: nothing to report
      if (!words.length) words.push(...neg);
      let why = "";
      if (!strong) why = "only rule-like words, outside a message area";
      else if (after.outageInfo && /\b(?:maintenance|unavailable|offline|not available|outage)\b|תחזוקה|זמי[ןנ]|מושבת/i.test(text)) why = "information about the service";
      else if (landing && n?.heading && !v1.length && !n.states) why = "a form or section heading";
      else if (resultIsPolicy(name, text, words)) why = "a rule following a confirmation";
      else if (/^(?:undo|roll back|rollback|revert)\b/i.test(label) && /^(?:rolled back|reverted)$/i.test(words[0]) && !v1.length && !neg.length) why = "the requested rollback";
      else if (after.loginForm && /^(?:sign[ -]?in|log[ -]?in|כניסה|התחברות)(?: to continue)?$/i.test(text)) why = "the sign-in form's label";
      else if (n?.heading && /^review(?: (?:your )?(?:order|details|application))?$/i.test(text) &&
        added.some((line) => /@\d+ button "(?:finish|submit|confirm|place order|complete)\b/i.test(line))) why = "a review step with a new submission control";
      else if (asksQuery && EMPTY_ANSWER.test(text)) why = "an empty answer to a search";
      else if (asksForContent && !SAYS_REQUEST_FAILED.test(text.trim())) why = "the control is there to show content";
      else if (isField) why = "it appeared when a field was entered, as a hint";
      else if (n && n.items >= 3 && listEntries >= 2) why = "one of several new entries in a list";
      else if (n && n.dialog ? n.around > 700 : !smallReaction) why = "it came with a larger block of new content";
      else if (repeatsTheControl(name, words, text)) why = "it repeats what the control itself says";
      else if (await echoOfTyped(text)) why = "it repeats text that was typed into the page";
      if (why) hints.push({ text, why });
      else failures.push({ text, weak: v1.length === 0 });
    };
    // The new lines of the page, as plain text. The ones that use words of failure are looked up on the page (what
    // block they are in, whether it is a message area, a dialog, a list); plain negation only in a short answer.
    const plain = [];
    for (const l of added) {
      if (/^@\d+\s|\]\(@\d+\)/.test(l)) continue; // a control or a link: its caption is not a message
      const text = l.replace(/^(?:[-*>#]+\s+)+/, "").replace(/^\[[a-z][a-z -]{1,20}\]\s+/i, "").trim(); // "- item", "# heading", "[alert] text"
      if (text.length >= 4 && text.length <= 300 && /[A-Za-z\u05D0-\u05EA]{2}/.test(text) && plain.length < 60) plain.push(text);
    }
    const lines = tiny ? plain.slice(0, 4) : []; // the lines of a short answer
    const covers = (x, y) => x.includes(y.slice(0, 30)) || y.includes(x.slice(0, 30));
    // Is this text part of what is new on the page map? (A node that was replaced by an identical one is not.)
    const squash = (t) => stripRefs(String(t)).toLowerCase().replace(/[^a-z0-9\u05D0-\u05EA]+/g, "");
    const newOnMap = added.map(squash);
    const writtenText = (inserted || []).filter((t) => typeof t === "string").map(squash).filter((t) => t.length >= 4);
    const onMap = (text) => {
      const whole = squash(text);
      if (!whole) return false;
      const head = whole.slice(0, 24);
      if (newOnMap.some((l) => l.includes(head))) return true; // the block's text starts on a new line
      // or the part of the block that was written is on a new line (a status in a line of its own controls, a table cell)
      return writtenText.some((t) => {
        const common = whole.includes(t.slice(0, 24)) ? t : t.includes(head) ? whole : null;
        return common !== null && newOnMap.some((l) => l.includes(common.slice(0, 24)));
      });
    };
    const fresh = [];
    const taken = new Set();
    // 1. text that was written into the page during this action: the engine looked at the very nodes
    for (const n of written || []) {
      if (!n || taken.has(n.text) || !onMap(n.text)) continue;
      taken.add(n.text);
      fresh.push(Object.assign({ isNew: true }, n));
    }
    // 2. text that was already in the page and is only shown now: found through the new lines of the page map
    const classes = plain.length ? await classify(plain) : [];
    const wanted = plain.filter((text, i) => {
      const c = classes[i];
      if (!c || fresh.some((n) => covers(n.text, text))) return false;
      return c.v1.length > 0 || c.v2.length > 0 || (tiny && Boolean(control) && !isField && (c.neg || []).length > 0);
    });
    let found = [];
    try {
      found = wanted.length ? await this.engine.call("noticesFor", wanted.slice(0, 12)) : [];
    } catch {
      found = [];
    }
    const writtenNow = (text) => (inserted || []).some((t) => typeof t === "string" && t.length >= 4 && covers(t, text));
    for (const n of found) {
      if (!n || taken.has(n.text)) continue;
      taken.add(n.text);
      fresh.push(Object.assign({ isNew: landing || writtenNow(n.text) }, n));
    }
    // 3. text shown through an attribute (the value of a read-only field, the label of an icon)
    const shownBefore = new Set(b.list.map((n) => n.text));
    for (const n of a.list) {
      if (shownBefore.has(n.text) || taken.has(n.text)) continue;
      taken.add(n.text);
      fresh.push(Object.assign({ isNew: true }, n));
    }
    const listEntries = fresh.filter((n) => n.items >= 3).length;
    for (const n of fresh) {
      if (n.ask) continue; // "Are you sure? This cannot be undone." is a question, not an outcome
      if (!n.v1.length && !n.v2.length && !(n.neg || []).length) continue; // only marked: see below
      await verdict({ text: n.text, v1: n.v1, v2: n.v2, isNew: n.isNew, n });
    }
    // messages that were shown and taken away again while the action settled (toasts)
    const gone = (transient || []).filter((t) => !fresh.some((n) => n.text.includes(t.slice(0, 40))) && !shownBefore.has(t) && !failures.some((f) => f.text.includes(t.slice(0, 40))));
    if (gone.length) {
      const classified = await classify(gone.slice(0, 8));
      for (let i = 0; i < classified.length; i++) {
        const c = classified[i];
        if (!c || (!c.v1.length && !c.v2.length) || c.ask) continue;
        const text = short(gone[i], 200);
        if (text.length > 260) continue;
        const before1 = failures.length;
        await verdict({ text, v1: c.v1, v2: [], isNew: true, n: null });
        if (failures.length > before1) failures[failures.length - 1].transient = true;
      }
    }
    // the control's own caption turned into a failure word ("Save" → "Failed — retry")
    if (control && control.after_text && control.after_text !== control.text) {
      const [c] = await classify([control.after_text]);
      // "Add to cart" → "Sold out" is a refusal too; "Follow" → "Following" and "Save" → "Saved" are not
      const bad = c ? [...c.v1, ...(c.states > 0 ? c.v2 : [])] : [];
      if (bad.length && !c.ask && !repeatsTheControl(name, bad, control.after_text) && !saysDone(name, control.after_text, bad)) failures.push({ text: `the control now reads "${short(control.after_text, 100)}"` });
    }
    // What the page itself marks as an error (red text, an error class, an alert role, a ❌) counts whatever its words
    // are, when it is the page's short answer to an action. And the other way round: a line the page marks as a
    // success is not a refusal just because it uses a rule word.
    if (tiny && control && !isField && !asksForContent) {
      const marked = fresh.filter((n) => n.bad || n.good).map((n) => ({ text: n.text, bad: n.bad, good: n.good }));
      const rest = lines.filter((text) => !fresh.some((n) => covers(n.text, text)));
      let marks = [];
      try {
        marks = rest.length ? await this.engine.call("marksFor", rest) : [];
      } catch {
        marks = [];
      }
      rest.forEach((text, i) => {
        const m = marks[i];
        if (m && m.found && (m.bad || m.good)) marked.push({ text, bad: m.bad, good: m.good });
      });
      for (const m of marked) {
        const text = m.text;
        if (m.good && !m.bad) {
          // marked as a success: only strong words ("failed", "declined") still count
          for (let k = failures.length - 1; k >= 0; k--) {
            if (failures[k].weak && covers(failures[k].text, text)) hints.push({ text: failures.splice(k, 1)[0].text, why: `the page marks it as a success (${m.good})` });
          }
          continue;
        }
        if (!m.bad || m.good) continue;
        if (failures.some((f) => covers(f.text, text))) continue;
        // colour alone marks a sentence, not a number: "Discount: −$10.00" in red is a price
        const wordsIn = (text.match(/[A-Za-z\u05D0-\u05EA]{2,}/g) || []).length;
        if ((m.bad === "red text" || m.bad === "a red box") && !(wordsIn >= 3 || (wordsIn >= 2 && /[.!]\s*$/.test(text)))) continue;
        const [c] = await classify([text]);
        if (c && c.ask) continue; // "Are you sure?"
        if (saysDone(name, text, [])) continue;
        if (await echoOfTyped(text)) continue;
        for (let k = hints.length - 1; k >= 0; k--) if (covers(hints[k].text, text)) hints.splice(k, 1);
        failures.push({ text, marked: m.bad });
      }
    }
    return { failures, hints };
  }

  // ------------------------------------------------------------------ element actions
  async _act(step, rec) {
    const engine = this.engine;
    const action = step.action;
    const info0 = await engine.pageInfo();
    if (!info0) {
      rec.status = "blocked";
      rec.reason = { code: "no_page", message: "no page is open; start with goto" };
      return;
    }
    const needsTarget = !(action === "press" || action === "scroll");
    let res = null;
    if (step.target !== undefined && step.target !== null) {
      res = await engine.call("resolve", step.target, { strict: Boolean(step.strict || this.options.strict), allowHidden: Boolean(step.force) });
      if (!res.ok) {
        rec.status = "blocked";
        rec.reason = { code: res.code, message: res.message };
        if (res.candidates) rec.reason.candidates = res.candidates;
        if (res.code === "not_found" && (await this._staticPage())) rec.reason.certain = true; // no scripts: the element is missing in every engine
        return;
      }
      rec.resolved = { ref: res.ref, role: res.role, name: res.name, matched: res.matched };
      if (res.inFrame) rec.resolved.in_frame = true;
      if (res.rebound) rec.resolved.rebound = true;
      if (res.warning) (rec.warnings = rec.warnings || []).push(res.warning);
    } else if (needsTarget) {
      rec.status = "blocked";
      rec.reason = { code: "no_target", message: `${action} needs a target` };
      return;
    }
    const ref = res ? res.ref : null;

    // actionability
    const checkKind = action === "dblclick" || action === "rightclick" || action === "submit" || action === "focus" ? "click" : action === "press" ? "focus" : action;
    let point = null;
    // plain-text messages are only judged for actions that can have an outcome (not for typing, focus, scrolling)
    const wantsMessages = !(action === "fill" || action === "type" || action === "clear" || action === "focus" || action === "scroll" || action === "hover");
    const probeOpts = { notices: wantsMessages, workflow: wantsMessages };
    let pre = null; // { probe, state } taken in the same pass as the check
    if (ref !== null && !step.force) {
      pre = await engine.call("preflight", ref, checkKind, { skipCover: action === "focus" || action === "press", probe: probeOpts });
      let chk = pre.check;
      // light engine: a positioned layer may lie over the target and only layout can tell
      if (engine.kind === "light" && (chk.cover_risk || chk.needs_layout)) chk = await this._coverVerdict(ref, chk, rec);
      if (!chk.ok) {
        rec.status = "blocked";
        rec.reason = { code: chk.code, message: chk.message };
        if (chk.by) rec.reason.covered_by = chk.by;
        if (chk.maybe_by) rec.reason.maybe_covered_by = chk.maybe_by;
        if (chk.estimated) rec.reason.note = "estimated from CSS without layout";
        if (chk.certain && engine.kind === "light") rec.reason.certain = true;
        rec.verified = !chk.unverified;
        return;
      }
      if (chk.x !== undefined) point = { x: chk.x, y: chk.y };
    }

    // A child frame has its own input prototypes and form navigation. The light
    // engine only installs these hooks in the top document. Stop before a focus
    // or key handler can send anything, so auto can safely hand off this input.
    if (engine.kind === "light" && res?.inFrame && ["fill", "type", "clear"].includes(action) && (res.tag === "input" || res.tag === "textarea")) {
      rec.status = "blocked";
      rec.reason = { code: "frame_input_unsupported", message: "the light engine cannot reliably type into a field inside a frame" };
      return;
    }

    // desired-state shortcuts
    const before = pre && pre.probe ? pre.probe : await engine.call("probe", probeOpts);
    let busyBefore = pre && pre.busy ? pre.busy : null; // "still working" indicators that were already shown before the action
    if (!busyBefore && wantsMessages) {
      try {
        busyBefore = await engine.call("busy");
      } catch {
        busyBefore = null;
      }
    }
    const stateBefore = pre && pre.state ? pre.state : ref !== null ? await engine.call("state", ref) : null;
    if ((action === "check" || action === "uncheck") && stateBefore) {
      const want = action === "check";
      if (Boolean(stateBefore.checked) === want) {
        rec.status = "ok";
        rec.verified = true;
        rec.already = true;
        rec.effect = { summary: `already ${want ? "checked" : "unchecked"}` };
        return;
      }
    }

    const mark = await engine.mark();
    await engine.startRecording();
    let kind = action;
    let args = { point };
    if (action === "rightclick") (kind = "click"), (args.button = "right");
    else if (action === "check" || action === "uncheck") kind = "click";
    if ((action === "fill" || action === "type") && step.value !== undefined && String(step.value).length >= 4) {
      this.typed.push(String(step.value));
      if (this.typed.length > 20) this.typed.shift();
    }
    if (action === "dblclick") (kind = "click"), (args.count = 2);
    else if (action === "fill") (kind = "type"), (args.text = String(step.value === undefined ? "" : step.value)), (args.clear = true);
    else if (action === "type") (kind = "type"), (args.text = String(step.value === undefined ? "" : step.value)), (args.clear = Boolean(step.clear)), (args.commit = step.commit !== false);
    else if (action === "select") args.values = step.value !== undefined ? step.value : step.values;
    else if (action === "press") args.key = step.key || step.value;
    else if (action === "scroll") Object.assign(args, { to: step.to, dx: step.dx, dy: step.dy });
    if (action === "press" && !args.key) {
      await engine.stopRecording();
      rec.status = "blocked";
      rec.reason = { code: "bad_step", message: "press needs a key" };
      return;
    }
    let performed;
    try {
      performed = await engine.perform(kind, ref, args);
    } catch (e) {
      performed = { performed: false, error: "input_failed", detail: String(e.message || e) };
    }
    if (!performed.performed) {
      await engine.stopRecording();
      rec.status = "blocked";
      rec.verified = true;
      const optionsKnown = performed.error === "option_not_found" && engine.kind === "light" && (performed.available || []).length > 0;
      rec.reason = { code: performed.error || "not_performed", message: performed.error === "option_not_found" ? `no option matches ${JSON.stringify(performed.missing)}; available: ${(performed.available || []).join(" | ")}` : performed.detail || performed.error || "the input could not be dispatched" };
      if (optionsKnown) rec.reason.certain = true; // the list of options is part of the page: the same in every engine
      return;
    }

    let settle = await (engine.settleAfterAction ? engine.settleAfterAction({ timeoutMs: step.settle_timeout_ms }) : engine.settle({ timeoutMs: step.settle_timeout_ms }));
    // A real-time engine sees "quiet" while a timer of the page is still pending (the light engine fast-forwards
    // such timers). If nothing at all has happened yet, give the page the same 1.5s before calling the click dead.
    if (typeof engine.waitForActivity === "function" && (action === "click" || action === "dblclick" || action === "press" || action === "submit" || action === "check" || action === "uncheck")) {
      const quiet = await engine.waitForActivity({ since: mark, timeoutMs: step.effect_timeout_ms === undefined ? 1500 : step.effect_timeout_ms });
      if (quiet && quiet.activity) settle = await (engine.settleAfterAction ? engine.settleAfterAction({ timeoutMs: step.settle_timeout_ms }) : engine.settle({ timeoutMs: step.settle_timeout_ms }));
    }
    // The page says it is still working (a spinner, "Processing…") and has something scheduled: the outcome of this
    // action has not arrived yet. Let that work run, one timer at a time, before judging what the action did.
    let stillBusy = null;
    if (wantsMessages && busyBefore && typeof engine.continuePending === "function") {
      let budget = step.busy_timeout_ms === undefined ? (this.options.busyTimeoutMs === undefined ? 6000 : this.options.busyTimeoutMs) : Number(step.busy_timeout_ms) || 0;
      let waited = 0;
      for (let round = 0; round < 40; round++) {
        if (engine.pendingNav || (engine.page && engine.page.pendingNav)) break; // a new document is on its way
        let now = [];
        try {
          now = await engine.call("busy");
        } catch {
          break;
        }
        const fresh = (now || []).filter((b) => !busyBefore.includes(b));
        stillBusy = fresh.length ? fresh : null;
        if (!stillBusy || budget <= 0) break;
        const more = await engine.continuePending({ budgetMs: budget });
        if (!more || !more.ran) break;
        budget -= more.used_ms || 1;
        waited += more.used_ms || 1;
        if (more.settle) settle = more.settle;
      }
      if (waited) rec.waited_while_busy_ms = Math.round(waited);
    }
    let nav = await engine.followPendingNavigation();
    const recorded = await engine.stopRecording();
    const transient = Array.isArray(recorded) ? recorded : (recorded && recorded.gone) || []; // text that was shown during the action and is not shown any more
    const logs = await engine.logsSince(mark);
    const info1 = await engine.pageInfo();
    const effect = (rec.effect = {});
    const signals = {};
    const requests = (logs.net || []).filter((n) => n.kind === "xhr" || n.kind === "fetch" || n.kind === "document");
    if (requests.some((n) => n.method !== "GET" && n.method !== "HEAD" && n.method !== "OPTIONS")) this.observedWrite = true;
    if (requests.length) effect.requests = requests.slice(0, 12).map((n) => ({ method: n.method, url: short(pathOf(n.url), 120), status: n.status || undefined, error: n.error || undefined }));
    if (logs.dialogs && logs.dialogs.length) effect.dialogs = logs.dialogs.map((d) => ({ kind: d.kind, message: d.message, answered: d.response }));
    if (logs.jsErrors && logs.jsErrors.length) signals.js_errors = logs.jsErrors.slice(0, 5).map((e) => short(e.message, 200));
    if (logs.invalid && logs.invalid.length) signals.validation = logs.invalid.slice(0, 8).map((v) => ({ field: v.label || v.name, message: v.message }));
    const external = (logs.notes || []).filter((n) => n.type === "external-protocol");
    if (external.length) effect.external_link = external[0].text;
    if (settle && settle.settled === false) (rec.warnings = rec.warnings || []).push("page did not become quiet within the time limit; result reflects the state at timeout");
    if (stillBusy && !nav) {
      signals.still_busy = stillBusy.slice(0, 4);
      (rec.warnings = rec.warnings || []).push(`the page still shows that it is working (${stillBusy.slice(0, 2).join(", ")}); the outcome of this action is not known yet — add a wait for it`);
    }
    rec.settle = settle ? { ms: settle.realMs, virtual_ms: settle.virtualMs || undefined, settled: settle.settled } : undefined;
    const attach = () => {
      if (Object.keys(signals).length) rec.signals = { ...rec.signals, ...signals };
    };

    // ---- a new document replaced the page
    if (nav) {
      const formSubmit = nav.source === "form";
      await this._judgeNavigation(nav, rec, { formSubmit, before, step, control: stateBefore, allowPageErrors: Boolean(step.allow_page_errors) });
      if (requests.length && rec.effect) rec.effect.requests = effect.requests;
      attach();
      return;
    }

    // ---- same document: compare what we can observe
    const after = await engine.call("probe", probeOpts);
    // Resolve the live editor after timers and UI updates, even if the old input is still attached.
    const editor = performed.typing ? await engine.call("typingTarget", ref, true) : null;
    const stateAfter = editor ? editor.state : ref !== null ? await engine.call("state", ref) : null;
    rec.verified = true;
    const d = diffLines(before.lines, after.lines);
    const urlChanged = before.url !== after.url;
    if (urlChanged) effect.url = { before: pathOf(before.url), after: pathOf(after.url) };
    // same lines in another order (a sorted table, a reordered list) is a change too
    const reordered = d.added.length + d.removed.length === 0 && before.lines.length === after.lines.length && before.lines.some((l, i) => stripRefs(l) !== stripRefs(after.lines[i]));
    const contentChanged = d.added.length + d.removed.length > 0 || reordered;
    if (contentChanged) effect.content = reordered ? { reordered: true, added_lines: 0, removed_lines: 0 } : { added_lines: d.added.length, removed_lines: d.removed.length, added: d.added.slice(0, 8).map((l) => short(l)), removed: d.removed.slice(0, 5).map((l) => short(l)) };
    const targetChanges = [];
    if (stateBefore && stateAfter) {
      if (!stateAfter.connected) targetChanges.push("removed from the page");
      else {
        for (const k of ["value", "checked", "expanded", "pressed", "selected", "open", "disabled", "visible", "text"]) {
          if (stateBefore[k] !== stateAfter[k] && !(stateBefore[k] === undefined && stateAfter[k] === undefined)) targetChanges.push(k);
        }
        if (stateBefore.cls !== stateAfter.cls) targetChanges.push("class");
      }
      if (targetChanges.length) effect.target = { changed: targetChanges, before: pick(stateBefore, targetChanges), after: pick(stateAfter, targetChanges) };
    }
    const focusMoved = before.focus !== after.focus;
    if (focusMoved) effect.focus = after.focus || "(none)";
    const scrolled = before.scroll.join() !== after.scroll.join();
    if (scrolled) effect.scrolled = { from: before.scroll, to: after.scroll };
    const storageChanged = before.storage !== after.storage;
    if (storageChanged) effect.storage_changed = true;
    const transientText = [...new Set((transient || []).filter((t) => !isLoadingText(t) && !after.lines.some((l) => l.includes(t.slice(0, 40)))))].slice(0, 5);
    if (transientText.length && !contentChanged) effect.transient = transientText;

    const here = info1 ? info1.url : before.url;
    const failedReq = requests.filter((n) => n.kind !== "document" && !n.blocked && (n.error || n.status >= 400) && sameSite(n.url, here));
    const okMutating = requests.filter((n) => n.method !== "GET" && n.method !== "HEAD" && n.method !== "OPTIONS" && !n.error && n.status > 0 && n.status < 400);
    if (failedReq.length) signals.request_errors = failedReq.slice(0, 5).map((n) => `${n.method} ${short(pathOf(n.url), 100)} → ${n.error || "HTTP " + n.status}`);
    const priorErr = new Set(before.errors.map((e) => e.kind + "|" + e.text));
    const freshErr = after.errors.filter((e) => !priorErr.has(e.kind + "|" + e.text)).filter((e) => e.kind === "invalid-field" || sentiment(e.text) === "error" || (e.kind === "error-style" && sentiment(e.text) !== "success"));
    if (freshErr.length) signals.page_errors = freshErr.slice(0, 5).map((e) => (e.kind === "invalid-field" ? "invalid field: " : "") + short(e.text, 160));
    const errDialogs = (logs.dialogs || []).filter((x) => sentiment(x.message) === "error");
    // plain text that appeared with the action and says it went wrong (no role, no error class)
    let said = { failures: [], hints: [] };
    if (wantsMessages) {
      const control = stateBefore ? { ...stateBefore, after_text: stateAfter && stateAfter.connected ? stateAfter.text : "" } : null;
      said = await this._messageVerdict({ before, after, added: d.added, transient, inserted: recorded && !Array.isArray(recorded) ? recorded.texts || [] : [], written: recorded && !Array.isArray(recorded) ? recorded.notices || [] : [], control, action });
      const known = new Set(freshErr.map((e) => e.text));
      said.failures = said.failures.filter((f) => !known.has(f.text));
      if (said.failures.length) signals.page_messages = said.failures.slice(0, 5).map((f) => short(f.text, 200));
      if (said.hints.length) {
        signals.possible_page_errors = said.hints.slice(0, 5).map((h) => short(h.text, 200));
        (rec.warnings = rec.warnings || []).push(`new text mentions a problem but was not treated as an error (${said.hints[0].why}): "${short(said.hints[0].text, 100)}"`);
      }
    }
    const saidMessage = () =>
      (said.failures[0].transient ? "a message appeared and went away again: " : said.failures[0].marked ? `after the action the page shows a message marked as an error (${said.failures[0].marked}): ` : "after the action the page says: ") +
      said.failures.slice(0, 3).map((f) => short(f.text, 160)).join(" | ");
    attach();

    const set = (status, code, message) => {
      rec.status = status;
      if (code) rec.reason = { code, message };
    };
    const describeEffect = () => {
      const parts = [];
      if (urlChanged) parts.push(`URL → ${pathOf(after.url)}`);
      if (contentChanged) parts.push(reordered ? "content reordered" : `content changed (+${d.added.length}/−${d.removed.length} lines)`);
      if (targetChanges.length && !contentChanged) parts.push(`target ${targetChanges.join(", ")} changed`);
      if (effect.dialogs) parts.push(`${effect.dialogs[0].kind} dialog: ${short(effect.dialogs[0].message, 80)}`);
      if (okMutating.length) parts.push(`${okMutating[0].method} ${short(pathOf(okMutating[0].url), 60)} → ${okMutating[0].status}`);
      if (scrolled && !contentChanged) parts.push("scrolled");
      if (storageChanged && !parts.length) parts.push("browser storage changed");
      if (effect.transient && !parts.length) parts.push("transient message: " + short(effect.transient[0], 80));
      return parts.join("; ");
    };

    // A single-page app can replace the UI with a login screen or a previous
    // wizard panel without navigating. Neither change confirms the action.
    if (after.loginForm && (!before.loginForm || urlChanged) && !expectsLogin(before, stateBefore, step)) {
      rec.page_state = await this.pageState();
      effect.summary = "the page switched to sign-in";
      rec.status = "failed";
      rec.reason = loginRequired(after.url, effect.summary);
      return;
    }
    if (after.outage && (urlChanged || after.outage !== before.outage)) {
      rec.page_state = await this.pageState();
      effect.summary = "the service is unavailable";
      return set("failed", "error_page", after.outage);
    }
    const regression = this.workflow.transition(before, after, stateBefore, step);
    if (regression) {
      effect.summary = describeEffect() || regression.message;
      rec.status = "failed";
      rec.reason = regression;
      return;
    }

    // ---- intent-specific verification
    if (action === "fill" || action === "type" || action === "clear") {
      const text = action === "clear" ? "" : args.text;
      const expected = action === "type" && !args.clear ? String(performed.before || "") + text : text;
      const actual = performed.typing ? (editor && editor.value) : await engine.call("rawValue", ref);
      if (editor && editor.replaced) effect.input_ref = editor.ref;
      if (performed.typing && (!editor || performed.interrupted || ((editor.replaced || performed.lostFocus) && actual !== expected))) {
        effect.summary = "the active field changed while typing and the full value could not be verified";
        return set("failed", "value_rejected", effect.summary);
      }
      effect.value = stateAfter && stateAfter.connected ? stateAfter.value : undefined;
      if (stateAfter && !stateAfter.connected && !contentChanged && !urlChanged) return set("failed", "target_removed", "the field disappeared while typing");
      if (actual === expected) {
        effect.summary = action === "clear" ? "field cleared" : `value is now ${JSON.stringify(short(String(effect.value), 60))}` + (contentChanged || urlChanged ? "; " + describeEffect() : "");
        if (freshErr.length && !step.allow_page_errors) return set("failed", "page_reported_error", "after typing the page reports: " + signals.page_errors.join(" | "));
        return set("ok");
      }
      if (actual === String(performed.before || "") && expected !== actual) {
        effect.summary = "the field did not accept the input";
        set("failed", "value_rejected", `typed ${JSON.stringify(short(text, 40))} but the field still holds ${JSON.stringify(short(String(effect.value), 40))} (input blocked or reverted by the page)`);
        if (engine.kind === "light") rec.reason.certain = true; // the page's own script rejected the characters
        return undefined;
      }
      effect.summary = `field holds ${JSON.stringify(short(String(effect.value), 60))}, not exactly what was typed`;
      (rec.warnings = rec.warnings || []).push(`value was transformed by the page (asked ${JSON.stringify(short(text, 40))}, field has ${JSON.stringify(short(String(effect.value), 40))})`);
      if (actual === null || actual === "") return set("failed", "value_rejected", "the field is empty after typing");
      return set(step.exact_value ? "failed" : "ok", step.exact_value ? "value_transformed" : null, step.exact_value ? "field value differs from the requested value" : null);
    }
    if (action === "select") {
      effect.selected = performed.selected;
      effect.summary = `selected ${JSON.stringify(performed.selected)}` + (performed.changed ? "" : " (was already selected)") + (contentChanged || urlChanged ? "; " + describeEffect() : "");
      if (failedReq.length && !step.allow_request_errors) return set("failed", "request_failed", signals.request_errors.join(" | "));
      if (said.failures.length && !step.allow_page_errors) return set("failed", "page_reported_error", saidMessage());
      return set("ok");
    }
    if (action === "check" || action === "uncheck") {
      const want = action === "check";
      if (stateAfter && stateAfter.connected && Boolean(stateAfter.checked) === want) {
        effect.summary = want ? "now checked" : "now unchecked";
        if (said.failures.length && !step.allow_page_errors) return set("failed", "page_reported_error", saidMessage());
        return set("ok");
      }
      if (stateAfter && !stateAfter.connected && (contentChanged || urlChanged)) {
        effect.summary = describeEffect();
        return set("ok");
      }
      effect.summary = "clicked, but the checked state did not change";
      set("failed", "state_not_changed", `still ${stateAfter && stateAfter.checked ? "checked" : "unchecked"} after the click`);
      if (engine.kind === "light") rec.reason.certain = true; // the page's own script put the state back
      return undefined;
    }
    if (action === "focus") {
      const ok = stateAfter && stateAfter.focused;
      effect.summary = ok ? "focused" : "focus did not move to the element";
      return ok ? set("ok") : set("failed", "not_focusable", "the element did not take focus");
    }

    // ---- generic (click / dblclick / rightclick / press / hover / scroll / submit)
    const validationBlocked = signals.validation && signals.validation.length && (action === "click" || action === "press" || action === "submit");
    if (validationBlocked && !urlChanged) {
      effect.summary = "form validation stopped the submission";
      return set("failed", "validation_blocked", signals.validation.map((v) => `${v.field || "field"}: ${v.message}`).join("; "));
    }
    const mutatingFailed = failedReq.filter((n) => n.method !== "GET" && n.method !== "HEAD");
    if (mutatingFailed.length && !step.allow_request_errors) {
      effect.summary = describeEffect() || "request failed";
      return set("failed", "request_failed", signals.request_errors.join(" | "));
    }
    if (freshErr.length && !step.allow_page_errors) {
      effect.summary = describeEffect() || "the page shows an error";
      return set("failed", "page_reported_error", signals.page_errors.join(" | "));
    }
    if (errDialogs.length && !step.allow_page_errors) {
      effect.summary = describeEffect();
      return set("failed", "page_reported_error", `${errDialogs[0].kind} dialog: ${short(errDialogs[0].message, 200)}`);
    }
    if (said.failures.length && !step.allow_page_errors) {
      effect.summary = describeEffect() || "the page shows a message";
      return set("failed", "page_reported_error", saidMessage());
    }
    const strong = urlChanged || contentChanged || (targetChanges.filter((c) => c !== "class").length > 0) || Boolean(effect.dialogs) || okMutating.length > 0 || Boolean(effect.external_link);
    const weak = scrolled || storageChanged || Boolean(effect.transient) || targetChanges.includes("class");
    if (strong || weak) {
      if (failedReq.length && !contentChanged && !urlChanged && !step.allow_request_errors) {
        effect.summary = describeEffect() || "request failed";
        return set("failed", "request_failed", signals.request_errors.join(" | "));
      }
      effect.summary = describeEffect() || (targetChanges.includes("class") ? "only the element's own styling class changed" : "changed");
      if (failedReq.length) (rec.warnings = rec.warnings || []).push("a request failed during this action: " + signals.request_errors[0]);
      if (signals.js_errors) (rec.warnings = rec.warnings || []).push("script error during this action: " + signals.js_errors[0]);
      if (!strong && targetChanges.includes("class") && !scrolled && !storageChanged && !effect.transient) {
        // a pressed/active class flip alone is not evidence that anything happened
        return set("no_effect", "no_observable_effect", "only a CSS class on the element itself changed; no content, URL, state or request effect");
      }
      return set("ok");
    }
    if (failedReq.length && !step.allow_request_errors) {
      effect.summary = "the request behind this action failed and the page did not change";
      return set("failed", "request_failed", signals.request_errors.join(" | "));
    }
    if (signals.js_errors) {
      effect.summary = "the page's handler threw an error and nothing changed";
      return set("failed", "handler_error", signals.js_errors[0]);
    }
    if (action === "click" && focusMoved && stateAfter && stateAfter.focused && /^(textbox|searchbox|select|combobox|listbox|slider|spinbutton)$/.test(stateAfter.role)) {
      effect.summary = "field focused";
      return set("ok");
    }
    if (action === "press" && focusMoved) {
      effect.summary = "focus moved to " + (after.focus || "the page");
      return set("ok");
    }
    effect.summary = "no observable effect";
    const hint = action === "hover" ? " (hover effects driven purely by CSS :hover cannot be observed without layout)" : requests.length ? ` (${requests.length} request(s) were sent but nothing on the page changed)` : "";
    set("no_effect", "no_observable_effect", `${action} was dispatched but the page did not change: no navigation, content, state, dialog or request effect${hint}`);
    if (engine.kind === "light" && ref !== null && (action === "click" || action === "dblclick") && !requests.length) {
      let dead = false;
      try {
        dead = await engine.call("cannotReact", ref);
      } catch {
        dead = false;
      }
      if (dead) {
        rec.reason.certain = true;
        rec.reason.message += " (nothing listens to this element and it has no built-in behaviour)";
      }
    }
    return undefined;
  }
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (k in obj) out[k] = obj[k];
  return out;
}

module.exports = { Session, normalizeStep, diffLines };
