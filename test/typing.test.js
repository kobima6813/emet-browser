"use strict";
// node test/typing.test.js [--chromium]
const http = require("node:http");
const assert = require("node:assert/strict");
const { Session, LightEngine, ChromiumEngine } = require("../src");

const cases = [];
const add = (name, html, script, opts = {}) => cases.push({ name, html, script, ...opts });
const search = '<input id="q" type="search" aria-label="Search">';
const suggest = '<input id="live" role="combobox" aria-autocomplete="list">';
const value = "אמת 📘";
add("blank autocomplete takes focus, one write, Enter on new box", search, `
  q.oninput = () => {
    fetch("/count", {method: "POST"});
    q.outerHTML = '${suggest}';
    const live = document.querySelector("#live");
    live.focus();
    live.onkeydown = e => { if (e.key === "Enter") output.textContent = live.value; };
  };`, { enter: true, writes: 1 });
add("focus alone moves to a second visible editor", search + suggest, `
  q.oninput = () => {
    const live = document.querySelector("#live");
    live.value = q.value;
    q.value = "";
    live.focus();
  };`);
add("replacement on focus before the first character", search, `
  q.onfocus = () => { q.outerHTML = '${suggest}'; document.querySelector("#live").focus(); };`);
add("replacement on a microtask", search, `
  q.oninput = () => Promise.resolve().then(() => {
    q.outerHTML = '${suggest}';
    document.querySelector("#live").focus();
  });`);
add("replacement at every key without explicit focus", search, `
  document.addEventListener("input", e => {
    const clone = e.target.cloneNode();
    clone.value = e.target.value;
    e.target.replaceWith(clone);
  });`, { final: "#q" });
add("append, preserving the prefix and caret", '<input id="q" name="search" value="old">', `
  q.setSelectionRange(3, 3);
  q.oninput = () => {
    q.outerHTML = '${suggest}';
    const live = document.querySelector("#live");
    live.value = q.value;
    live.focus();
    live.setSelectionRange(0, 0);
  };`, { append: "old" });
add("field swap during clear", '<input id="q" name="search" value="remove this">', `
  q.oninput = () => { if (!q.value) { q.outerHTML = '${suggest}'; document.querySelector("#live").focus(); } };`);
add("settled value comes from the late replacement", search, `
  q.onchange = () => setTimeout(() => {
    q.outerHTML = '${suggest}';
    document.querySelector("#live").value = q.value;
  }, 5);`);
add("reject a late empty replacement", search, `
  q.onchange = () => setTimeout(() => { q.outerHTML = '${suggest}'; }, 5);`, { reject: true });
add("ignore two ambiguous replacements", search, `
  q.oninput = () => { q.outerHTML = '<input type="search" id="live"><input type="search" id="other">'; };`, { reject: true });
add("no guessing an unrelated preexisting search", search + '<input id="live" type="search">', `
  q.oninput = () => q.remove();`, { reject: true });
add("focus stolen by unrelated input", search + '<input id="live" name="address">', `
  q.oninput = () => document.querySelector("#live").focus();`, { reject: true });
add("never transfer password characters", '<input id="q" type="password">' + suggest, `
  q.oninput = () => { q.remove(); document.querySelector("#live").focus(); };`, { reject: true });
add("new field refuses text", search, `
  q.oninput = () => {
    q.outerHTML = '${suggest}';
    const live = document.querySelector("#live");
    live.oninput = () => { live.value = ""; };
    live.focus();
  };`, { reject: true });
add("transferred prefix alone is insufficient", search, `
  q.oninput = () => {
    q.outerHTML = '${suggest}';
    const live = document.querySelector("#live");
    live.value = q.value;
    live.maxLength = 1;
    live.focus();
  };`, { reject: true, actual: value[0] });
add("ordinary rejected value stays rejected", search, 'q.oninput = () => { q.value = ""; };', { reject: true, final: "#q" });
const mountEmpty = `q.oninput = () => { q.outerHTML = '${suggest}'; document.querySelector("#live").focus(); };`;
add("single character mounts an empty autocomplete", search, mountEmpty, { value: "א" });
add("long paste mounts an empty autocomplete", search, mountEmpty, { value: "search ".repeat(20).trim() });
add("the last key mounts an empty autocomplete", search, `
  q.oninput = () => {
    if (q.value.length === 4) { q.outerHTML = '${suggest}'; document.querySelector("#live").focus(); }
  };`, { value: "abcd" });
add("never reinsert after a write by the last key", search, `
  q.oninput = () => {
    fetch("/count", { method: "POST" });
    q.outerHTML = '${suggest}';
    document.querySelector("#live").focus();
  };`, { value: "a", writes: 1, reject: true });
add("generic editor with stable id and name", '<input id="item" name="title">', `
  q.oninput = () => { q.outerHTML = '<input id="item" name="title">'; };`, { target: "#item", final: "#item" });
add("deferred first-input mount", search, `
  q.oninput = () => setTimeout(() => {
    q.outerHTML = '${suggest}';
    document.querySelector("#live").focus();
  }, 12);`);
add("a shorter timer fires before the first-input mount", search, `
  q.oninput = () => {
    q.oninput = null;
    setTimeout(() => { output.textContent = "Ready"; }, 1);
    setTimeout(() => {
      q.outerHTML = '${suggest}';
      document.querySelector("#live").focus();
    }, 20);
  };`);
