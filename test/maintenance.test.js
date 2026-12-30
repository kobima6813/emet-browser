"use strict";
// Exercise purchase and sign-in outcomes on a loopback fixture.
// node test/maintenance.test.js [--chromium]
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { Session, LightEngine, ChromiumEngine, runScenario } = require("../src");

// Each action reaches a new HTML document with HTTP 200, directly or through a 303 redirect.
const outages = {
  maintenance: "<h1>Down for maintenance</h1><p>Please try again later.</p>",
  scheduledNow: "<h1>Scheduled maintenance</h1><p>We are performing scheduled maintenance. We will be back soon.</p>",
  willReturn: "<h1>We are currently down for maintenance</h1><p>We will be back soon.</p>",
  returnDate: "<h1>Maintenance</h1><p>We will be back online tomorrow.</p>",
  upgrading: "<h1>We’ll be back shortly</h1><p>We’re updating our systems.</p>",
  scheduled: "<h1>Scheduled maintenance</h1>",
  under: "<h1>Site under maintenance</h1>",
  short: "<h1>Maintenance</h1>",
  body: "<h1>Checkout</h1><p>Ordering is currently unavailable.</p>",
  retry: "<h1>We’ll be right back!</h1><p>We’re making improvements. Please try again in a few minutes.</p>",
  action: "<h1>This action is temporarily unavailable</h1>",
  feature: "<h1>This feature is temporarily unavailable</h1>",
  processing: "<h2>Payments are not available right now</h2>",
  unavailable: "<h1>Service unavailable</h1>",
  text: "Temporarily unavailable. Please try again later.",
  noHeading: "Sorry, we’re temporarily unavailable.",
  noHeadingDetail: "Temporarily unavailable due to a system update.",
  long: "<header>" + "Page navigation ".repeat(220) + "</header><main><h1>Maintenance in progress</h1><p>Try again later.</p></main>",
  he: "<h1>האתר בתחזוקה</h1><p>אנא נסו שוב מאוחר יותר.</p>",
  heAction: "<h1>הפעולה אינה זמינה כרגע</h1>",
  heBody: "<h1>ביצוע הזמנה</h1><p>שירות ההזמנות לא זמין כעת. נסו שוב מאוחר יותר.</p>",
  heWork: "<h1>עבודות תחזוקה</h1><p>נשוב בקרוב.</p>",
  heReturn: "<h1>המערכת אינה זמינה כעת</h1><p>נשוב לפעילות מחר בבוקר.</p>",
};
const ordinary = {
  guide: "<h1>Maintenance guide</h1><p>What to do if the site is down for maintenance.</p>",
  help: "<h1>Service unavailable: common causes</h1><p>Check your connection.</p>",
  plainHelp: "What to do when the service is unavailable",
  stock: "<h1>Spare parts</h1><p>The replacement battery is temporarily unavailable.</p><p>Three other models are in stock.</p>",
  signedOut: "<h1>Signed out.</h1><p>Come back soon!</p>",
  goodbye: "<h1>See you soon!</h1><p>We'll be right back.</p>",
  schedule: "<h1>Scheduled maintenance</h1><p>Our service will be temporarily unavailable tomorrow night.</p>",
  upcoming: "<h1>Planned maintenance window</h1><p>Checkout will be offline next week.</p>",
  tomorrow: "<h1>Maintenance</h1><p>We will be down for maintenance tomorrow.</p>",
  history: "<h1>Service status</h1><p>Order processing was temporarily unavailable. All systems operational.</p>",
  confirmed: "<h1>Order confirmed</h1><p>The invoice service is currently unavailable.</p>",
  submitted: "<h1>Your request has been submitted.</h1><p>Receipts temporarily unavailable.</p>",
  hidden: "<h1>Success</h1><p hidden>Service unavailable</p>",
  heHelp: "<h1>מדריך תחזוקה</h1><p>מה לעשות כשהמערכת אינה זמינה כרגע</p>",
  heFuture: "<h1>עבודות תחזוקה</h1><p>מחר בבוקר המערכת תהיה בתחזוקה.</p>",
  heConfirmed: "<h1>ההזמנה התקבלה</h1><p>שירות המעקב אינו זמין כרגע.</p>",
};
const pages = { ...outages, ...ordinary };
let writes = 0;
const server = http.createServer((req, res) => {
  req.resume();
  const [, path, name] = req.url.split("/");
  if (!Object.hasOwn(pages, name)) return res.writeHead(404).end();
  if (req.method === "POST") {
    writes++;
    return res.writeHead(303, { Location: "/result/" + name }).end();
  }
  if (path === "spa") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end('<!doctype html><title>App</title><button>Place order</button><script>' +
      'document.querySelector("button").onclick=()=>{ history.pushState({}, "", "/result/' + name + '");' +
      'document.body.innerHTML=' + JSON.stringify(pages[name]) + '; };</script>');
  }
  const body = path === "result" ? pages[name] : '<form action="/submit/' + name + '" method="post"><button>Place order</button></form>' +
    '<button id="js" onclick="location.href=\'/result/' + name + '\'">Confirm booking</button>' +
    '<a href="/result/' + name + '">Browse spare parts</a>';
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<!doctype html><title>App</title><body>" + body + "</body>");
});

