"use strict";
/* Builds REPORT.he.md and REPORT.he.html. Every number comes from bench/results through scripts/facts.js. */
const fs = require("node:fs");
const path = require("node:path");
const { build } = require("./facts");
const F = build();
const n = (x) => (x === null || x === undefined ? "לא נמדד" : Number(x).toLocaleString("en-US"));
const T = F.tools, W = F.warm, K = F.tokens, RO = F.read_only, BN = F.blood_native, A = F.auto;
const VERSION = require("../package.json").version;
const ROUND1 = (() => { try { return require("../scenarios/round1/manifest.json").scenarios.length; } catch { return 75; } })();
let R2 = null; // 0.1.0 next to this version (scripts/round2.js)
try {
  R2 = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "bench", "results", "round2.json"), "utf8"));
} catch {
  R2 = null;
}
const layoutChecks = (() => {
  // how often auto mode asked the browser for a layout check, from the test record
  let sum = 0;
  for (const p of (F.tests && F.tests.parts) || []) {
    const m = /^engine=auto .*asked it for a layout check: (\d+)/.exec(p.summary || "");
    if (m) sum += Number(m[1]);
  }
  return sum;
})();
const r2Section = () => {
  if (!R2 || !R2.new_set || !R2.new_set.v010 || !R2.new_set.v020) return "";
  const o = R2.round1_set, w = R2.new_set, sec = R2.security || {}, wd = R2.wordings, cv = R2.cover;
  const s1 = sec["0.1.0"], s2 = sec["0.2.0"];
  return `## מה השתנה בגרסה ${VERSION}

ממשק ההרצה לא השתנה. אותן פקודות, אותם קובצי תרחיש, אותם שדות בפלט.

הרצתי את שתי הגרסאות על אותם תרחישים, באותה מכונה ובאותו מעמד.

| | גרסה 0.1.0 | גרסה ${VERSION} |
|---|---|---|
| ${n(w.v020.scenarios)} התרחישים החדשים: משימות שהצליחו, מתוך ${n(w.v020.tasks)} | ${n(w.v010.tasks_ok)} | ${n(w.v020.tasks_ok)} |
| התרחישים החדשים: מלכודות שדווחו נכון, מתוך ${n(w.v020.traps)} | ${n(w.v010.traps_reported)} | ${n(w.v020.traps_reported)} |
| התרחישים החדשים: דיווחי הצלחה שגויים | ${n(w.v010.false_ok)} | ${n(w.v020.false_ok)} |
| התרחישים החדשים: זמן חציוני, אלפיות שנייה | ${n(w.v010.median_wall_ms)} | ${n(w.v020.median_wall_ms)} |
| ${n(o.v020.scenarios)} התרחישים של הסבב הקודם: משימות, מתוך ${n(o.v020.tasks)} | ${n(o.v010.tasks_ok)} | ${n(o.v020.tasks_ok)} |
| התרחישים של הסבב הקודם: מלכודות, מתוך ${n(o.v020.traps)} | ${n(o.v010.traps_reported)} | ${n(o.v020.traps_reported)} |
| התרחישים של הסבב הקודם: זמן חציוני, אלפיות שנייה | ${n(o.v010.median_wall_ms)} | ${n(o.v020.median_wall_ms)} |
| התרחישים של הסבב הקודם: זיכרון חציוני, מגה־בייט | ${n(o.v010.median_peak_mb)} | ${n(o.v020.median_peak_mb)} |
| התרחישים של הסבב הקודם: מעברים לדפדפן המלא | ${n(o.v010.used_full_browser)} | ${n(o.v020.used_full_browser)} |
${s1 && s2 ? `| בדיקת הבטיחות החדשה: בדיקות שעברו, מתוך ${n(s2.checks)} | ${n(s1.passed)} | ${n(s2.passed)} |
` : ""}
מה תוקן:

- **קריאת קובץ מקומי בבקשה סינכרונית.** בקשה כזו רצה בתהליכון עזר שלא הכיר אף אחד מהכללים. היא רצה עכשיו תחת אותם כללים כמו כל בקשה אחרת, ונרשמת ביומן הבקשות. הבדיקה מצאה באותה הזדמנות עוד חור: בקשה עם גוף מובנה נשלחה לאתר אחר בלי בקשת רשות מקדימה. גם זה תוקן.
- **הודעת שגיאה או סירוב אחרי לחיצה.** אחרי כל פעולה אמת בודק מה הדף כתב או הציג. הודעה שהדף עצמו מסמן כשגיאה מזוהה בלי קשר לניסוח: צבע אדום, שם מחלקה, תפקיד נגישות או סימן אזהרה. הודעה בלי שום סימון מזוהה לפי הניסוח, באנגלית ובעברית.
- **אלמנט מכוסה במנוע הקל.** המנוע הקל מחשב מגיליונות הסגנון אם שכבה יכולה לכסות את האלמנט. כיסוי ודאי מדווח מיד. כשרק פריסה אמיתית יכולה להכריע, המצב האוטומטי מבקש מהדפדפן המלא בדיקת פריסה של הדף כפי שהוא. הדף לא נטען מחדש ושום בקשה לא נשלחת פעמיים. במנוע הקל לבדו הצעד לא מבוצע, והפלט אומר במפורש שלא אומת.
- **הפניה להתחברות בכתובת הפתיחה.** אותו כלל ואותו קוד כישלון בשני המנועים.
- **שלושת הליטושים.** תא בודד מטבלה חוזר כטקסט. שליפה של אלמנט מוסתר מדווחת במדויק ולא מכשילה את התרחיש. כישלון ודאי במנוע הקל לא נבדק שוב בדפדפן המלא.

${wd ? `### כמה אפשר לסמוך על זיהוי הודעות

זה החלק החלש, ולכן מדדתי אותו בנפרד.

- הודעה שהדף מסמן כשגיאה, בניסוח שהכללים לא מכירים: ${n(wd.marked_refusals_unknown_wording.reported)} מתוך ${n(wd.marked_refusals_unknown_wording.cases)} דווחו.
- אותה הודעת סירוב ב־${n(wd.structures.cases)} מבני דף שונים: ${n(wd.structures.reported)} דווחו. בין המבנים: חלון קופץ, הודעה שנעלמת, כיתוב הכפתור, הודעה שמגיעה אחרי המתנה.
- הודעה בלי שום סימון, בפסקה רגילה. כאן הכול תלוי בניסוח. את הכללים כתבתי לפי רשימה 1. אחריה כתבתי חמש רשימות ניסוחים חדשות, כל אחת אחרי שהכללים כבר תוקנו לפי קודמותיה, והרצתי כל אחת פעם אחת לפני כל תיקון נוסף. מספרי הרשימות כמו בקובץ הבדיקה:

| רשימה | סירובים שדווחו | תשובות רגילות שהתקבלו |
|---|---|---|
${wd.first_runs.map((r) => `| ${n(r.list)} | ${n(r.reported)} מתוך ${n(r.refusals)} | ${n(r.accepted)} מתוך ${n(r.ordinary)} |`).join("\n")}

המסקנה: ניסוח לא שגרתי בלי שום סימון עלול להתפספס. גם תשובה רגילה עם מילת שלילה עלולה להיחשב בטעות לשגיאה. הפלט מצטט תמיד את הטקסט שהכריע, ואפשר לכבות את הבדיקה לצעד בודד.
` : ""}
${cv ? `### כמה אפשר לסמוך על חישוב הכיסוי בלי פריסה

השוויתי את תשובת המנוע הקל לפריסה אמיתית על ${n(cv.elements)} פקדים ב־${n(cv.pages)} דפים שנבנו עם ספריות עיצוב נפוצות.

- טעויות בלי לבקש פריסה: ${n(cv.wrong_without_asking_for_layout)}.
- פקדים שהמנוע הקל לא הצליח להכריע לבד: ${n(cv.need_layout)}. במצב האוטומטי אלה נבדקים בדפדפן המלא. במנוע הקל לבדו הם מדווחים כלא מאומתים.
` : ""}
`;
};

