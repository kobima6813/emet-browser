"use strict";
// Each case gets its own origin and server-side state. Count every mutation,
// including requests to unexpected paths, so a reader cannot resubmit a form.
const assert = require("node:assert/strict");
const { once } = require("node:events");
const http = require("node:http");
const test = require("node:test");
const { Session, LightEngine, ChromiumEngine } = require("../src");
const { findChromium } = require("../src/chromium/find");

const oldName = "Grey Oak";
const newName = "River Stone";
const input = value => `<label>Name <input id="entry" name="entry" value="${value}"></label>`;
const button = { click: "button" };

async function exercise(engine, { path, render, write, action = button, expected, staged, field = "#entry", extra = [] }) {
  const writes = [];
  let visits = 0, payload;
  const server = http.createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    const html = body => res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html>" + body);
    const json = value => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.method !== "GET") {
      writes.push(req.method + " " + req.url);
      let body = "";
      for await (const part of req) body += part;
      const form = req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")
        ? new URLSearchParams(body) : null;
      payload = form ? form.get("entry") : body;
      return write(res, payload, html, form);
    }
    if (req.url.split("?")[0] === path.split("?")[0]) visits++;
    return render(req.url, html, json) || res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const session = new Session(engine);
    const origin = "http://127.0.0.1:" + server.address().port;
    for (const step of [{ goto: origin + path }, { fill: { target: field, value: newName } }, ...extra]) {
      const rec = await session.step(step);
      assert.equal(rec.status, "ok", JSON.stringify(rec));
      assert.equal(rec.persistence, undefined);
    }
    assert.equal(visits, 1);
    assert.equal(writes.length, 0);
    const result = await session.step(action);
    assert.equal(writes.length, staged ? 0 : 1, JSON.stringify(writes));
    if (!staged) assert.equal(payload, newName);
    assert.equal(result.status, expected === false ? "failed" : "ok", JSON.stringify(result));
    assert.equal(result.persistence?.persisted, expected, JSON.stringify(result));
    if (expected === false) {
      assert.equal(result.reason.code, "write_not_persisted");
      assert.equal(result.action_outcome.status, "ok");
      assert.ok(visits >= 3, "a loss needs repeated fresh GETs");
      assert.doesNotMatch(JSON.stringify(result.persistence.missing), /River Stone/);
    }
    if (action.persist === false) assert.equal(result.persistence, undefined);
    return { request: writes[0], visits, live: await session.observe() };
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

async function profile(engine, { direct, lost, summary, marker, create, defaults, off }) {
  const path = create ? "/profiles/new" : "/profile/61";
  const target = direct === true ? path : create ? "/profiles/create" : "/profiles/change";
  const destination = direct ? target : summary ? "/summary" : marker ? path + "?saved=1" : path;
  let name = oldName, share = false;
  const form = () => `<title>Profile</title><form action="${target}" method="post" id="profile">
    ${input(create ? "" : name)}
    ${defaults ? '<label><input type="checkbox" name="share" id="share">Share</label>' : ""}<button>${create ? "Save and add another" : "Save profile"}</button></form>`;
  const { request, visits, live } = await exercise(engine, {
    path,
    action: direct ? { submit: "#profile" } : { ...button, ...(off && { persist: false }) },
    expected: off ? undefined : summary || create ? null : !lost,
    extra: defaults ? [{ check: "#share" }] : [],
    render(url, html) {
      if (url === "/summary") return html("<h1>Changes saved</h1>" + name);
      if (url === path || url === destination) return html(form());
    },
    write(res, value, html, fields) {
      if (!lost) {
        name = value;
        share = fields.has("share");
      }
      if (direct) return html(form());
      return res.writeHead(303, { location: destination }).end();
    },
  });
  assert.equal(request, "POST " + target);
  assert.equal(name, lost ? oldName : newName);
  assert.equal(share, Boolean(defaults));
  const url = new URL(live.url);
  assert.equal(url.pathname + url.search, destination);
  assert.equal((await engine.pageInfo()).method, direct ? "POST" : "GET");
  if (create) assert.equal((await engine.call("persistenceFields"))[0].value, "");
  else assert.ok(live.map.includes(name), live.map);
  if (lost && !off) assert.ok(visits >= (direct ? 3 : 4), "the redirect is part of the action");
  if (off) assert.equal(visits, 2, "only the original page and redirect");
  if (summary) assert.equal(visits, 1, "a different destination is not the original editor");
}

