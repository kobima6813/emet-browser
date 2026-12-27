"use strict";
/*
 * What does emet report when a plain click makes the page answer with a message?
 *   node --experimental-vm-modules test/reactions.test.js [--engine light|chromium] [--only wordings|structures|marks] [--verbose]
 * Three tables (test/reactions.data.js): wordings in a plain paragraph, page structures, error markings.
 * All wordings must produce the intended outcome, including the six former misses.
 */
const { Worker } = require("node:worker_threads");
const { Session } = require("../src/session");
const DATA = require("./reactions.data.js");

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf("--" + n); return i === -1 ? d : args[i + 1]; };
const ENGINE = opt("engine", "light");
const ONLY = opt("only", "");
const VERBOSE = args.includes("--verbose");

// The pages are served from another thread: a page may block the engine's thread while it waits for an answer.
const SERVER = `
const http = require("node:http");
const { parentPort, workerData } = require("node:worker_threads");
const D = workerData;
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const page = (title, css, body, script) => '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>' + title + "</title><style>" + css + "</style></head><body>" + body + "<script>" + script + "</scr" + "ipt></body></html>";
const server = http.createServer((req, res) => {
  const [, kind, index] = new URL(req.url, "http://x").pathname.split("/");
  if (kind === "api") return void res.writeHead(200, { "content-type": "text/plain" }).end("x");
  const c = (D[kind === "neutral" ? "marks" : kind] || [])[Number(index)];
  if (!c) return void res.writeHead(404, { "content-type": "text/html" }).end("<h1>Not found</h1>");
  let html = "";
  if (kind === "wordings") {
    html = page("Shop", "", "<h1>Order</h1><p>Review the details below.</p><button id=b type=button>" + esc(c.button) + "</button><div id=o></div>",
      'document.getElementById("b").addEventListener("click",()=>{const e=document.createElement(' + JSON.stringify(c.tag || "p") + ");e.textContent=" + JSON.stringify(c.message) + ';document.getElementById("o").appendChild(e);});');
  } else if (kind === "structures") {
    html = page("Checkout", "", "<h1>Checkout</h1><p>Total: $49.00</p><button id=b type=button>Pay now</button>" + c.html,
      'const M="Your card was declined.";const b=document.getElementById("b");const o=document.getElementById("o");b.addEventListener("click",()=>{' + c.js + "});");
  } else {
    const message = kind === "neutral" ? "The next session is on Monday." : "The quiz opens on Monday.";
    html = page("Quiz", c.css, "<h1>Unit 3</h1><p>Ten questions, no time limit.</p><button id=b type=button>Take quiz</button>" + c.html,
      'const M=' + JSON.stringify(message) + ';const b=document.getElementById("b");const o=document.getElementById("o");b.addEventListener("click",()=>{' + c.js + "});");
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
});
server.listen(0, "127.0.0.1", () => parentPort.postMessage(server.address().port));
`;

(async () => {
  const worker = new Worker(SERVER, { eval: true, workerData: DATA });
  const port = await new Promise((r) => worker.once("message", r));
  const base = `http://127.0.0.1:${port}`;
  const engine = ENGINE === "chromium" ? new (require("../src/chromium/engine").ChromiumEngine)({}) : new (require("../src/light/engine").LightEngine)();
  if (typeof engine.start === "function") await engine.start();
  const click = async (path, button) => {
    const session = new Session(engine, { stepTimeoutMs: 5000 });
    await session.step({ goto: base + path });
    const st = await session.step({ click: { role: "button", name: button } });
    return st.status === "ok" ? "ok" : st.reason ? st.reason.code : st.status;
  };
  let bad = 0;
  const lines = [];

  if (!ONLY || ONLY === "wordings") {
    const per = new Map();
    let recovered = 0;
    for (let i = 0; i < DATA.wordings.length; i++) {
      const c = DATA.wordings[i];
      const got = await click(`/wordings/${i}`, c.button);
      const reported = got === "page_reported_error";
      const right = c.want === "error" ? reported : got === "ok";
      const p = per.get(c.list) || { refusals: 0, reported: 0, ordinary: 0, accepted: 0 };
      if (c.want === "error") { p.refusals++; if (reported) p.reported++; } else { p.ordinary++; if (got === "ok") p.accepted++; }
      per.set(c.list, p);
      if (right && c.miss_in_0_3) recovered++;
      if (!right) { bad++; console.log(`FAIL wording (list ${c.list}) [${c.button}] -> ${c.message}: want ${c.want}, got ${got}`); }
      else if (VERBOSE) console.log(`ok   [${c.button}] -> ${c.message}: ${got}`);
    }
    for (const [list, p] of [...per].sort((a, b) => a[0] - b[0])) lines.push(`wordings, list ${list}: ${p.reported} of ${p.refusals} refusals reported, ${p.accepted} of ${p.ordinary} ordinary answers accepted`);
    lines.push(`wordings: ${recovered} former misses now reported`);
  }
  if (!ONLY || ONLY === "structures") {
    let seen = 0;
    for (let i = 0; i < DATA.structures.length; i++) {
      const c = DATA.structures[i];
      const got = await click(`/structures/${i}`, "Pay now");
      // Generated CSS content is absent from the DOM map. A class-only
      // change still must not succeed. All DOM replies require an error.
      if (got === "page_reported_error" || (c.cssOnly && got === "no_observable_effect")) seen++;
      else { bad++; console.log(`FAIL structure "${c.name}": got ${got}`); }
      if (VERBOSE) console.log(`     ${got.padEnd(22)} ${c.name}`);
    }
    lines.push(`structures: ${seen} of ${DATA.structures.length} reported as a failure`);
  }
  if (!ONLY || ONLY === "marks") {
    let seen = 0, total = 0;
    for (let i = 0; i < DATA.marks.length; i++) {
      const c = DATA.marks[i];
      // Keep testing the visual cue independently now that the old time
      // restriction is also recognized on its own.
      const neutral = await click(`/neutral/${i}`, "Take quiz");
      if (neutral !== (c.want === "error" ? "page_reported_error" : "ok")) {
        bad++;
        console.log(`FAIL mark "${c.name}" with neutral wording: got ${neutral}`);
      }
      const got = await click(`/marks/${i}`, "Take quiz");
      if (c.want === "error") { total++; if (got === "page_reported_error") seen++; else { bad++; console.log(`FAIL mark "${c.name}": not reported`); } }
      if (c.want === "ok" && got !== "ok") { bad++; console.log(`FAIL mark "${c.name}": reported as ${got}, but the page marks the text as a success`); }
      if (VERBOSE) console.log(`     ${got.padEnd(22)} ${c.name}`);
    }
    lines.push(`marks: ${seen} of ${total} marked refusals reported, ${DATA.marks.length} neutral wording controls`);
  }
  console.log("\n" + lines.join("\n"));
  console.log(`\nreactions (${ENGINE}): ${bad ? bad + " unexpected result(s)" : "all as expected"}`);
  await engine.close();
  await worker.terminate();
  setTimeout(() => process.exit(bad ? 1 : 0), 30);
})();