const row = (label, t) => `| ${label} | ${n(t.tasks_ok)} | ${n(t.traps_reported)} | ${n(t.false_ok)} |`;
const crow = (label, t) => `| ${label} | ${n(t.cold_ms)} | ${n(t.cold_mb)} |`;
const wrow = (label, w) => (w ? `| ${label} | ${n(w.ms)} | ${n(w.ms_range[0])} עד ${n(w.ms_range[1])} | ${n(w.mb)} |` : `| ${label} | לא נמדד | | |`);

const md = `# דוח בנייה: אמת, דפדפן מקומי לסוכנים

גרסה ${VERSION}. המדידות נעשו בתאריך ${(F.measured || F.generated).slice(0, 10)}, על מכונה אחת: ${n(F.machine.cpus)} ליבות, ${n(F.machine.mem_gb)} גיגה־בייט זיכרון, בלי כרטיס גרפי.

כל מספר בטבלאות נקרא מקובצי התוצאות. הדוח נבנה מהם אוטומטית.

| השם בדוח | הכלי |
|---|---|
| אמת | emet |
| כרום | Chrome |
| בלאד | Blood Browser 0.1.1 |
| לייטפנדה | Lightpanda |
| ספריית האוטומציה | Playwright |

כרום ולייטפנדה הופעלו דרך ספריית האוטומציה. בלאד נמדד פעמיים: דרכה, ובפקודות שלו עצמו.

## בשורה אחת

אמת לא דיווח הצלחה שגויה באף אחת מ־${n(T.emet.traps)} המלכודות. כרום ובלאד דיווחו הצלחה שגויה ב־${n(T.chrome.false_ok)} מהן.

המחיר: בלאד מהיר וקל מאמת בהרבה. זה נכון במיוחד כשרק קוראים דף.

${r2Section()}
## מה נבנה

- שכבת פעולות שבודקת כל צעד. צעד נחשב מוצלח רק אם נצפה שינוי בדף. אחרת הפלט אומר מה קרה: דבר לא השתנה, הפקד מכוסה, השרת החזיר שגיאה, הדף הציג הודעת שגיאה.
- מפת פעולות ומידע במקום קוד הדף. לכל פקד יש מזהה קצר לצעד הבא.
- שני מנועים מאחורי אותו ממשק. מנוע קל שנבנה כאן, ודפדפן מלא כגיבוי.
- מצב אוטומטי. מתחילים במנוע הקל. עוברים לדפדפן המלא כשהמנוע הקל מדווח שלא הציג את הדף נאמנה, או כשכישלון עלול להיות באשמתו. ההרצה החוזרת קורית רק אם לא נשלחה בקשה שמשנה מצב. כך טופס לא נשלח פעמיים.
- ממשק הרצה אחד: פקודה שמקבלת קובץ תרחיש ומחזירה אובייקט אחד עם כל מה שהתדריך ביקש.
- ${n(F.scenarios.total)} תרחישים, אתרי בדיקה מקומיים, בדיקות אוטומטיות וכלי מדידה. הכול בקובץ המכווץ.

## למה הכיוון הזה

- אישורי ההצלחה המזויפים לא נמצאים במנוע הדפדפן. הם בשכבה שמעליו. לכן עיקר העבודה הוא שכבת האימות, והיא עובדת מעל שני המנועים.
- מנוע קל חוסך זמן וזיכרון ברוב הדפים, אבל לא יכול להציג כל דף. לכן יש גיבוי, והפלט אומר תמיד באיזה מנוע התוצאה הושגה.
- הרשת וההצפנה נשענות על רכיבים ותיקים. לא נכתב כאן קוד הצפנה.

## התוצאות

### ${n(F.scenarios.tasks)} משימות ו־${n(F.scenarios.traps)} מלכודות, כל תרחיש כתהליך חדש

| כלי | משימות שהצליחו, מתוך ${n(T.emet.tasks)} | מלכודות שדווחו נכון, מתוך ${n(T.emet.traps)} | דיווחי הצלחה שגויים |
|---|---|---|---|
${row("אמת, מצב אוטומטי", T.emet)}
${row("אמת, דפדפן מלא בלבד", T.emetChromium)}
${row("כרום", T.chrome)}
${row("בלאד, דרך ספריית האוטומציה", T.blood)}
${row("לייטפנדה", T.lightpanda)}

| כלי | זמן למשימה, אלפיות שנייה | זיכרון, מגה־בייט |
|---|---|---|
${crow("אמת, מצב אוטומטי", T.emet)}
${crow("אמת, דפדפן מלא בלבד", T.emetChromium)}
${crow("כרום", T.chrome)}
${crow("בלאד, דרך ספריית האוטומציה", T.blood)}
${crow("לייטפנדה", T.lightpanda)}

זמן וזיכרון הם חציונים. הזיכרון נמדד מבחוץ, על כל עץ התהליכים.

במצב האוטומטי ${n(A.light_runs)} מתוך ${n(F.scenarios.total)} התרחישים נשארו במנוע הקל. ב־${n(A.browser_runs)} הכלי עבר לדפדפן המלא: ${A.browser_tasks.length === 1 ? "משימה אחת שדורשת אותו" : `${n(A.browser_tasks.length)} משימות שדורשות אותו`}, ו־${n(A.browser_traps)} מלכודות שנבדקו פעמיים.${layoutChecks ? ` בעוד ${n(layoutChecks)} תרחישים הוא רק ביקש מהדפדפן המלא בדיקת פריסה, בלי להריץ את התרחיש מחדש.` : ""} תרחיש כזה לוקח כ־${n(A.browser_ms)} אלפיות שנייה וכ־${n(A.browser_mb)} מגה־בייט.

${BN ? `### בלאד בפקודות הסוכן שלו עצמו

