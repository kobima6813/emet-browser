"use strict";
/* Runs every test: `npm test`. Each part is its own process, so one cannot hide a problem of another. */
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const node = [process.execPath, "--experimental-vm-modules", "--no-warnings"];
const dev = path.join(__dirname, "..", "bench", "dev.js");
const rules = path.join(__dirname, "rules.test.js");
const reactions = path.join(__dirname, "reactions.test.js");
const parts = [
  ["behaviour of the light engine", [path.join(__dirname, "compat.test.js")]],
  ["what a page must not be able to do", [path.join(__dirname, "security.test.js")]],
  ["rules added in 0.2.0, light engine", [rules]],
  ["answers of a page after a click: wordings, structures, markings (light engine)", [reactions]],
  ["scenario suite, light engine (134 scenarios)", [dev, "--engine", "light"]],
];
if (process.argv.includes("--all")) {
  parts.push(["rules added in 0.2.0, full browser engine (needs Chromium)", [rules, "--engine", "chromium"]]);
  parts.push(["rules added in 0.2.0, light engine with layout checks (needs Chromium)", [rules, "--layout"]]);
  parts.push(["answers of a page after a click: wordings (full browser engine)", [reactions, "--engine", "chromium", "--only", "wordings"]]);
  parts.push(["answers of a page after a click: structures (full browser engine)", [reactions, "--engine", "chromium", "--only", "structures"]]);
  parts.push(["answers of a page after a click: markings (full browser engine)", [reactions, "--engine", "chromium", "--only", "marks"]]);
  parts.push(["scenario suite, auto mode, first half (needs Chromium)", [dev, "--engine", "auto", "--skip", "r2-"]]);
  parts.push(["scenario suite, auto mode, second half (needs Chromium)", [dev, "--engine", "auto", "--only", "r2-"]]);
}
// Keep the original --all part numbers stable for existing automation.
const round3 = [
  ["actions", "unplanned sign-in after actions"],
  ["workflow", "regression to a previous form step"],
  ["typing", "search fields replaced during input"],
  ["cookies", "session cookies on redirected requests"],
  ["frames", "frame handoff and replay safety"],
];
for (const [test, name] of round3) parts.push([name, [path.join(__dirname, test + ".test.js")]]);
if (process.argv.includes("--all")) {
  for (const [test, name] of round3) {
    if (test !== "cookies") parts.push([name + " (needs Chromium)", [path.join(__dirname, test + ".test.js"), "--chromium"]]);
  }
}
const round4 = [
  ["maintenance", "maintenance and unavailable pages after an action"],
  ["numeric", "signed values and actual errors in result tables"],
  ["refusals", "unmarked replies in place and after form navigation"],
];
for (const [test, name] of round4) parts.push([name, [path.join(__dirname, test + ".test.js")]]);
if (process.argv.includes("--all")) {
  for (const [test, name] of round4) parts.push([name + " (needs Chromium)", [path.join(__dirname, test + ".test.js"), "--chromium"]]);
}
// --parts 1,2,5 runs only those parts (numbers as printed by --list) and adds them to the record of earlier runs:
// every part can then be run on its own when one command must not take long.
const fs = require("node:fs");
const recordFile = path.join(__dirname, "..", "bench", "results", "tests.json");
if (process.argv.includes("--list")) {
  parts.forEach(([name], i) => process.stdout.write(`${i + 1}. ${name}\n`));
  process.exit(0);
}
const pick = process.argv.includes("--parts") ? process.argv[process.argv.indexOf("--parts") + 1].split(",").map(Number) : null;
let failed = 0;
let record = { ran: new Date().toISOString(), node: process.version, parts: [] };
if (pick) {
  try {
    const earlier = JSON.parse(fs.readFileSync(recordFile, "utf8"));
    if (earlier.version === require("../package.json").version) record = earlier;
  } catch {
    /* no earlier record */
  }
  record.ran = new Date().toISOString();
}
record.version = require("../package.json").version;
for (const [name, argv] of parts.filter((_, i) => !pick || pick.includes(i + 1))) {
  process.stdout.write(`\n=== ${name} ===\n`);
  const r = spawnSync(node[0], [...node.slice(1), ...argv], { stdio: ["ignore", "pipe", "inherit"], timeout: 170000, encoding: "utf8" });
  process.stdout.write(r.stdout || "");
  if (r.status !== 0) failed++;
  const last = String(r.stdout || "").trim().split("\n").filter((l) => /passed|engine=|as expected|unexpected result/.test(l)).pop() || "";
  record.parts = record.parts.filter((p) => p.name !== name);
  record.parts.push({ name, passed: r.status === 0, summary: last.trim() });
}
record.parts.sort((a, b) => parts.findIndex((p) => p[0] === a.name) - parts.findIndex((p) => p[0] === b.name));
try {
  fs.writeFileSync(recordFile, JSON.stringify(record, null, 1));
} catch {
  /* results folder not writable: the console output is the record */
}
process.stdout.write(failed ? `\n${failed} part(s) FAILED\n` : "\nall parts passed\n");
process.exit(failed ? 1 : 0);
