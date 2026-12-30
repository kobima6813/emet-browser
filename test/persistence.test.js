"use strict";
// Loopback profile editor. All writes receive success, including writes to a
// different record. The read API is the only way a new page sees server data.
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const test = require("node:test");
const { Session, LightEngine, ChromiumEngine } = require("../src");
const { findChromium } = require("../src/chromium/find");

const initial = { owner: "Mara", region: "West", backup: "Jules", digest: false };
function app(mode, visit) {
  const toggle = mode.startsWith("toggle");
  const storage = ["localStorage", "sessionStorage"].includes(mode);
  const fields = toggle
    ? '<label><input type="checkbox" name="digest" id="digest"> Weekly digest</label>'
    : '<label>Account owner <input id="owner" name="owner" value="Mara"></label>' +
      '<label>Region <input name="region" id="region" value="West"></label><button>Update</button>';
  return `<!doctype html><title>Profile</title>
    <h1>${mode === "checkout" ? "Checkout – Step 2 of 3" : "Team profile"}</h1>
    <form id="editor" action="/api/profile" method="post">${fields}</form>
    <p>Backup owner <span id="backup"></span></p>
    ${mode === "draft" ? '<form><label>Private note <input id="note"></label></form>' : ""}
    <output></output>
    ${mode === "isolation" ? '<button id="inspect" onclick="document.querySelector(\'output\').textContent = localStorage.visit + document.cookie">Inspect</button>' : ""}
    <script>
      const form = document.querySelector("#editor");
      ${mode === "isolation" ? `
        localStorage.visit = "visit${visit}";
        document.cookie = "view=${visit}";
        if (${visit} > 1) fetch("/api/profile", {method:"POST",body:"owner=unwanted"}).catch(() => {});
      ` : ""}
      ${mode === "required" ? 'sessionStorage.setItem("tab", "private");' : ""}
      function show(record) {
        if (form.elements.digest) form.elements.digest.checked = record.digest;
        else {
          form.elements.owner.value = record.owner;
          form.elements.region.value = record.region;
          document.querySelector("#backup").textContent = record.backup;
        }
      }
      ${storage ? `const saved = ${mode}.getItem("profile"); if (saved) show(JSON.parse(saved));` :
        mode === "static" ? "" : 'fetch("/api/profile").then(r => r.json()).then(show);'}
      ${mode === "redirect" ? "" : `
      form.addEventListener("${toggle ? "change" : "submit"}", async event => {
        event.preventDefault();
        const data = new FormData(form);
        ${mode === "noRequest" ? "" : storage ? `${mode}.setItem("profile", JSON.stringify(Object.fromEntries(data)));` :
          'await fetch(form.action, { method: "POST", body: new URLSearchParams(data).toString() });'}
        ${mode === "clear" ? "form.reset();" : ""}
        document.querySelector("output").textContent = "Profile updated";
      });`}
    </script>`;
}

function fixture(mode) {
  let current = { ...initial };
  const seen = { pages: 0, reads: 0, writes: 0 };
  const server = http.createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    if (req.url === "/api/profile") {
      res.setHeader("content-type", "application/json");
      if (req.method === "GET") {
        seen.reads++;
        return res.end(JSON.stringify(current));
      }
      seen.writes++;
      let body = "";
      for await (const part of req) body += part;
      const fields = Object.fromEntries(new URLSearchParams(body));
      const update = () => Object.assign(current, fields, { digest: fields.digest === "on" });
      // Real server timers continue while the lightweight page advances its own clock.
      switch (mode) {
        case "partial": current.owner = fields.owner; break;
        case "wrong": current.backup = fields.owner; break;
        case "toggleIgnored": break;
        case "rollback": update(); setTimeout(() => { current = { ...initial }; }, 180); break;
        case "delayed": setTimeout(update, 500); break;
        case "transform": update(); current.owner = current.owner.toUpperCase(); break;
        case "redirect": update(); return res.writeHead(303, { location: "/summary" }).end();
        default: update();
      }
      return res.end('{"ok":true}');
    }
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (req.url === "/summary") return res.end("<h1>Profile updated</h1>");
    if (req.url !== "/" + mode) return res.writeHead(404).end();
    seen.pages++;
    return res.end(app(mode, seen.pages));
  });
  return { server, seen, record: () => current };
}

