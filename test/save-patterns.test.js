"use strict";
// A directory editor with separate query and command URLs. The acknowledgement
// is optimistic, so only the next reader knows which member (if any) changed.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const http = require("node:http");
const test = require("node:test");
const { Session, LightEngine, ChromiumEngine, compactStep } = require("../src");
const { findChromium } = require("../src/chromium/find");

const original = { alias: "Flint", shift: "am", alerts: false };
const editName = { fill: { target: "#alias", value: "Larch" } };
const editDigits = { fill: { target: "#alias", value: "5551234567" } };
const editShift = { select: { target: "#shift", value: "pm" } };
const optIn = { click: "#alerts" };

function editor({ source, sink, ui, auto }) {
  const cache = sink === "tab" ? "sessionStorage" : "localStorage";
  const overlay = sink === "local" || sink === "tab";
  return `<!doctype html><title>Staff directory</title>
    <form name="member">
      <label>Call sign <input id="alias" ${source === "static" ? 'value="Flint"' : ""}></label>
      <label>Duty <select id="shift"><option value="am">Morning</option><option value="pm">Evening</option></select></label>
      <label><input id="alerts" type="checkbox">Send reminders</label>
      ${auto ? "" : '<button type="button">Apply changes</button>'}
    </form><output></output>
    <script>
      const form = document.forms.member;
      let { alias, shift, alerts } = form.elements;
      const notice = document.querySelector("output");
      let prior = alias.value;
      ${source === "static" ? 'fetch("/theme").then(r => r.json()).then(t => { document.body.className = t.color; alias.value = "Flint"; });' : `
      function render({ member }) {
        ${overlay ? `member = JSON.parse(${cache}.getItem("prefs")) || member;` : ""}
        prior = member.alias;
        ${source === "template" ? `alias.outerHTML = '<input id="alias" value="' + prior + '">'; alias = form.elements.alias;` :
          source === "attribute" ? 'alias.setAttribute("value", prior);' :
          source === "default" ? "alias.defaultValue = prior;" : "alias.value = prior;"}
        shift.querySelector('[value="' + member.shift + '"]').selected = true;
        alerts.checked = member.alerts;
      }
      function load() {
        ${source === "xhr" ? `
        const request = new XMLHttpRequest();
        request.open("GET", "/directory/71");
        request.onload = () => render(JSON.parse(request.responseText));
        request.send();` : 'fetch("/directory/71").then(r => r.json()).then(render);'}
      }
      load();`}
      async function commit() {
        const body = JSON.stringify({ alias: alias.value, shift: shift.value, alerts: alerts.checked });
        notice.textContent = "Changes applied";
        ${sink === "none" ? "" : overlay || sink === "unused" ? `${cache}.setItem("prefs", body);` :
          `await fetch("/amend/${sink === "neighbor" ? 72 : 71}", { method: "PATCH", body });`}
        ${ui === "refresh" ? "load();" : ui === "restore" ? "alias.value = prior;" : ui === "reset" ? "form.reset();" :
          ui === "clear" ? 'alias.value = "";' : ui === "format" ? "alias.value = alias.value.toUpperCase();" : ""}
      }
      ${auto === "input" ? "alias.oninput" : auto ? "shift.onchange" : 'form.querySelector("button").onclick'} = commit;
    </script>`;
}