async function add(engine, { table, empty, lost, format, paged, elsewhere, off, staged, slice }) {
  const items = empty ? [] : ["Willow", "Pine"];
  const initial = items.length;
  const rows = () => paged || elsewhere ? items.slice(0, initial) : items;
  const page = () => `<title>Reading list</title>
    <form id="add">${input("")}<button>Add book</button></form>
    ${table ? `<table><thead><tr><th>Name</th></tr></thead><tbody id="books">${rows().map(title =>
      "<tr><td>" + title + "</td></tr>").join("")}</tbody></table>` : '<ul id="books"></ul>'}
    ${paged ? '<a rel="next" href="/items?page=2">Next</a>' : ""}
    <script>
      const books = document.getElementById("books");
      const field = document.getElementById("entry");
      function append(title) {
        const row = document.createElement("${table ? "tr" : "li"}");
        ${table ? "row.insertCell()" : "row"}.textContent = title;
        books.appendChild(row);
      }
      ${table ? "" : 'fetch("/api/items").then(r => r.json()).then(titles => titles' +
        (slice === "named" ? ".books" : "") + (slice ? ".slice(0,2)" : "") + '.forEach(append));'}
      document.getElementById("add").onsubmit = async event => {
        event.preventDefault();
        const title = field.value;
        append(title);
        field.value = "";
        ${staged ? "" : 'await fetch("/api/items", { method: "POST", body: title });'}
        ${elsewhere ? 'location.href = "/shelf";' : ""}
      };
    </script>`;
  const { request, visits, live } = await exercise(engine, {
    path: "/items", staged,
    action: off ? { ...button, persist: false } : button,
    expected: off ? undefined : format || paged || elsewhere || staged || slice ? null : !lost,
    render(url, html, json) {
      if (url === "/items") return html(page());
      if (url === "/api/items") return json(slice === "named" ? { books: rows() } : rows());
      if (url === "/shelf" || url === "/items?page=2") return html("<h1>New books</h1>" + items.at(-1));
    },
    write(res, title) {
      if (!lost) items.push(format ? title.split(" ").reverse().join(", ") : title);
      return res.writeHead(204).end();
    },
  });
  assert.equal(request, staged ? undefined : "POST /api/items");
  assert.equal(items.length, initial + (lost || staged ? 0 : 1));
  if (!lost && !staged) assert.equal(items.at(-1), format ? "Stone, River" : newName);
  assert.ok(live.map.includes(newName), live.map);
  if (elsewhere) assert.match(live.url, /\/shelf$/);
  else assert.equal((await engine.call("persistenceFields"))[0].value, "");
  if (off || staged) assert.equal(visits, 1);
}

async function note(engine, { path, target, attribute, load, wrong, separate, repeated }) {
  const notes = { 61: oldName, 62: "Juniper" };
  let account;
  const { request, live } = await exercise(engine, {
    path, expected: separate ? null : !wrong, field: repeated ? '[data-note-id="61"] input' : "#entry",
    render(url, html, json) {
      if (url === "/api/notes/61") return json({ id: 61, category: "Archive" });
      if (url === path) return html(`<title>Notes</title>
        <form id="editor" ${attribute ? 'data-record-id="61"' : ""}>
          ${repeated ? '<table>' + [61,62].map(id => '<tr data-note-id="' + id + '"><td>' +
            '<input aria-label="Title" name="entry" value="' + notes[id] + '"></td></tr>').join("") + '</table>' :
            input(notes[61])}<button type="button">Update</button>
        </form><output></output>
        <script>
          const notice = document.querySelector("output");
          ${load ? 'fetch("/api/notes/61").then(r => r.json()).then(n => notice.textContent = n.category);' : ""}
          document.querySelector("button").onclick = async () => {
            await fetch("${target}", { method: "PATCH", body: document.querySelector("input").value });
            notice.textContent = "Changes saved";
          };
        </script>`);
    },
    write(res, value) {
      if (separate) account = value;
      else notes[wrong ? 62 : 61] = value;
      return res.writeHead(204).end();
    },
  });
  assert.equal(request, "PATCH " + target);
  assert.equal(notes[61], wrong || separate ? oldName : newName);
  if (wrong) assert.equal(notes[62], newName);
  if (separate) assert.equal(account, newName);
  assert.ok(live.map.includes(newName), live.map);
}