add("unrelated prefilled search is not erased", search + '<input id="live" type="search" value="unchanged">', `
  q.onfocus = () => document.querySelector("#live").focus();`, { reject: true, actual: "unchanged" });
add("a hidden replacement cannot confirm typing", search, `
  q.oninput = () => {
    q.outerHTML = '<input type="search" style="display:none" id="live">';
  };`, { reject: true, hidden: true });
add("transferred editor rejects a partial result", search, `
  q.oninput = () => {
    q.outerHTML = '${suggest}';
    const live = document.querySelector("#live");
    live.value = q.value;
    live.focus();
    live.oninput = () => { live.value = live.value.slice(0, 1); };
  };`, { reject: true, actual: value[0] });

// Exercise the real Chromium command builder without needing a browser for the light test suite.
// This checks the protocol calls only. --chromium runs all the fixtures in an actual browser.
async function checkInputCommands(deferred) {
  const { JSDOM } = require("jsdom");
  const { install } = require("../src/inpage/agent");
  const dom = new JSDOM(search);
  const api = install(dom.window);
  const doc = dom.window.document;
  const engine = new ChromiumEngine();
  const presses = [];
  let changes = 0;
  doc.addEventListener("change", () => { changes++; });
  engine.call = (name, ...args) => api[name](...args);
  const mount = () => {
    doc.querySelector("#q").outerHTML = suggest;
    doc.querySelector("#live").focus();
  };
  // A timer can be due in Chromium while its callback is still queued. Model the
  // callback running on the next poll, independently of the test machine's clock.
  let queued = false;
  engine._rec = async () => {
    if (queued) { queued = false; mount(); }
    else if (deferred && doc.activeElement.value === "a") { queued = true; return 0; }
    return -1;
  };
  engine.send = async (method, params) => {
    assert.equal(method, "Input.dispatchKeyEvent");
    if (params.type !== "keyDown") return;
    const el = doc.activeElement;
    presses.push([el.id, params.key]);
    el.value += params.text;
    if (el.id === "q" && !deferred) mount();
  };
  try {
    const ref = api.resolve("#q").ref;
    const result = await engine.perform("type", ref, { text: "a b" });
    assert.deepEqual(presses, [["q", "a"], ["live", " "], ["live", "b"]]);
    assert.equal(changes, 1);
    assert.equal(result.after, "a b");
    assert.equal(api.typingTarget(ref, true).state.value, "a b");
    console.log("ok   Chromium input commands (simulated transport, " + (deferred ? "queued" : "immediate") + " mount)");
  } finally {
    dom.window.close();
  }
}

let writes = 0;
const server = http.createServer((req, res) => {
  if (req.method === "POST") {
    writes++;
    return res.writeHead(204).end();
  }
  const tc = cases[Number(req.url.slice(1))];
  if (!tc) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(
    `<!doctype html><title>Find</title><body>${tc.html}<output id="out"></output><script>
    const q = document.querySelector("input"), output = document.querySelector("#out");
    ${tc.script}</script></body>`);
});
server.listen(0, "127.0.0.1", async () => {
  const engine = process.argv.includes("--chromium") ? new ChromiumEngine() : new LightEngine();
  let passed = 0;
  try {
    if (engine.kind === "light") {
      await checkInputCommands(false);
      await checkInputCommands(true);
    }
    if (engine.start) await engine.start();
    for (const [index, tc] of cases.entries()) {
      // Independent fixtures share an engine and POST counter endpoint. Start
      // each with its own submission history, matching the per-case counter.
      const session = new Session(engine);
      writes = 0;
      try {
        const nav = await session.step({ goto: `http://127.0.0.1:${server.address().port}/${index}` });
        assert.equal(nav.status, "ok", JSON.stringify(nav));
        const query = tc.value || value;
        const result = await session.step({ action: tc.append ? "type" : "fill", target: tc.target || "#q", value: query });
        assert.equal(result.status, tc.reject ? "failed" : "ok", JSON.stringify(result));
        if (tc.reject) assert.equal(result.reason.code, "value_rejected", JSON.stringify(result));
        else {
          assert.equal(result.effect.value, (tc.append || "") + query);
          assert.ok(result.effect.input_ref, "missing reference to live input");
        }
        const live = await engine.call("resolve", tc.final || "#live", { allowHidden: tc.hidden });
        assert.ok(live.ok, JSON.stringify(live));
        assert.equal(await engine.call("rawValue", live.ref), tc.reject ? tc.actual || "" : (tc.append || "") + query);
        if (tc.enter) {
          const submitted = await session.step({ press: "Enter" });
          assert.equal(submitted.status, "ok", JSON.stringify(submitted));
          assert.equal((await session.extract({ out: "#out" })).out.value, value);
        }
        assert.equal(writes, tc.writes || 0);
        passed++;
        console.log("ok  ", tc.name);
      } catch (e) {
        console.error("FAIL", tc.name, e.message);
        process.exitCode = 1;
      }
    }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    await engine.close();
    server.close();
    console.log(`typing (${engine.kind}): ${passed}/${cases.length} passed`);
  }
});