async function exercise(engine, options, expected) {
  const { edits = [editName], sink, delay, accepted, auto, ui } = options;
  const members = { 71: { ...original }, 72: { ...original, alias: "Ash" } };
  if (ui === "mask") members[71].alias = "(555) 123-4567";
  const writes = [];
  let pages = 0, reads = 0, timer;
  const server = http.createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    if (req.method === "GET" && req.url === "/editor") {
      pages++;
      return res.writeHead(200, { "content-type": "text/html" }).end(editor(options));
    }
    res.setHeader("content-type", "application/json");
    if (req.method === "GET" && req.url === "/directory/71") {
      reads++;
      return res.end(JSON.stringify({ member: members[71] }));
    }
    if (req.method === "GET" && req.url === "/theme") return res.end('{"color":"light"}');
    if (req.method !== "GET") writes.push(req.method + " " + req.url);
    if (req.method !== "PATCH" || !/^\/amend\/7[12]$/.test(req.url)) return res.writeHead(404).end();
    let body = "";
    for await (const chunk of req) body += chunk;
    const update = JSON.parse(body);
    if (sink === "partial") delete update.shift;
    if (ui === "mask") update.alias = update.alias.replace(/^(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3");
    if (ui === "format") update.alias = update.alias.toUpperCase();
    const apply = () => Object.assign(members[req.url.split("/").pop()], update);
    // Wall-clock delay survives both independent readers and virtual page time.
    if (delay) {
      timer = setTimeout(apply, delay);
      return accepted ? res.writeHead(202).end('{"queued":true}') : res.end('{"ok":true}');
    }
    if (sink !== "drop") apply();
    res.writeHead(options.empty200 ? 200 : 204).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const session = new Session(engine);
    const actions = [{ goto: "http://127.0.0.1:" + server.address().port + "/editor" }, ...edits];
    if (!auto) actions.push({ click: "button", timeout_ms: options.timeout });
    const save = actions.pop();
    for (const step of actions) {
      const rec = await session.step(step);
      assert.equal(rec.status, "ok", JSON.stringify(rec));
      assert.equal(rec.persistence, undefined, "no readback before the save");
    }
    // Hold the private target for longer than the old 800 ms startup
    // allowance plus the old 900 ms final-read margin. The browser still
    // makes each real GET. Avoid machine-specific CPU stress loops.
    const prepare = engine.preparePeek;
    if (options.slow) {
      if (prepare) engine.preparePeek = async () => {
        const ready = prepare.call(engine);
        await new Promise(resolve => setTimeout(resolve, 1800));
        return ready;
      };
      else {
        // Light has no speculative target. Delay the first snapshot.
        const peek = engine.peek;
        engine.peek = async (...args) => {
          delete engine.peek;
          const result = await peek.call(engine, ...args);
          await new Promise(resolve => setTimeout(resolve, 1600));
          return result;
        };
      }
    }
    let result;
    try { result = await session.step(save); }
    finally { if (options.slow) delete engine[prepare ? "preparePeek" : "peek"]; }
    const noCommand = ["none", "unused", "local", "tab"].includes(sink);
    assert.deepEqual(writes, noCommand ? [] : [sink === "neighbor" ? "PATCH /amend/72" : "PATCH /amend/71"]);
    assert.equal(result.status, expected === false ? "failed" : "ok", JSON.stringify(result));
    assert.equal(result.persistence?.persisted, expected, JSON.stringify(result));
    if (expected === false) {
      assert.equal(result.reason.code, "write_not_persisted");
      assert.ok(pages >= 3 && reads >= pages, "a loss needs multiple independent reads");
      assert.ok(result.persistence.ms >= 4000 && result.persistence.ms <= 5100, "bounded confirmation window");
      if (noCommand) assert.equal(result.persistence.no_write_seen, true);
    }
    if (sink === "neighbor") assert.equal(members[72].alias, "Larch");
    if (sink === "partial") {
      assert.equal(members[71].alias, "Larch");
      assert.match(JSON.stringify(result.persistence.missing), /Duty/);
      assert.doesNotMatch(JSON.stringify(result.persistence.missing), /Call sign/);
    }
    if (sink === "tab") assert.equal(pages, 1);
    if (delay && !options.timeout) assert.ok(reads >= 3 && members[71].alias === "Larch");
    if (ui && !noCommand && sink !== "drop") assert.equal(members[71].alias, ui === "mask" ? "(555) 123-4567" : ui === "format" ? "LARCH" : "Larch");
    if (options.timeout) {
      assert.match(result.persistence.note, /time/);
      if (result.persistence.status === 200) {
        assert.equal(result.persistence.suspected_loss, true);
        assert.equal(result.verified, false);
        assert.equal(result.action_outcome.verified, true);
        assert.equal(compactStep(result).suspected_loss, true);
        assert.equal(compactStep(result).not_persisted, undefined);
      }
    } else assert.equal(result.persistence?.suspected_loss, undefined);
    if (delay === 2200) console.log(engine.kind, "delayed 2.2 s save verified in", result.persistence.ms, "ms");
    if (expected === true && !delay) assert.equal(pages, 2, "normal saves need only one fresh visit");
    const live = await engine.call("persistenceFields");
    const value = label => live.find(f => f.name.includes(label))?.value;
    if (edits.includes(editName)) assert.equal(value("Call sign"),
      ui === "restore" || ui === "reset" || (ui === "refresh" && noCommand) ? "Flint" :
        ui === "clear" ? "" : ui === "format" ? "LARCH" : "Larch");
    if (edits.includes(optIn)) assert.equal(value("Send reminders"), "true");
    if (edits.includes(editShift)) assert.equal(value("Duty"), JSON.stringify(["pm"]));
  } finally {
    clearTimeout(timer);
    server.closeAllConnections();
    server.close();
  }
}

// Two independent engines overlap the grace periods. Each case has a new
// origin, server and Session.
const groups = {
  records: [
    ["no command after loading a default", { source: "default", sink: "none" }, false],
    ["local override restored over server data", { source: "default", sink: "local" }, true],
    ["storage written but never read", { sink: "unused" }, false],
    ["tab-only override", { sink: "tab" }, null],
    ["different record updated", { source: "attribute", sink: "neighbor" }, false],
    ["different endpoint updates this record with 204", { source: "attribute" }, true],
    ["template renders lost edit after empty 200", { source: "template", sink: "drop", empty200: true }, false],
    ["template renders saved edit after empty 200", { source: "template", empty200: true }, true],
    ["unrelated GET on a write-only form", { source: "static" }, null],
    ["unmarked delayed success", { delay: 2200 }, true],
    ["accepted and queued", { delay: 2800, accepted: true }, true],
    ["short budget cannot establish a loss", { delay: 1800, timeout: 800 }, null],
    ["short budget with a dropped write", { sink: "drop", timeout: 900 }, null],
  ],
  controls: [
    ["optimistic acknowledgement followed by live rollback", { sink: "drop", ui: "restore" }, false],
    ["XHR refresh without a write", { source: "xhr", sink: "none", ui: "refresh" }, false],
    ["XHR refresh after a valid write", { source: "xhr", ui: "refresh" }, true],
    ["reset to the pre-edit value after commit", { source: "default", ui: "reset" }, true],
    ["clear after commit", { ui: "clear" }, true],
    ["format on both client and server", { ui: "format" }, null],
    ["mask restores the same formatted number", { edits: [editDigits], ui: "mask" }, null],
    ["separate button ignores toggle", { edits: [optIn], sink: "drop" }, false],
    ["separate button saves toggle", { edits: [optIn] }, true],
    ["separate button loses only select", { edits: [editName, editShift], sink: "partial" }, false],
    ["separate button saves both fields", { edits: [editName, editShift] }, true],
    ["typing acknowledged without an autosave", { auto: "input", sink: "none" }, false],
    ["typing saved to a local override", { auto: "input", sink: "local" }, true],
    ["lost select autosave", { edits: [editShift], auto: true, sink: "drop" }, false],
    ["valid select autosave", { edits: [editShift], auto: true }, true],
    ["slow template reader sees loss", { slow: true, source: "template", sink: "drop", empty200: true }, false],
    ["slow template reader sees delayed success", { slow: true, source: "template", delay: 3500 }, true],
  ],
};

const engines = process.argv.includes("--chromium") ? [ChromiumEngine] : [LightEngine];
// The parallel persistence suite starts with LightEngine. Stagger the
// browser work so three Chromium instances don't compete for the last read.
if (process.env.EMET_TEST_ALL && process.env.EMET_CHROME && findChromium(process.env.EMET_CHROME) &&
    !engines.includes(ChromiumEngine)) engines.unshift(ChromiumEngine);
for (const Engine of engines) {
  test(Engine.name + " save patterns", { concurrency: 2 }, async t => {
    await Promise.all(Object.entries(groups).map(([group, cases]) => t.test(group, async suite => {
      const engine = new Engine();
      try {
        await engine.start?.();
        for (const [name, options, expected] of cases) {
          await suite.test(name, () => exercise(engine, options, expected));
        }
      } finally {
        await engine.close();
      }
    })));
  });
}

// Use a fixed read result to distinguish the timeout signal from ordinary
// skips even when a heavily loaded real browser cannot finish its first GET.
test("only an observed mismatch can be a suspected loss", async () => {
  const { verifySave } = require("../src/persistence");
  const url = "https://example.test/profile";
  for (const required of [false, true]) {
    for (const outcome of ["old", "new", "timeout"]) {
      const engine = {
        pageInfo: () => ({ url, method: "GET" }),
        peek: () => outcome === "timeout" ? { ok: false, error: "read timed out" } :
          { url, ok: true, status: 200, map: outcome },
      };
      const result = { status: "ok", verified: true };
      await verifySave(new Session(engine), {
        action: "click", timeout_ms: 800, persist: { required, text: "new" },
      }, result, { before: { url }, requests: [] });
      const step = compactStep(result);
      const suspect = outcome === "old";
      assert.equal(step.suspected_loss, suspect ? true : undefined);
      assert.equal(step.persisted, outcome === "new" ? true : null);
      assert.equal(step.code, required && outcome !== "new" ? "persistence_unverified" : undefined);
      if (suspect) {
        assert.equal(step.verified, false);
        assert.match(step.persistence_note, /possible lost save/i);
        assert.deepEqual(result.action_outcome, { status: "ok", verified: true });
      }
    }
  }
});