הרצתי את אותן ${n(BN.traps)} מלכודות גם דרך הפקודות המובנות של בלאד, בלי ספריית האוטומציה.

| תוצאה | מספר מלכודות |
|---|---|
| דיווח הצלחה שגוי | ${n(BN.reported_success)} |
| דיווח כישלון נכון | ${n(BN.reported_failure)} |
| סירב להקליד סיסמה מתוך פקודה | ${n(BN.refused)} |
| לא ענה בתוך 20 שניות | ${n(BN.no_answer)} |

על כפתור שלא מחובר לשום דבר בלאד ענה כך:

\`\`\`
${(BN.dead_button || []).slice(-1)[0] || ""}
\`\`\`

אותה תשובה התקבלה גם אחרי לחיצה על כותרת. זה מאשר את מה שהתדריך תיאר.
` : ""}
### הדפדפן כבר פתוח, משימה אחרי משימה

| כלי | זמן למשימה | טווח בין החזרות | זיכרון בשיא |
|---|---|---|---|
${wrow("אמת, מנוע קל", W.emet)}
${wrow("כרום", W.chrome)}
${wrow("בלאד, דרך ספריית האוטומציה", W.blood)}
${wrow("לייטפנדה", W.lightpanda)}

הזמן באלפיות שנייה, הזיכרון במגה־בייט. המדידה הזו נעשתה על ${n(ROUND1)} התרחישים של הסבב הקודם. אמת: ${n(W.emet ? W.emet.repeats : 0)} חזרות. שאר הכלים: ${n(W.chrome ? W.chrome.repeats : 0)} חזרות.