(async () => {
  const engine = process.argv.includes("--chromium") ? new ChromiumEngine() : new LightEngine();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    if (engine.start) await engine.start();
    const errors = [];
    for (const name of Object.keys(pages)) {
      const session = new Session(engine);
      const open = await session.step({ goto: base + "/start/" + name });
      assert.equal(open.status, "ok", JSON.stringify(open));
      writes = 0;
      const target = name === "action" || name === "heAction" ? "#js" : name === "stock" ? "a" : "form button";
      const rec = await session.step({ click: target });
      assert.equal(writes, target === "form button" ? 1 : 0, name);
      assert.equal(rec.effect?.navigation?.status, 200, name + " " + JSON.stringify(rec));
      const outage = Object.hasOwn(outages, name);
      const signals = await engine.call("pageSignals");
      if (outage) assert.ok(!signals.outageInfo, name);
      if (["guide", "help", "schedule", "upcoming", "tomorrow", "history", "heHelp", "heFuture"].includes(name)) assert.equal(signals.outageInfo, true, name);
      if (rec.status !== (outage ? "failed" : "ok") || !rec.verified ||
          (outage && (rec.reason?.code !== "error_page" || rec.page_state?.kind !== "error"))) {
        errors.push([name, rec.status, rec.reason, rec.page_state]);
      }
    }
    assert.deepEqual(errors, []);
    const spa = ["short", "action", "he", "retry", "confirmed", "upcoming", "help", "heConfirmed"];
    for (const name of spa) {
      const session = new Session(engine);
      const open = await session.step({ goto: base + "/spa/" + name });
      assert.equal(open.status, "ok");
      const rec = await session.step({ click: "button" });
      assert.equal(rec.status, Object.hasOwn(outages, name) ? "failed" : "ok", name + " " + JSON.stringify(rec));
      if (rec.status === "failed") assert.equal(rec.reason?.code, "error_page", name);
    }
    if (engine.kind === "light") {
      writes = 0;
      const result = await runScenario({ url: base + "/start/maintenance", steps: [{ click: "form button" }] },
        { engine: "auto", deferChromium: true });
      assert.equal(result.failure?.code, "error_page");
      assert.equal(result.page.state.reason, "service_unavailable");
      assert.equal(result.engine.deferred, undefined);
      assert.equal(result.safe_to_replay, false);
      assert.equal(writes, 1);
    }
    console.log("maintenance (" + engine.kind + "): " + (Object.keys(pages).length + spa.length + Number(engine.kind === "light")) + " passed");
  } finally {
    await engine.close();
    server.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