const cases = [
  ["POST redirects to unchanged profile", profile, { lost: true }],
  ["POST redirects to saved profile", profile, {}],
  ["return with saved flag but old profile", profile, { marker: true, lost: true }],
  ["return with saved flag and new profile", profile, { marker: true }],
  ["create form resets for another profile", profile, { create: true }],
  ["create form resets checkbox and title", profile, { create: true, defaults: true }],
  ["POST redirects to receipt", profile, { summary: true }],
  ["direct POST response with old value", profile, { direct: true, lost: true }],
  ["direct POST response with new value", profile, { direct: true }],
  ["direct POST renders old editor at form action", profile, { direct: "other", lost: true }],
  ["direct POST renders saved editor at form action", profile, { direct: "other" }],
  ["disabled verification after redirect", profile, { lost: true, off: true }],
  ["list loses an appended book", add, { lost: true }],
  ["list keeps an appended book", add, {}],
  ["first item lost from empty list", add, { empty: true, lost: true }],
  ["first item saved to empty list", add, { empty: true }],
  ["server-rendered table loses new row", add, { table: true, lost: true }],
  ["server-rendered table keeps new row", add, { table: true }],
  ["next page contains new row", add, { table: true, paged: true }],
  ["client displays only the first two results", add, { slice: true }],
  ["named JSON array contains a hidden third item", add, { slice: "named" }],
  ["staging a draft does not assert a commit", add, { staged: true }],
  ["server reformats the title", add, { format: true }],
  ["another view shows new book", add, { elsewhere: true }],
  ["disabled verification after append", add, { lost: true, off: true }],
  ["path identifies a different note", note, { path: "/notes/61/edit", target: "/api/notes/62", wrong: true }],
  ["series id identifies another note", note, { path: "/notes/n-61", target: "/api/notes/n-62", wrong: true }],
  ["series id identifies saved note", note, { path: "/notes/n-61", target: "/api/notes/n-61" }],
  ["same route in a separate parent scope", note, { path: "/teams/1/notes/61", target: "/api/teams/2/notes/62", separate: true }],
  ["different id aliases the displayed note", note, { path: "/notes/61/edit", target: "/api/notes/62" }],
  ["command updates displayed note", note, { path: "/notes/61/edit", target: "/actions/amend/61" }],
  ["query identifies a different note", note, { path: "/notes?id=61", target: "/api/notes?id=62", wrong: true }],
  ["query identifies same note", note, { path: "/notes?id=61", target: "/api/notes?id=61" }],
  ["form identifies a different note", note, { path: "/editor", attribute: true, target: "/api/records/62", wrong: true }],
  ["form identifies same note", note, { path: "/editor", attribute: true, target: "/api/records/61" }],
  ["the edited row is unchanged and its neighbor has the new value", note,
    { path: "/editor", repeated: true, target: "/api/notes/62", wrong: true }],
  ["the edited row has the new value", note, { path: "/editor", repeated: true, target: "/api/notes/61" }],
  ["editor reads a different note", note, { path: "/editor", load: true, target: "/api/notes/62", wrong: true }],
  ["editor reads same note", note, { path: "/editor", load: true, target: "/api/notes/61" }],
  ["unrelated account id and fixed default", note, { path: "/notes/61/edit", target: "/api/accounts/62", separate: true }],
];

const engines = process.argv.includes("--chromium") ? [ChromiumEngine] : [LightEngine];
if (process.env.EMET_TEST_ALL && process.env.EMET_CHROME && findChromium(process.env.EMET_CHROME) &&
    !engines.includes(ChromiumEngine)) engines.push(ChromiumEngine);
// Give each family a separate browser lifetime and test timeout. Keep
// individual cases serial so the last read never competes with a sibling.
for (const Engine of engines) {
  for (const [label, fixture] of [["native forms", profile], ["additions", add], ["record identity", note]]) {
    test(Engine.name + " " + label, async t => {
      const engine = new Engine();
      try {
        await engine.start?.();
        for (const [name, run, options] of cases) {
          if (run === fixture) await t.test(name, () => run(engine, options));
        }
      } finally {
        await engine.close();
      }
    });
  }
}