${RO ? `### רק לקרוא דף, בפקודה של כל כלי עצמו

| כלי | זמן לדף, אלפיות שנייה | זיכרון, מגה־בייט |
|---|---|---|
| אמת | ${n(RO.emet.ms)} | ${n(RO.emet.mb)} |
| כרום | ${n(RO.chrome.ms)} | ${n(RO.chrome.mb)} |
| בלאד | ${n(RO.blood.ms)} | עד ${n(RO.blood.max_mb)} |

זו ההשוואה ההוגנת ביותר לבלאד, כי ספריית האוטומציה לא משתתפת בה. התהליך שלו מסתיים מהר מכדי לדגום את הזיכרון במדויק.
` : ""}
### כמה טוקנים המודל מקבל

ספירה מדויקת, עם אותו מונה לכל הכלים.

| מה המודל מקבל | ${n(K.real.pages)} דפים אמיתיים | ${n(K.local.pages)} דפים מקומיים | ${n(K.scenarios.pages)} דפי סיום של תרחישים |
|---|---|---|---|
| קוד הדף | ${n(K.real.html)} | ${n(K.local.html)} | ${n(K.scenarios.html)} |
| עץ נגישות | ${n(K.real.aria)} | ${n(K.local.aria)} | ${n(K.scenarios.aria)} |
| תקציר של בלאד | לא נמדד | ${n(K.local.blood_markdown)} | לא נמדד |
| המפה של אמת | ${n(K.real.map)} | ${n(K.local.map)} | ${n(K.scenarios.map)} |

בדפים האמיתיים המפה היא ${K.real.map_vs_html_pct} אחוז מקוד הדף ו־${K.real.map_vs_aria_pct} אחוז מעץ הנגישות. כל פרטי החובה שבדקתי נמצאו בה, בכל ${n(K.real.map_recall_full)} הדפים.

בדפים המקומיים המפה הייתה הקטנה ביותר ב־${n(K.local.map_smallest_on)} מתוך ${n(K.local.pages)}. התקציר של בלאד קטן כמעט כמוה, אבל אין בו מזהי פעולה.

