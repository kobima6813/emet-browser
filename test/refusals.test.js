"use strict";
// node test/refusals.test.js [--chromium]
// Every response is ordinary visible text, without status roles, styling, classes or error headings.
// Near-identical answers can describe a refusal or be exactly the content the control asked to see.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const http = require("node:http");
const { Session, LightEngine, ChromiumEngine } = require("../src");

const cases = [];
function group(post, refused, examples) {
  for (const [button, text] of examples) cases.push({ post, refused, button, text });
}

group(false, true, [
  ["Reserve a seat", "Someone else just took the last seat."],
  ["Add 8 to bag", "Only 3 left in stock. You requested 8."],
  ["Resend code", "Wait 45 seconds before requesting another code."],
  ["Join course", "Enrolment opens next Tuesday."],
  ["Confirm transfer", "Your balance is $12 short of the transfer amount."],
  ["שלח בקשה", "יש לצרף צילום תעודה לפני שליחת הבקשה."],
  ["הזמן ארבעה כרטיסים", "נותרו 2 כרטיסים בלבד. ביקשת 4."],
  ["הירשם לסדנה", "מועד ההרשמה לסדנה חלף."],
  ["שמור מסמך", "מישהו אחר ערך את המסמך. השינויים שלך לא נשמרו."],
  ["שלם עכשיו", "חסרים 15 שקלים להשלמת התשלום."],
]);
group(false, false, [
  ["Check availability", "Someone else just took the last seat."],
  ["Stock levels", "Only 3 left in stock."],
  ["How often can I get a code?", "Wait 45 seconds before requesting another code."],
  ["View course schedule", "Enrolment opens next Tuesday."],
  ["Pay invoice", "Invoice paid. Your balance is now zero."],
  ["שאלות ותשובות", "יש לצרף צילום תעודה לפני שליחת הבקשה."],
  ["בדיקת זמינות", "נותרו 2 כרטיסים בלבד."],
  ["הצג מועדים", "מועד ההרשמה לסדנה חלף."],
  ["חפש מסמכים", "לא נמצאו מסמכים שתואמים לחיפוש."],
  ["שלם עכשיו", "התשלום בוצע. יתרת הכרטיס כעת אפס."],
]);

// The second document always answers HTTP 200 and has the same neutral title and heading as the form.
group(true, true, [
  ["Apply discount", "This discount expired last Friday."],
  ["Send transfer", "The bank turned down this transfer."],
  ["Save preferences", "We rolled back your changes."],
  ["Upload proof", "Upload rejected. This file type is not supported."],
  ["החל קופון", "הקופון כבר מומש בהזמנה קודמת."],
  ["צור חשבון", "כתובת הדואר הזו משויכת לחשבון אחר. יש לבחור כתובת אחרת."],
  ["פרסם מודעה", "המודעה הוחזרה לתיקון. הפרסום בוטל."],
  ["הזמן משלוח", "הכתובת מחוץ לאזור החלוקה שלנו."],
]);
group(true, false, [
  ["Search offers", "Expired offers: winter sale, spring sale."],
  ["View transfer history", "The bank turned down this transfer."],
  ["Undo changes", "We rolled back your changes."],
  ["Upload proof", "Upload complete. Files over 10 MB are rejected."],
  ["הצג היסטוריית הטבות", "הקופון כבר מומש בהזמנה קודמת."],
  ["שאלות נפוצות", "מה עושים כשכתובת הדואר משויכת לחשבון אחר?"],
  ["פרסם מודעה", "המודעה פורסמה. אם התשלום יידחה בעתיד נודיע לך."],
  ["חפש נקודת איסוף", "אין נקודות איסוף פנויות בסביבה."],
]);