const modes = ["wrong", "partial", "rollback", "toggleIgnored", "toggleSaved", "saved", "delayed",
  "transform", "clear", "redirect", "static", "localStorage", "sessionStorage", "checkout", "draft",
  "one-time", "required", "isolation", "noRequest"];

async function exercise(engine, mode) {
  const { server, seen, record } = fixture(mode);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const session = new Session(engine);
    const prepare = async action => {
      const rec = await session.step(action);
      assert.equal(rec.status, "ok", JSON.stringify(rec));
      assert.equal(rec.persistence, undefined, "ordinary edits need no persistence check");
    };
    await prepare({ goto: "http://127.0.0.1:" + server.address().port + "/" + mode });
    const toggle = mode.startsWith("toggle");
    if (mode === "draft") await prepare({ fill: { target: "#note", value: "still editing" } });
    if (!toggle) await prepare({ fill: { target: "#owner", value: "Riley" } });
    if (mode === "partial" || mode === "saved") await prepare({ fill: { target: "#region", value: "East" } });
    const rec = await session.step(toggle ? { click: "#digest" } : mode === "noRequest" ?
      { submit: "#editor" } : { click: "button", ...(mode === "required" && { persist: { required: true } }) });
    assert.equal(seen.writes, mode.endsWith("Storage") || mode === "noRequest" ? 0 : 1, "a verification must never replay a save");
    if (["wrong", "partial", "rollback", "toggleIgnored", "noRequest"].includes(mode)) {
      assert.equal(rec.status, "failed", JSON.stringify(rec));
      assert.equal(rec.reason.code, "write_not_persisted");
      assert.equal(rec.persistence.persisted, false);
      assert.ok(seen.reads >= 3, "the original read and two independent reads of the saved state");
      if (mode === "wrong") assert.equal(record().backup, "Riley");
      if (mode === "partial") {
        assert.equal(record().owner, "Riley");
        assert.match(JSON.stringify(rec.persistence.missing), /Region/);
      }
    } else if (mode === "required") {
      assert.equal(rec.status, "failed");
      assert.equal(rec.reason.code, "persistence_unverified");
      assert.equal(rec.persistence.checked, false);
      assert.equal(seen.pages, 1);
    } else {
      assert.equal(rec.status, "ok", JSON.stringify(rec));
      if (["saved", "delayed", "toggleSaved", "localStorage"].includes(mode)) assert.equal(rec.persistence?.persisted, true, JSON.stringify(rec));
      if (mode === "delayed") assert.equal(record().owner, "Riley");
      if (["checkout", "one-time", "draft"].includes(mode)) {
        assert.deepEqual(seen, { pages: 1, reads: 1, writes: 1 });
        assert.equal(rec.persistence?.persisted, null);
        assert.ok(rec.persistence.note && rec.warnings?.length);
      }
      if (mode === "static") assert.equal(rec.persistence.persisted, null);
      if (mode === "sessionStorage") {
        assert.equal(seen.pages, 1);
        assert.equal(rec.persistence.checked, false);
      }
      if (mode === "isolation") {
        assert.equal(seen.pages, 2);
        assert.equal(rec.persistence.persisted, null);
        assert.ok(rec.persistence.writes_refused_during_check);
        await prepare({ click: "#inspect" });
        assert.match((await session.observe()).map, /visit1view=1/);
      }
      if (mode === "draft") assert.match((await session.observe()).map, /still editing/);
      if (mode === "redirect") assert.match((await session.observe()).url, /\/summary$/);
      if (mode === "transform") assert.equal(record().owner, "RILEY");
    }
    // A second read must never replace the live document with the server's copy.
    if (!toggle && !["redirect", "clear"].includes(mode)) assert.match((await session.observe()).map, /Riley/);
    return rec.persistence;
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const engines = process.argv.includes("--chromium") ? [ChromiumEngine] : [LightEngine];
if (process.env.EMET_TEST_ALL && process.env.EMET_CHROME && findChromium(process.env.EMET_CHROME) &&
    !engines.includes(ChromiumEngine)) engines.push(ChromiumEngine);
for (const Engine of engines) {
  test(Engine.name + " automatic save verification", async t => {
    const engine = new Engine();
    try {
      await engine.start?.();
      for (const mode of modes) await t.test(mode, async subtest => {
        const check = await exercise(engine, mode);
        if (["saved", "toggleSaved"].includes(mode)) subtest.diagnostic("Verification took " + check.ms + " ms");
      });
    } finally {
      await engine.close();
    }
  });
}