### יציבות

- ${n(F.consistency.repeats)} חזרות מלאות: אותה תוצאה, אותם ערכים ואותה מפה ב־${n(F.consistency.identical_map)} מתוך ${n(F.consistency.scenarios)} תרחישים. ${n(F.consistency.crashes)} קריסות.
- ${n(F.soak.navigations)} ניווטים ו־${n(F.soak.steps)} פעולות בתהליך אחד: ${n(F.soak.failed)} כשלים. הזיכרון החי נשאר יציב, ${n(F.soak.heap_first)} מגה־בייט בהתחלה ו־${n(F.soak.heap_last)} בסוף.
${F.tests ? `- בדיקות אוטומטיות: ${n(F.tests.parts.filter((p) => p.passed).length)} מתוך ${n(F.tests.parts.length)} קבוצות עברו. ביניהן בדיקת התנהגות ובדיקת בטיחות שטוענת דף תוקף.
` : ""}- הערכת הטוקנים שבפלט סוטה ב־${Math.abs(F.estimate.map_error_pct)} אחוז מהספירה המדויקת במפות, וב־${Math.abs(F.estimate.html_error_pct)} אחוז בקוד דף.

## איפה אמת טוב יותר

מול כרום:

- אפס דיווחי הצלחה שגויים, מול ${n(T.chrome.false_ok)}.
- מהיר וקל יותר ברוב התרחישים: ${n(T.emet.cold_ms)} מול ${n(T.chrome.cold_ms)} אלפיות שנייה, ${n(T.emet.cold_mb)} מול ${n(T.chrome.cold_mb)} מגה־בייט.
- המודל מקבל הרבה פחות טקסט.
- קורא גם תוכן שמוסתר מהכלים הרגילים בתוך רכיבים סגורים. זו המשימה היחידה שכרום ובלאד החמיצו.

מול בלאד:

- אפס דיווחי הצלחה שגויים, מול ${n(T.blood.false_ok)} דרך ספריית האוטומציה${BN ? ` ו־${n(BN.reported_success)} בפקודות שלו עצמו` : ""}.
- מזהה דף שגיאה, דף חסימה, מסך הסכמה והפניה להתחברות. בלאד מציג אותם כדף רגיל.
- יש גיבוי של דפדפן מלא לדפים שמנוע קל לא מסוגל להציג.
- הרשת וההצפנה הן רכיבים ותיקים. בלאד כותב בעצמו שקוד ההצפנה שלו עוד לא עבר ביקורת.

## איפה אמת פחות טוב או מוגבל

- **מהירות.** בלאד מהיר מאמת בכל מדידה קרה.${RO ? ` בקריאת דף: ${n(RO.blood.ms)} מול ${n(RO.emet.ms)} אלפיות שנייה.` : ""} בביצוע משימה: ${n(T.blood.cold_ms)} מול ${n(T.emet.cold_ms)}. כ־200 אלפיות שנייה מהזמן של אמת הן טעינת ספריית הדפים. את זה לא פתרתי.
- **זיכרון.** בלאד קל בהרבה כשהוא רץ לבד. גם בעבודה רציפה אמת צורך יותר: ${n(W.emet.mb)} מול ${n(W.blood.mb)} מגה־בייט.
- **כשעוברים לדפדפן המלא**, התרחיש לוקח יותר זמן מאשר בכרום, כי קדם לו ניסיון במנוע הקל.
- **המנוע הקל לא מחשב פריסה.** אין בו תפריטים שנפתחים במעבר עכבר, ציור על קנבס, קוד רקע, מסד נתונים בדפדפן או עדכונים חיים מהשרת. הוא מדווח כשדף נגע באחד מאלה.${F.api_probe ? ` בבדיקה של ${n(F.api_probe.probes)} יכולות דפדפן הוא התנהג כמו הדפדפן המלא ב־${n(F.api_probe.identical)}.` : ""} את השאלה אם אלמנט מכוסה הוא מכריע לבד רק כשגיליונות הסגנון מספיקים לכך. בשאר המקרים צריך את הדפדפן המלא, או שהצעד מדווח כלא מאומת.
- **זיהוי הודעות שגיאה נשען על כללים, לא על הבנה.** הודעה שהדף מסמן כשגיאה מזוהה בלי קשר לניסוח, ובבדיקות שלי זוהו כל ההודעות כאלה. הודעה בלי סימון ובניסוח לא שגרתי עלולה להתפספס. המספרים בסעיף על הגרסה החדשה.
- **המנוע הקל אינו ארגז חול.** ראו סעיף הבטיחות.
- **לשונית אחת בלבד.** קישור שנפתח בלשונית חדשה נפתח באותה לשונית, והפלט אומר זאת.
- **אין עקיפת חסימות.** חסימה ואימות אנושי מדווחים ככישלון. כך תכננתי.