// Boundaries for the additional rules. A mention of a limit can follow a
// successful operation, and an acknowledgement can precede an actual failure.
group(false, true, [
  ["Place order", "No order was placed. Your card has not been charged."],
  ["Buy tickets", "You requested 6 tickets. 4 tickets remain."],
  ["Join event", "All places have been filled."],
  ["Send payment", "We’ve had to reverse the transfer."],
  ["Submit claim", "The deadline for filing this claim has passed."],
  ["Invite", "Your plan allows up to 5 team members."],
  ["Upload photos", "You have no storage space left."],
  ["הצטרף לקורס", "ההרשמה תיפתח ביום ראשון."],
  ["הזמן מקום", "כל המקומות נתפסו."],
  ["שלח בקשה", "הבקשה הוחזרה לתיקון."],
]);
group(false, false, [
  ["Order details", "No order was placed."],
  ["Add tickets", "You requested 2 tickets. 4 tickets remain."],
  ["Reserve", "Seat reserved. Entry opens at 18:00."],
  ["Save preferences", "All set. Your settings sync once per hour."],
  ["Save reminder", "Reminder saved. We will call you next week."],
  ["Upgrade plan", "Upgrade complete. Your plan allows up to 5 team members."],
  ["Apply discount", "Discount applied. Gift card balance is zero."],
  ["פרטי הקורס", "ההרשמה תיפתח ביום ראשון."],
  ["הזמן מקום", "המקום הוזמן. כל המקומות נתפסו."],
  ["בטל", "הבקשה בוטלה."],
]);
group(true, true, [
  ["Save", "No changes have been saved."],
  ["Submit order", "Request received. Payment was rejected."],
  ["Apply offer", "This offer is reserved for new customers."],
  ["Upload", "This file is over the allowed size."],
  ["שלם", "לא בוצע חיוב. בחר אמצעי תשלום אחר."],
]);
group(true, false, [
  ["Save", "All changes saved without errors."],
  ["Pay", "Payment confirmed. You will not be charged again."],
  ["Find offers", "This offer is reserved for new customers."],
  ["File details", "This file is over the allowed size."],
  ["אשר", "הבקשה התקבלה. לא נדרשת פעולה נוספת."],
]);

const writes = new Map();
const server = http.createServer((req, res) => {
  req.resume();
  const m = /^\/item\/(\d+)$/.exec(req.url);
  const item = m && cases[Number(m[1])];
  if (!item) return res.writeHead(404).end();
  const isPost = req.method === "POST";
  if (isPost) writes.set(req.url, (writes.get(req.url) || 0) + 1);
  const he = /[א-ת]/.test(item.button);
  const title = he ? "אזור אישי" : "My account";
  let body;
  if (isPost) body = `<p id=x>${item.text}</p>`;
  else if (item.post) body = `<form method="post"><button>${item.button}</button></form>`;
  else body = `<button type="button">${item.button}</button><div id=x></div>
    <script>document.querySelector("button").onclick = () => {
      document.getElementById("x").textContent = ${JSON.stringify(item.text)};
    };</script>`;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(`<!doctype html><html lang="${he ? "he" : "en"}"><title>${title}</title><body><h1>${title}</h1>${body}</body></html>`);
});

(async () => {
  const engine = process.argv.includes("--chromium") ? new ChromiumEngine() : new LightEngine();
  const results = new Map();
  let failures = 0;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    if (engine.start) await engine.start();
    for (const [i, item] of cases.entries()) {
      const path = "/item/" + i;
      const label = (item.post ? "POST" : "inline") + (item.refused ? " refusals" : " legitimate answers");
      const count = results.get(label) || { pass: 0, total: 0 };
      count.total++;
      results.set(label, count);
      const session = new Session(engine);
      try {
        const start = await session.step({ goto: base + path });
        assert.equal(start.status, "ok", JSON.stringify(start.reason));
        const step = await session.step({ click: { role: "button", name: item.button } });
        assert.equal((await session.extract({ body: "#x" })).body.value, item.text, "expected page answer was absent");
        assert.equal(writes.get(path) || 0, Number(item.post), "unexpected POST count");
        assert.equal(Boolean(step.effect?.navigation), item.post, "unexpected navigation");
        assert.equal(step.verified, true, "unverified outcome");
        const got = step.status === "ok" ? "ok" : step.reason?.code || step.status;
        assert.equal(got, item.refused ? "page_reported_error" : "ok", "got " + got);
        assert.equal(step.status, item.refused ? "failed" : "ok");
        count.pass++;
      } catch (e) {
        failures++;
        console.log(`FAIL ${label} [${item.button}] ${item.text} (${e.message.split("\n")[0]})`);
      }
    }
  } finally {
    await engine.close();
    server.close();
  }
  for (const [name, count] of results) console.log(`${name}: ${count.pass}/${count.total} passed`);
  console.log(`plain text (${engine.kind}): ${cases.length - failures}/${cases.length} passed`);
  if (failures) process.exitCode = 1;
})().catch(e => { console.error(e); process.exitCode = 1; });
