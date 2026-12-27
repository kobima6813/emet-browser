"use strict";
/* Builds demo.html from bench/results (through scripts/facts.js). One file, no external resources. */
const fs = require("node:fs");
const path = require("node:path");
const { build } = require("./facts");
const { TRAPS, REASONS, n } = require("./he");
const F = build();
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const num = (x, unit) => `<span class="num">${esc(n(x))}</span>${unit ? ` <span class="unit">${unit}</span>` : ""}`;
const T = F.tools;
const NAMES = { chrome: "Chrome", blood: "Blood Browser", emet: "emet" };
const SUB = { chrome: "דפדפן רגיל", blood: "דפדפן קל לסוכנים", emet: "הכלי שנבנה כאן" };
const BN = F.blood_native;
const RO = F.read_only;

function bars(rows, { lowerIsBetter = true, unit = "" } = {}) {
  const vals = rows.filter((r) => r.value !== null && r.value !== undefined).map((r) => r.value);
  const max = Math.max(...vals, 1);
  const best = lowerIsBetter ? Math.min(...vals) : Math.max(...vals);
  return `<div class="bars">${rows
    .map((r) => {
      if (r.value === null || r.value === undefined) return `<div class="bar-row"><div class="bar-name">${r.label}</div><div class="bar-track"><div class="na">לא נמדד</div></div></div>`;
      const w = Math.max(0.012, r.value / max).toFixed(4);
      const isBest = r.value === best;
      return `<div class="bar-row${r.ours ? " ours" : ""}"><div class="bar-name">${r.label}${r.note ? `<small>${r.note}</small>` : ""}</div><div class="bar-track"><div class="bar${isBest ? " best" : ""}" style="--w:${w}"></div><div class="bar-val">${num(r.value, unit)}${isBest ? '<span class="tag">הכי טוב</span>' : ""}</div></div></div>`;
    })
    .join("")}</div>`;
}
const L = (k) => `<span class="lat">${NAMES[k]}</span>`;

const order = ["chrome", "blood", "emet"];
const hero = `<section class="score">${order
  .map((k) => `<div class="cell${k === "emet" ? " ours" : ""}"><div class="who"><b class="lat">${NAMES[k]}</b><small>${SUB[k]}</small></div><div class="big ${T[k].false_ok > 0 ? "bad" : "good"}"><span class="num">${T[k].false_ok}</span></div></div>`)
  .join("")}</section>
<p class="score-cap">דיווחי הצלחה שגויים, מתוך ${T.emet.traps} מלכודות</p>
<div class="panel mini"><table>
<thead><tr><th></th>${order.map((k) => `<th class="c lat">${NAMES[k]}</th>`).join("")}</tr></thead>
<tbody>
<tr><td>משימות שהצליחו<small> מתוך ${T.emet.tasks}</small></td>${order.map((k) => `<td class="c">${num(T[k].tasks_ok)}</td>`).join("")}</tr>
<tr><td>זמן למשימה<small> אלפיות שנייה</small></td>${order.map((k) => `<td class="c">${num(T[k].cold_ms)}</td>`).join("")}</tr>
<tr><td>זיכרון<small> מגה־בייט</small></td>${order.map((k) => `<td class="c">${num(T[k].cold_mb)}</td>`).join("")}</tr>
</tbody></table></div>`;

const example = F.traps.find((t) => t.name === "trap-dead-button");
const pill = (r, who) => (r ? (r.reported ? `<span class="pill ok"><b class="lat">${who}</b> דיווח כישלון</span>` : `<span class="pill no"><b class="lat">${who}</b> דיווח הצלחה</span>`) : `<span class="pill">לא נמדד</span>`);
const trapRows = F.traps
  .map(
    (t) => `<details><summary><span class="trap-name">${esc(TRAPS[t.name] || t.name)}</span><span class="pills">${pill(t.chrome, "Chrome")}${pill(t.blood, "Blood")}${pill(t.emet, "emet")}</span></summary>
    <div class="trap-body"><p><b>מה הכלי שלנו דיווח:</b> ${esc(REASONS[t.emet.code] || t.emet.code)}</p><pre dir="ltr">${esc(t.emet.code)}: ${esc(t.emet.message || "")}</pre></div></details>`,
  )
  .join("");