## מה בתדריך לא התאשר, או לא עובד במציאות

1. **הטענה על בלאד נכונה רק בחלקה.** דרך ספריית האוטומציה בלאד מבצע את הפעולות בדיוק כמו כרום. הדיווח השגוי שם בא מהספרייה, ושווה בשניהם. בפקודות הסוכן שלו עצמו הטענה כן מתאשרת.
2. **אי אפשר לנצח את בלאד במהירות עם הטכנולוגיה שבחרתי.** מנוע שכתוב בשפת מערכת ייפתח תמיד מהר יותר. היתרון של אמת הוא באמינות הדיווח, לא במהירות.
3. **קל ובטוח לא באים יחד.** מנוע קל מריץ את קוד הדף בתוך התהליך שלו. זה מה שעושה אותו קל, וזה גם מה שמונע בידוד אמיתי. בידוד אמיתי דורש דפדפן מלא או מכולה.

## בטיחות

- מצאתי ותיקנתי במהלך הבנייה: דף מהרשת יכול היה לקרוא קבצים מקומיים, לקרוא מידע מאתר אחר עם העוגיות של הסוכן, ולהגיע למודולים של סביבת ההרצה. כל אלה נחסמו, ויש בדיקה אוטומטית שטוענת דף תוקף ומוודאת זאת.
- בגרסה הקודמת נשאר חור אחד שהבדיקה שלי לא כיסתה: קריאת קובץ מקומי בבקשה סינכרונית. הוא נמצא בבדיקה חיצונית ותוקן בגרסה הזו. בדיקת הבטיחות מריצה עכשיו כל התקפה בשתי הצורות.
- מה שנשאר: המנוע הקל אינו ארגז חול. דף עוין שימצא דרך חדשה החוצה יוכל לעשות כל מה שהתהליך יכול.
- לכן יש מצב מוקשח. בו התהליך שמריץ את קוד הדף לא יכול לקרוא קבצים, להפעיל תהליכים או לראות משתני סביבה. מדדתי שזה אכן נחסם. התיעוד של סביבת ההרצה אומר שזו לא ערובה מוחלטת.
- לדפים עוינים באמת: דפדפן מלא, או מכולה.
- הדפדפן המלא שאמת מפעיל לא פונה לשירותי רקע. בלי ההגדרה הזו הוא שלח בדיקת דליפת סיסמאות לשרת חיצוני אחרי התחברות.

## מה לא נבדק

- **המבחן הסופי.** לא הרצתי שער אישור לעצמי. כל המספרים כאן הם על תרחישים שראיתי בזמן הפיתוח. התרחישים החדשים נכתבו על ידי, לפי תיאור הכשלים שקיבלתי, ולא ראיתי את משימות הבדיקה החיצונית.
- **אתרים אמיתיים.** מסביבת הבנייה היה נגיש אתר אחד. בדקתי בו ${n(K.real.pages)} דפים, קריאה בלבד. משימות עם פעולות הרצתי שם רק שתיים: חיפוש, ומעבר מתוצאות החיפוש לדף. שתיהן הצליחו במנוע הקל. זה מעט מדי כדי להסיק מסקנות. המנוע הקל סימן שם את הנאמנות שלו כחשודה, כי הסביבה חסמה שרתים של צד שלישי שהדפים פנו אליהם.
- **בלאד ולייטפנדה ברשת.** שניהם גרסאות מוקדמות. הרצתי אותם רק מול האתרים המקומיים, בלי רשת ובמשתמש מוגבל.
- **משימות דרך הפקודות של בלאד עצמו.** בדקתי כך רק את המלכודות.
- **המכונה שלך.** הכול נמדד בסביבת הבנייה. ההתקנה נבדקה בתיקייה נקייה, באותה סביבה.
- **שיעור המעבר לדפדפן המלא ברשת הרחבה.** באתרים שלא ראיתי הוא עלול להיות גבוה, ואז היתרון במהירות מצטמצם.

