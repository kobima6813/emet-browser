"use strict";

// Compare the entire checkout with the reviewed release inventory. A renamed
// file, an extra directory or new code embedded in a listed file all fail.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const inventory = "scripts/release.sha256";
const entries = new Map();
const expectedDirs = new Set(["scripts"]);

function load() {
  const file = path.join(root, inventory);
  assert.ok(fs.lstatSync(file).isFile(), "Inventory must be a regular file");
  const lines = fs.readFileSync(file, "utf8").trimEnd().split(/\r?\n/);
  for (const line of lines) {
    const match = /^([a-f0-9]{64}) (npm|repo) ([a-zA-Z0-9_.\/-]+)$/.exec(line);
    assert.ok(match, "Invalid release inventory record");
    const [, hash, target, name] = match;
    assert.ok(!entries.has(name) && name !== inventory && !name.includes("..") &&
      !name.startsWith("/") && path.posix.normalize(name) === name, "Invalid inventory path " + name);
    entries.set(name, { hash, target });
    for (let dir = path.posix.dirname(name); dir !== "."; dir = path.posix.dirname(dir)) expectedDirs.add(dir);
  }
}

function visit(dir, seen) {
  for (const item of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if ((!dir && item.name === ".git") || item.name === "node_modules") continue;
    const name = path.posix.join(dir, item.name);
    if (item.isDirectory()) {
      assert.ok(expectedDirs.has(name), "Unreviewed directory " + name);
      visit(name, seen);
      continue;
    }
    assert.ok(item.isFile(), "Refusing symlink or special entry " + name);
    if (name === inventory) continue;
    const expected = entries.get(name);
    assert.ok(expected, "Unreviewed file " + name);
    const hash = createHash("sha256").update(fs.readFileSync(path.join(root, name))).digest("hex");
    assert.equal(hash, expected.hash, "Review changes to " + name + " before releasing");
    seen.add(name);
  }
}

function main() {
  load();
  const seen = new Set();
  visit("", seen);
  for (const name of entries.keys()) assert.ok(seen.has(name), "Missing file " + name);
  const args = ["pack", "--dry-run", "--json", "--ignore-scripts"];
  const npm = process.env.npm_execpath;
  const command = npm ? process.execPath : "npm";
  const output = execFileSync(command, npm ? [npm, ...args] : args, {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
  });
  const [pack] = JSON.parse(output);
  assert.equal(pack.name, "emet-browser");
  assert.equal(pack.version, require("../package.json").version);
  assert.equal(require("../package.json").license, "Apache-2.0");
  const expected = [...entries].filter(([, item]) => item.target === "npm").map(([name]) => name).sort();
  assert.deepEqual(pack.files.map(file => file.path).sort(), expected, "Unexpected npm contents");
  for (const bin of Object.values(require("../package.json").bin)) {
    assert.ok(expected.includes(bin), "Missing CLI " + bin);
  }
  console.log("Public check passed for " + (seen.size + 1) + " repository files and " + expected.length + " npm files.");
}
main();
