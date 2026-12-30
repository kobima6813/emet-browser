#!/usr/bin/env node
"use strict";

// Silent-failure demo for emet-browser.
// Starts a tiny local HTTP server with 3 traps that look successful to an agent,
// runs emet-browser against each one, and prints what emet-browser reported.
// Zero dependencies beyond Node.js and emet-browser itself.
//
// Usage (from a checkout):  node examples/silent-failure-demo.js
// Options: --engine auto|light|chromium   (default: auto)

const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

// ---------- locate emet-browser ----------
function findEmet() {
  const candidates = [];
  if (process.env.EMET_BIN) candidates.push(process.env.EMET_BIN);
  try {
    const pkg = require.resolve("emet-browser/package.json", { paths: [__dirname, process.cwd()] });
    candidates.push(path.join(path.dirname(pkg), "bin", "emet"));
  } catch {}
  candidates.push(
    path.join(__dirname, "..", "bin", "emet"),            // inside the emet-browser package
    path.join(__dirname, "..", "emet-browser", "bin", "emet"), // launch folder layout
    path.join(process.cwd(), "bin", "emet"),
    path.join(process.cwd(), "node_modules", "emet-browser", "bin", "emet")
  );
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

// ---------- tiny trap server ----------
const page = (title, body) =>
  '<!doctype html><html><head><meta charset="utf-8"><title>' + title + "</title></head><body>" + body + "</body></html>";

const PAGES = {
  "/dead": page(
    "Account",
    '<h1>Account</h1>' +
      '<button id="d" type="button" onclick="">Sync profile</button>' +
      "<p>Profile last synced: never</p>"
  ),
  "/form": page(
    "Sign up",
    '<h1>Sign up</h1><form id="f" onsubmit="event.preventDefault();var v=document.getElementById(\'e\').value;' +
      "var m=document.getElementById('m');if(!/^[^@]+@[^@]+\\.[^@]+$/.test(v)){m.textContent='Error: invalid email address';}" +
      "else{m.textContent='Welcome';}\">" +
      '<label for="e">Email address</label><input id="e" name="email">' +
      '<button type="submit">Create account</button></form><p id="m"></p>'
  ),
  "/save": page(
    "Settings",
    '<h1>Settings</h1><form id="f"><label for="n">Display name</label><input id="n" name="name" value="kobi">' +
      '<button type="submit">Save</button></form><p id="m"></p>' +
      '<script>document.getElementById("f").addEventListener("submit",function(ev){ev.preventDefault();' +
      'fetch("/api/save",{method:"POST",headers:{"Content-Type":"application/json"},' +
      'body:JSON.stringify({name:document.getElementById("n").value})})' +
      '.then(function(){document.getElementById("m").textContent="Saved!";});});</script>'
  ),
};

function startServer() {
  const server = http.createServer((req, res) => {
    const u = req.url.split("?")[0];
    if (PAGES[u]) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(PAGES[u]);
    }
    if (u === "/api/save") {
      req.on("data", () => {});
      req.on("end", () => {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end('{"error":"internal"}');
      });
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

// ---------- terminal styling ----------
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (color ? "\x1b[" + code + "m" + s + "\x1b[0m" : s);
const bold = (s) => c("1", s);
const dim = (s) => c("2", s);
const red = (s) => c("31", s);
const green = (s) => c("32", s);
const yellow = (s) => c("33", s);
const cyan = (s) => c("36", s);

// ---------- cases ----------
function cases(base) {
  return [
    {
      name: "Dead button",
      trap: 'Button "Sync profile" has an empty onclick handler. Nothing happens.',
      looks: "The click is dispatched without any browser error.",
      scenario: { url: base + "/dead", steps: [{ click: "role=button[name=Sync profile]" }] },
      expect: { status: "no_effect", code: "no_observable_effect" },
    },
    {
      name: "Form rejected by validation",
      trap: 'Email "not-an-email" is submitted. The page shows "Error: invalid email address".',
      looks: "The submit click itself succeeds; the rejection is only text on the page.",
      scenario: {
        url: base + "/form",
        steps: [
          { fill: { target: "label=Email address", value: "not-an-email" } },
          { click: "role=button[name=Create account]" },
        ],
      },
      expect: { status: "failed", code: "page_reported_error" },
    },
    {
      name: "Fake save (HTTP 500)",
      trap: 'Clicking "Save" sends POST /api/save, the backend returns HTTP 500, the UI still says "Saved!".',
      looks: 'The page shows "Saved!" even though nothing was stored.',
      scenario: { url: base + "/save", steps: [{ click: "role=button[name=Save]" }] },
      expect: { status: "failed", code: "request_failed" },
    },
  ];
}

// Async spawn: the trap server lives in this process, so the event loop must stay free.
function runEmet(emetBin, scenarioFile, engine) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [emetBin, "run", scenarioFile, "--diff", "--persist-check", "--engine", engine], {
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 120000);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ exit: null, json: null, stderr, error });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      let json = null;
      try {
        json = JSON.parse(stdout);
      } catch {}
      resolve({ exit: code, json, stderr, error: null });
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  let engine = "auto";
  const ei = args.indexOf("--engine");
  if (ei !== -1 && args[ei + 1]) engine = args[ei + 1];
  if (!["auto", "light", "chromium"].includes(engine)) {
    console.error("--engine must be auto, light or chromium");
    process.exit(2);
  }

  const emetBin = findEmet();
  if (!emetBin) {
    console.error("Could not find emet-browser. Run this from the emet-browser checkout, install emet-browser, or set EMET_BIN.");
    process.exit(2);
  }

  const server = await startServer();
  const base = "http://127.0.0.1:" + server.address().port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "emet-silent-demo-"));
  const results = [];

  console.log("");
  console.log(bold("  emet-browser: silent-failure demo"));
  console.log(dim("  3 traps on a local server. Each one looks like a successful click."));
  console.log(dim("  engine: " + engine + "   command: emet run <scenario> --diff --persist-check"));
  console.log("");

  try {
    const list = cases(base);
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const file = path.join(tmp, "case" + (i + 1) + ".json");
      fs.writeFileSync(file, JSON.stringify(t.scenario));
      const run = await runEmet(emetBin, file, engine);
      const j = run.json;
      const f = j && j.failure ? j.failure : null;
      const lastStep = j && j.steps ? j.steps[j.steps.length - 1] : null;
      const status = f ? f.status : lastStep ? lastStep.status : "error";
      const code = f ? f.code : lastStep ? lastStep.code : undefined;
      const message = f ? f.message : run.error ? String(run.error.message) : (run.stderr || "").trim().split("\n")[0];
      const caught =
        !!j && j.success === false && status === t.expect.status && (code === undefined || code === t.expect.code) &&
        (status === "no_effect" || code === t.expect.code);
      const verdict = status === "no_effect" ? "no_effect" : code || status;
      results.push({ ...t, status, code, verdict, message, caught, exit: run.exit, engine: j && j.engine ? j.engine.used : "?" });

      console.log(bold("  " + (i + 1) + ". " + t.name));
      console.log("     " + dim("Trap:  ") + t.trap);
      console.log("     " + dim("Looks: ") + t.looks);
      if (caught) {
        console.log("     " + dim("emet:  ") + red(bold(verdict)) + (message ? "  " + dim("(" + message + ")") : "") + "  " + green("CAUGHT"));
      } else {
        console.log("     " + dim("emet:  ") + yellow(String(verdict)) + (message ? "  " + dim("(" + message + ")") : "") + "  " + yellow("NOT CAUGHT"));
      }
      console.log("");
    }
  } finally {
    server.close();
    server.closeAllConnections && server.closeAllConnections();
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const line = "  " + "-".repeat(74);
  console.log(line);
  console.log(bold("  Summary"));
  console.log("  " + pad("Case", 32) + pad("emet-browser reported", 26) + "Result");
  for (const r of results) {
    console.log(
      "  " + pad(r.name, 32) + pad(r.verdict, 26) + (r.caught ? green("caught") : yellow("missed"))
    );
  }
  const n = results.filter((r) => r.caught).length;
  console.log(line);
  console.log(
    "  " + (n === results.length ? green(bold(n + "/" + results.length + " silent failures caught")) : yellow(bold(n + "/" + results.length + " silent failures caught")))
  );
  console.log("");
  process.exitCode = n === results.length ? 0 : 1;
}

function pad(s, n) {
  s = String(s);
  return s.length >= n ? s + " " : s + " ".repeat(n - s.length);
}

main().catch((e) => {
  console.error(e);
  process.exit(3);
});