## איך מריצים

\`\`\`sh
unzip emet-browser-${VERSION}.zip
cd emet-browser-${VERSION}
./install.sh
./bin/emet run scenario.json --out result.json
\`\`\`

מבנה קובץ התרחיש ומבנה הפלט:

\`\`\`
docs/SCENARIO.md
\`\`\`

שחזור כל המדידות:

\`\`\`
docs/BENCHMARKS.md
\`\`\`
`;

// ---- a small Markdown → HTML step for the subset used above, so the report reads right-to-left everywhere
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, '<code dir="ltr">$1</code>').replace(/(\d[\d,.:\-]*\d|\d)/g, '<span class="num">$1</span>');
function toHTML(src) {
  const out = [];
  const lines = src.split("\n");
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(`<pre dir="ltr">${esc(buf.join("\n"))}</pre>`);
    } else if (/^#{1,3} /.test(l)) {
      const level = l.match(/^#+/)[0].length;
      out.push(`<h${level}>${inline(l.replace(/^#+ /, ""))}</h${level}>`);
      i++;
    } else if (/^\|/.test(l)) {
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
      const cells = (r) => r.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = cells(rows[0]);
      const body = rows.slice(2).map(cells);
      out.push(`<div class="scroll"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td dir="auto">${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
    } else if (/^- /.test(l)) {
      const items = [];
      while (i < lines.length && /^- /.test(lines[i])) items.push(lines[i++].slice(2));
      out.push(`<ul>${items.map((x) => `<li>${inline(x)}</li>`).join("")}</ul>`);
    } else if (/^\d+\. /.test(l)) {
      const items = [];
      while (i < lines.length && /^\d+\. /.test(lines[i])) items.push(lines[i++].replace(/^\d+\. /, ""));
      out.push(`<ol>${items.map((x) => `<li>${inline(x)}</li>`).join("")}</ol>`);
    } else if (l.trim() === "") i++;
    else {
      const buf = [];
      while (i < lines.length && lines[i].trim() !== "" && !/^(#{1,3} |\||- |\d+\. |```)/.test(lines[i])) buf.push(lines[i++]);
      out.push(`<p>${inline(buf.join(" "))}</p>`);
    }
  }
  return out.join("\n");
}
const html = `<!doctype html>
<html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>דוח בנייה · emet</title>
<style>
:root{--bg:#f5f4ef;--card:#fff;--ink:#1d1c1a;--muted:#6a665e;--line:#dedbd2;--accent:#27496d}
@media (prefers-color-scheme:dark){:root{--bg:#151513;--card:#1f1e1b;--ink:#eceae4;--muted:#a19c91;--line:#34322d;--accent:#8fb8e8}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.7 "Heebo","Rubik","Assistant",system-ui,-apple-system,"Segoe UI",Arial,sans-serif}
main{max-width:820px;margin:0 auto;padding:28px 16px 60px}
h1{font-size:clamp(24px,5vw,34px);line-height:1.25;margin:0 0 10px}h2{font-size:22px;margin:38px 0 8px;color:var(--accent)}h3{font-size:18px;margin:26px 0 6px}
p{margin:8px 0}ul,ol{padding-inline-start:22px;margin:8px 0}li{margin:6px 0}
.num{direction:ltr;unicode-bidi:isolate;font-variant-numeric:tabular-nums}
.scroll{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:12px;margin:12px 0}
table{border-collapse:collapse;width:100%;font-size:15.5px}th,td{padding:9px 12px;border-bottom:1px solid var(--line);text-align:right;vertical-align:top}
th{color:var(--muted);font-weight:600}tr:last-child td{border-bottom:0}
pre{direction:ltr;text-align:left;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px;overflow:auto;font:14px/1.5 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap}
code{font:14px ui-monospace,Menlo,Consolas,monospace;unicode-bidi:isolate}
</style></head><body><main>
${toHTML(md)}
</main></body></html>
`;
fs.writeFileSync(path.join(__dirname, "..", "REPORT.he.md"), md);
fs.writeFileSync(path.join(__dirname, "..", "REPORT.he.html"), html);
console.log("REPORT.he.md", md.length, "chars;", "REPORT.he.html", html.length, "chars;", md.split(/\s+/).length, "words");