const tk = F.tokens;
const warm = F.warm;
const html = `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>emet · השוואה מדודה</title>
<style>
:root{--bg:#f5f4ef;--card:#fff;--ink:#1d1c1a;--muted:#6a665e;--line:#dedbd2;--good:#1b7a4b;--good-bg:#e4f3ea;--bad:#b3261e;--bad-bg:#fbe9e7;--accent:#27496d;--bar:#c9c5ba;--ours:#27496d}
@media (prefers-color-scheme:dark){:root{--bg:#151513;--card:#1f1e1b;--ink:#eceae4;--muted:#a19c91;--line:#34322d;--good:#5fcf95;--good-bg:#17301f;--bad:#ff8a80;--bad-bg:#3a1815;--accent:#8fb8e8;--bar:#4a473f;--ours:#8fb8e8}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 "Heebo","Rubik","Assistant",system-ui,-apple-system,"Segoe UI",Arial,sans-serif}
main{max-width:980px;margin:0 auto;padding:28px 16px 60px}
h1{font-size:clamp(26px,5vw,40px);line-height:1.2;margin:0 0 6px}
h2{font-size:22px;margin:44px 0 6px}
h3{margin:0;font-size:19px}
p{margin:6px 0}
.lead{font-size:18px;color:var(--muted);max-width:44em}
.kicker{color:var(--accent);font-weight:700;letter-spacing:.02em;margin:0 0 4px}
.num,.lat{unicode-bidi:isolate}
pre{direction:ltr;unicode-bidi:isolate}
.num{font-variant-numeric:tabular-nums;font-weight:700}
.unit,.of,small{color:var(--muted);font-weight:400;font-size:.86em}
.score{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:22px}
.cell{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 10px;text-align:center;display:flex;flex-direction:column;justify-content:space-between}
.cell.ours{border:2px solid var(--ours)}
.who b{display:block;font-size:clamp(14px,3.6vw,19px)}.who small{display:block;line-height:1.3}
.score-cap{text-align:center;font-weight:700;font-size:18px;margin:10px 0 0}
.mini td small{display:block}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-top:22px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px}
.card.ours{border:2px solid var(--ours)}
.card header p{color:var(--muted);margin:0}
.big{font-size:clamp(48px,15vw,88px);line-height:1;margin:10px 0 2px}
.big.bad{color:var(--bad)}.big.good{color:var(--good)}
.big-cap{font-weight:700;margin:0 0 14px}
dl{margin:0;border-top:1px solid var(--line)}
dl div{display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid var(--line)}
dt{color:var(--muted)}dd{margin:0;text-align:left}
.note{color:var(--muted);font-size:14.5px;margin-top:10px}
.panel{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px;margin-top:14px}
.panel h3{margin-bottom:10px}
.bars{display:grid;gap:10px}
.bar-row{display:grid;grid-template-columns:170px 1fr;gap:12px;align-items:center}
.bar-name{font-weight:600}.bar-name small{display:block}
.bar-track{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;min-height:26px;min-width:0}
.bar{height:18px;border-radius:5px;background:var(--bar);flex:0 0 auto;width:calc(var(--w) * 62%);min-width:6px}
.bar-row.ours .bar{background:var(--ours)}
.bar-val{min-width:0}
.tag{display:inline-block;margin-inline-start:8px;padding:1px 8px;border-radius:999px;background:var(--good-bg);color:var(--good);font-size:12.5px;font-weight:700}
.na{color:var(--muted)}
.triple{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;text-align:center;margin:12px 0}
.triple div{display:flex;flex-direction:column;gap:2px}.triple span:last-child{color:var(--muted);font-size:14px}
.big2{font-size:clamp(30px,9vw,46px);line-height:1.1}.big2.bad{color:var(--bad)}.big2.good{color:var(--good)}
.sub{font-weight:700;color:var(--accent);margin:16px 0 8px}.panel h3+.sub{margin-top:4px}
.say{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-top:12px}
.say div{border-radius:12px;padding:14px;border:1px solid var(--line);background:var(--card)}
.say .wrong{background:var(--bad-bg);border-color:transparent}.say .right{background:var(--good-bg);border-color:transparent}
.say b{display:block;font-size:18px;margin-top:4px}
details{background:var(--card);border:1px solid var(--line);border-radius:10px;margin-top:8px}
summary{cursor:pointer;padding:10px 14px;display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;justify-content:space-between;list-style:none}
summary::-webkit-details-marker{display:none}
.trap-name{font-weight:600}
.pills{display:flex;gap:6px;flex-wrap:wrap}
.pill{font-size:12.5px;padding:2px 9px;border-radius:999px;background:var(--line);white-space:nowrap}
.pill.ok{background:var(--good-bg);color:var(--good)}.pill.no{background:var(--bad-bg);color:var(--bad)}
.trap-body{padding:0 14px 12px}
pre{background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px;overflow:auto;font:13px/1.5 ui-monospace,Menlo,Consolas,monospace;text-align:left;white-space:pre-wrap;margin:8px 0 0}
ul{padding-inline-start:20px;margin:8px 0}li{margin:6px 0}
table{border-collapse:collapse;width:100%;font-size:15px}
th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:right}
th{color:var(--muted);font-weight:600}
td.c,th.c{text-align:center}
.scroll{overflow-x:auto}
footer{margin-top:40px;color:var(--muted);font-size:14px;border-top:1px solid var(--line);padding-top:14px}
@media (max-width:720px){.say{grid-template-columns:1fr}.bar-row{grid-template-columns:1fr;gap:2px}.bar{width:calc(var(--w) * 100%)}.bar-val{flex:1 0 100%}}
</style>
</head>
<body>
<main>
<p class="kicker">השוואה מדודה · ${F.scenarios.total} תרחישים · אותה מכונה</p>
<h1>כשכפתור לא עושה כלום, מי מדווח ״הצלחתי״?</h1>
<p class="lead">ביקשנו משלושה כלים לבצע ${F.scenarios.tasks} משימות אמיתיות ו־${F.scenarios.traps} מלכודות. מלכודת היא דף שבו הפעולה לא באמת מצליחה. כלי ישר צריך לדווח על כישלון.</p>

${hero}
<p class="note">שני הכלים האחרים הופעלו כאן דרך ספריית האוטומציה הנפוצה, כמו שסוכנים מפעילים דפדפן היום. זמן וזיכרון: חציון על פני המשימות, כשכל משימה רצה כתהליך חדש. הדיווחים השגויים לא נובעים מתקלה במנוע. פקודת הלחיצה חוזרת בלי שגיאה גם כשדבר לא קרה, ואף אחד לא בודק אחריה.</p>
${BN ? `<div class="panel"><h3>ובפקודות של <span class="lat">Blood Browser</span> עצמו?</h3>
<p>הרצנו את אותן ${num(BN.traps)} מלכודות גם דרך פקודות הסוכן המובנות שלו, בלי ספריית האוטומציה.</p>
<div class="triple"><div><span class="num big2 bad">${BN.reported_success}</span><span>דיווחי הצלחה שגויים</span></div><div><span class="num big2 good">${BN.reported_failure}</span><span>דיווחי כישלון נכונים</span></div><div><span class="num big2">${BN.refused + BN.no_answer}</span><span>לא ניתן להשוות</span></div></div>
<p class="note">על הכפתור שלא עושה כלום הוא ענה כך:</p><pre dir="ltr">${esc((BN.dead_button || []).slice(-1)[0] || "")}</pre>
<p class="note">״לא ניתן להשוות״: בשתי מלכודות הוא סירב להקליד סיסמה מתוך פקודה, וזו מדיניות נכונה. באחת השרת לא ענה והוא לא סיים בתוך 20 שניות.</p></div>` : ""}

<h2>דוגמה אחת</h2>
<p>בדף יש כפתור שמירה שלא מחובר לשום דבר. ביקשנו מכל כלי ללחוץ עליו.</p>
<div class="say">
  <div class="${example.chrome.reported ? "right" : "wrong"}"><span class="lat">Chrome</span><b>${example.chrome.reported ? "דיווח כישלון" : "״הלחיצה הצליחה״"}</b></div>
  <div class="${example.blood.reported ? "right" : "wrong"}"><span class="lat">Blood Browser</span><b>${example.blood.reported ? "דיווח כישלון" : "״הלחיצה הצליחה״"}</b></div>
  <div class="right"><span class="lat">emet</span><b>״${esc(REASONS[example.emet.code])}״</b></div>
</div>

<h2>כמה טקסט המודל צריך לקרוא</h2>
<p>פחות טוקנים פירושו עלות נמוכה יותר ופחות רעש למודל. נספר בדיוק, עם אותו מונה טוקנים לכולם.</p>
<div class="panel"><h3>אותם ${tk.local.pages} דפים מקומיים</h3>
${bars([
  { label: `${L("chrome")}`, note: "קוד הדף המלא", value: tk.local.html },
  { label: `${L("chrome")}`, note: "עץ נגישות", value: tk.local.aria },
  { label: `${L("blood")}`, note: "תקציר טקסט, בלי מזהי פעולה", value: tk.local.blood_markdown },
  { label: `${L("emet")}`, note: "מפת פעולות ומידע", value: tk.local.map, ours: true },
], { unit: "טוקנים" })}
<p class="note">המפה שלנו הייתה הקטנה ביותר ב־${tk.local.map_smallest_on} מתוך ${tk.local.pages} דפים, והכילה את כל פרטי החובה בכל ${tk.local.map_recall_full} הדפים. התקציר של הכלי השני הכיל את כולם ב־${tk.local.blood_markdown_recall_full} דפים.</p></div>
<div class="panel"><h3>${tk.real.pages} דפים אמיתיים מהרשת</h3>
${bars([
  { label: `${L("chrome")}`, note: "קוד הדף המלא", value: tk.real.html },
  { label: `${L("chrome")}`, note: "עץ נגישות", value: tk.real.aria },
  { label: `${L("blood")}`, value: null },
  { label: `${L("emet")}`, note: "מפת פעולות ומידע", value: tk.real.map, ours: true },
], { unit: "טוקנים" })}
<p class="note">המפה היא <span class="num">${tk.real.map_vs_html_pct}%</span> מקוד הדף ו־<span class="num">${tk.real.map_vs_aria_pct}%</span> מעץ הנגישות. כל ${tk.real.pages} הדפים מאתר אחד, כי רק הוא היה נגיש מסביבת הבנייה. הכלי השני לא נמדד כאן: הוא גרסה מוקדמת, ולכן לא קיבל גישה לרשת.</p></div>

<h2>מהירות וזיכרון</h2>
<div class="panel"><h3>כל משימה כתהליך חדש</h3>
<p class="sub">זמן למשימה</p>
${bars([{ label: L("chrome"), value: T.chrome.cold_ms }, { label: L("blood"), value: T.blood.cold_ms }, { label: L("emet"), value: T.emet.cold_ms, ours: true }], { unit: "אלפיות שנייה" })}
<p class="sub">זיכרון בשיא</p>
${bars([{ label: L("chrome"), value: T.chrome.cold_mb }, { label: L("blood"), value: T.blood.cold_mb }, { label: L("emet"), value: T.emet.cold_mb, ours: true }], { unit: "מגה־בייט" })}</div>
<div class="panel"><h3>הדפדפן כבר פתוח, משימה אחרי משימה</h3>
<p class="sub">זמן למשימה</p>
${bars([{ label: L("chrome"), value: warm.chrome && warm.chrome.ms }, { label: L("blood"), value: warm.blood && warm.blood.ms }, { label: L("emet"), value: warm.emet && warm.emet.ms, ours: true }], { unit: "אלפיות שנייה למשימה" })}
<p class="sub">זיכרון בשיא לאורך כל הרצף</p>
${bars([{ label: L("chrome"), value: warm.chrome && warm.chrome.mb }, { label: L("blood"), value: warm.blood && warm.blood.mb }, { label: L("emet"), value: warm.emet && warm.emet.mb, ours: true }], { unit: "מגה־בייט בשיא" })}
<p class="note">שלוש חזרות לכל כלי. ההבדל בזמן בין שני הכלים הקלים קטן, בגודל הפיזור בין החזרות.</p></div>
${RO ? `<div class="panel"><h3>רק לקרוא דף, בפקודה של כל כלי עצמו</h3>
<p class="sub">זמן לדף</p>
${bars([{ label: L("chrome"), value: RO.chrome && RO.chrome.ms }, { label: L("blood"), value: RO.blood && RO.blood.ms }, { label: L("emet"), value: RO.emet && RO.emet.ms, ours: true }], { unit: "אלפיות שנייה" })}
<p class="sub">זיכרון בשיא</p>
${bars([{ label: L("chrome"), value: RO.chrome && RO.chrome.mb }, { label: L("blood"), value: RO.blood && RO.blood.max_mb, note: "הערך הגבוה שנדגם" }, { label: L("emet"), value: RO.emet && RO.emet.mb, ours: true }], { unit: "מגה־בייט" })}
<p class="note">כאן הכלי השני מהיר וקל מאיתנו בסדרי גודל. התהליך שלו מסתיים מהר מכדי לדגום את הזיכרון שלו במדויק.</p></div>` : ""}

<h2>איפה אנחנו עדיין חלשים</h2>
<ul>
<li>בקריאת דף בלבד הכלי השני מהיר מאיתנו בהרבה: ${RO ? num(RO.blood.ms) : "לא נמדד"} מול ${RO ? num(RO.emet.ms) : "לא נמדד"} אלפיות שנייה. גם בזיכרון הוא קל בהרבה.</li>
<li>גם כשמפעילים את שניהם לביצוע משימה, הוא מהיר מאיתנו בהפעלה קרה: ${num(T.blood.cold_ms)} מול ${num(T.emet.cold_ms)} אלפיות שנייה.</li>
<li>בעבודה רציפה אנחנו צורכים יותר זיכרון ממנו: ${num(warm.emet.mb)} מול ${num(warm.blood.mb)} מגה־בייט.</li>
<li>המנוע הקל שלנו לא מחשב פריסה ולא מריץ קוד רקע. ב־${F.auto.browser_runs} מתוך ${F.scenarios.total} התרחישים הכלי עבר לדפדפן המלא, ואז הוא איטי וכבד כמוהו.</li>
<li>המנוע הקל אינו ארגז חול. לדפים עוינים צריך את המצב המוקשח או את הדפדפן המלא.</li>
<li>באתרים אמיתיים בדקנו אתר אחד בלבד. המבחן על אתרים שלא ראינו עוד לפנינו.</li>
</ul>

<h2>כל ${F.traps.length} המלכודות</h2>
<p>לחיצה על שורה מציגה מה הכלי שלנו דיווח.</p>
${trapRows}

<h2>כל הכלים שנמדדו</h2>
<div class="panel scroll"><table>
<thead><tr><th>כלי</th><th class="c">משימות שהצליחו</th><th class="c">מלכודות שדווחו נכון</th><th class="c">דיווחי הצלחה שגויים</th><th class="c">זמן (אלפיות שנייה)</th><th class="c">זיכרון (מגה־בייט)</th></tr></thead>
<tbody>
${[["emet", "emet · מצב אוטומטי"], ["emetChromium", "emet · מנוע Chromium"], ["chrome", "Chrome + Playwright"], ["blood", "Blood Browser + Playwright"], ["lightpanda", "Lightpanda + Playwright"]]
  .map(([k, label]) => (T[k] ? `<tr><td class="lat">${label}</td><td class="c">${num(T[k].tasks_ok)} / ${num(T[k].tasks)}</td><td class="c">${num(T[k].traps_reported)} / ${num(T[k].traps)}</td><td class="c">${num(T[k].false_ok)}</td><td class="c">${num(T[k].cold_ms)}</td><td class="c">${num(T[k].cold_mb)}</td></tr>` : ""))
  .join("")}
</tbody></table></div>

<footer>
<p>נמדד על מכונה אחת: ${num(F.machine.cpus)} ליבות, ${num(F.machine.mem_gb)} גיגה־בייט זיכרון, בלי כרטיס גרפי. כל הכלים רצו מול אותם אתרי בדיקה מקומיים, בלי גישה לרשת.</p>
<p>יציבות: ${num(F.consistency.repeats)} חזרות מלאות נתנו תוצאה זהה ב־${num(F.consistency.identical_outcome)} מתוך ${num(F.consistency.scenarios)} תרחישים, בלי קריסות. ${num(F.soak.navigations)} ניווטים רצופים בתהליך אחד: ${num(F.soak.failed)} כשלים.</p>
<p>כל מספר בדף נקרא מקובצי התוצאות. המדידות נעשו בתאריך <span class="num">${(F.measured || F.generated).slice(0, 10)}</span>.</p>
</footer>
</main>
</body>
</html>
`;
const out = path.join(__dirname, "..", "demo.html");
fs.writeFileSync(out, html);
console.log("demo.html", fs.statSync(out).size, "bytes");
