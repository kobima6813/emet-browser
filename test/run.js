"use strict";
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// The test runner starts each suite in a new process. The engines modify
// DOM prototypes, and the CLI tests should never touch real client settings.
const core = ["cloud", "compat", "cookies", "actions", "workflow", "mcp", "mcp-cloud", "setup", "persistence", "save-patterns", "save-verification"];
const all = process.argv.includes("--all");
const files = all
  ? fs.readdirSync(__dirname).filter(f => f.endsWith(".test.js")).sort()
  : core.map(name => name + ".test.js");
const parent = fs.existsSync(os.tmpdir()) ? os.tmpdir() : __dirname;
const tmp = fs.mkdtempSync(path.join(parent, "emet-tests-"));
try {
  const result = spawnSync(process.execPath, [
    "--experimental-vm-modules", "--no-warnings", "--test", "--test-concurrency=3", "--test-timeout=90000",
    ...files.map(f => path.join(__dirname, f)),
  ], {
    stdio: "inherit",
    env: { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, HOME: tmp, USERPROFILE: tmp,
      EMET_WORKFLOWS: path.join(tmp, "workflows"), EMET_CLOUD_CREDENTIALS: path.join(tmp, "cloud.json"),
      EMET_CLOUD_URL: "", EMET_CLOUD_API_KEY: "", EMET_CLOUD_MCP: "", EMET_TEST_ALL: all ? "1" : "" },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
