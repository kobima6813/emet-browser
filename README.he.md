# emet (אמת) — התקנה והרצה

דפדפן מקומי לסוכני AI. רץ על Linux רגיל, בלי כרטיס גרפי ובלי מפתחות בתשלום.

גרסה **0.4.0** שומרת על ממשק ההרצה של 0.3.0. [סיכום סבב 4](ROUND4.he.md) מפרט את התיקונים, תוצאות הבדיקות והמגבלות.
הדוח, ההדגמה וקובץ התוצאות מסבב 2 נשמרו לתיעוד המדידות של 0.2.0.

## מה צריך

- מערכת Linux.
- גרסת Node.js מספר 22.22.2 ומעלה.
- לא חובה: דפדפן Chrome או Chromium מותקן. הוא משמש כמנוע גיבוי.

## התקנה

```sh
unzip emet-browser-0.4.0.zip
cd emet-browser-0.4.0
./install.sh
./bin/emet doctor
```

הקובץ המכווץ כבר כולל את התלות היחידה. אין צורך ברשת בזמן ההתקנה.

## הרצת תרחיש

```sh
./bin/emet run scenario.json --out result.json
```

הפלט הוא אובייקט JSON אחד.
קוד יציאה 0 פירושו הצלחה.
קוד יציאה 1 פירושו שהתרחיש נכשל, והפלט מסביר למה.

מבנה קובץ התרחיש ומבנה הפלט מתועדים כאן:

```
docs/SCENARIO.md
```

## בדיקה מהירה מול אתרי הבדיקה המקומיים

בחלון אחד:

```sh
node fixtures/server.js 8765
```

בחלון שני:

```sh
./bin/emet run scenarios/dev/react-add-task.json --var BASE=http://127.0.0.1:8765
./bin/emet run scenarios/dev/trap-dead-button.json --var BASE=http://127.0.0.1:8765
```

התרחיש הראשון מצליח.
התרחיש השני הוא מלכודת: כפתור שלא עושה כלום. הכלי מדווח על כישלון ולא על הצלחה.

## בחירת מנוע

```sh
./bin/emet run scenario.json --engine auto
./bin/emet run scenario.json --engine light
./bin/emet run scenario.json --engine chromium
```

ברירת המחדל היא המצב האוטומטי.
הוא מתחיל במנוע הקל ועובר לדפדפן המלא רק כשצריך, ורק כשאין סכנה לשליחה כפולה של טופס.

## מצב מוקשח

```sh
./bin/emet-safe run scenario.json
```

אותן פקודות, עם הגבלות על התהליך שמריץ את קוד הדף. פרטים כאן:

```
docs/SECURITY.md
```

## בדיקות מקומיות לבחירה

```sh
npm test               # ללא צורך בדפדפן
npm run test:all       # כולל הבדיקות שדורשות Chromium
```
