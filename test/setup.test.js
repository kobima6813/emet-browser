"use strict";
// All launches use a temporary home and client-specific directories.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const toml = require("smol-toml");

const home = fs.mkdtempSync(path.join(fs.existsSync(os.tmpdir()) ? os.tmpdir() : __dirname, "emet setup "));
const config = path.join(home, "config");
const env = {
  ...process.env, HOME: home, USERPROFILE: home, APPDATA: config, XDG_CONFIG_HOME: config,
  CODEX_HOME: path.join(home, "codex"), CLAUDE_CONFIG_DIR: home,
};
const cli = path.resolve(__dirname, "../bin/emet");
const expected = { command: process.execPath, args: [cli, "mcp"] };
const clients = {
  claude: path.join(home, ".claude.json"),
  "claude-desktop": path.join(process.platform === "darwin" ? path.join(home, "Library", "Application Support") : config,
    "Claude", "claude_desktop_config.json"),
  cursor: path.join(home, ".cursor", "mcp.json"),
  windsurf: path.join(config, "devin", "mcp_config.json"),
  codex: path.join(env.CODEX_HOME, "config.toml"),
};

function run(args, status = 0) {
  const r = spawnSync(process.execPath, [cli, "setup", ...args], { encoding: "utf8", cwd: home, env, timeout: 10000 });
  assert.equal(r.status, status, args.join(" ") + " " + (r.error || r.stderr));
  assert.doesNotMatch(r.stdout + r.stderr, /PRIVATE_SETTING/);
  return r;
}

function verify(client, text) {
  const entry = client === "codex" ? toml.parse(text).mcp_servers.emet : JSON.parse(text).mcpServers.emet;
  assert.deepEqual({ ...entry }, expected);
}

const read = file => fs.readFileSync(file, "utf8");
function seed(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

try {
  assert.match(run(["--help"]).stdout, /--write/);
  for (const [name, file] of Object.entries(clients)) {
    const preview = run([name]);
    assert.ok(preview.stderr.includes(file));
    verify(name, preview.stdout);
  }
  verify("generic", run(["generic"]).stdout);
  const all = run(["all"]);
  assert.match(all.stderr, /--write/);
  for (const file of Object.values(clients)) assert.ok(all.stdout.includes(file));
  for (const args of [["unknown", "--write"], ["generic", "--write"], ["--write"],
    ["all", "--config", "file", "--write"], ["cursor", "--write=true"], ["claude", "--config", "--write"]]) {
    run(args, 2);
  }
  assert.deepEqual(fs.readdirSync(home), []);

  const original = '{"projects":{"local":{"mcpServers":{"a":{}}}},"id":9007199254740993,' +
    '"mcp\\u0053ervers":{"other":{"command":"PRIVATE_SETTING"}}}\n';
  const settings = '# PRIVATE_SETTING\nmodel = "local"\n[mcp_servers.other]\ncommand = "other"';
  seed(clients.claude, original);
  seed(clients.codex, settings);
  seed(clients.windsurf, '{"mcpServers":{"emet":{"command":"other"}}}');
  assert.match(run(["all", "--write"], 2).stderr, /already exists/);
  assert.equal(read(clients.claude), original);
  assert.equal(fs.existsSync(clients.cursor), false);
  fs.unlinkSync(clients.windsurf);
  const write = run(["all", "--write"]);
  for (const [name, file] of Object.entries(clients)) {
    verify(name, read(file));
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o077, 0);
  }
  const backups = write.stdout.split(/\r?\n/).filter(line => line.startsWith("Backup: ")).map(line => read(line.slice(8)));
  assert.deepEqual(backups, [original, settings]);
  assert.ok(read(clients.codex).startsWith(settings));
  assert.ok(read(clients.claude).includes('"id":9007199254740993'));
  const merged = JSON.parse(read(clients.claude));
  assert.equal(merged.mcpServers.other.command, "PRIVATE_SETTING");
  assert.deepEqual(merged.projects.local.mcpServers, { a: {} });
  assert.equal(run(["--write", "all"]).stdout.match(/Already configured/g).length, 5);

  const custom = path.join(home, "custom path");
  function refuse(name, text) {
    seed(custom, text);
    run([name, "--config", custom, "--write"], 2);
    assert.equal(read(custom), text);
  }
  for (const text of ['{"PRIVATE_SETTING":', "[]", '{"mcpServers":null}', '{"mcpServers":{},"mcpServers":{}}',
    '{"mcpServers":{"emet":{"command":"different"}}}']) refuse("cursor", text);
  refuse("codex", 'x = "PRIVATE_SETTING');
  refuse("codex", '[mcp_servers."emet"]\ncommand = "PRIVATE_SETTING"');
  refuse("codex", 'mcp_servers = { other = { command = "PRIVATE_SETTING" } }');

  seed(custom, '{"existing":true}');
  run(["claude-code", "--config", custom, "--write"]);
  assert.equal(JSON.parse(read(custom)).existing, true);
  verify("claude", read(custom));
  if (process.platform !== "win32") {
    fs.symlinkSync(custom, custom + ".link");
    assert.match(run(["cursor", "--config", custom + ".link", "--write"], 2).stderr, /symlink/);
  }
  fs.unlinkSync(clients.windsurf);
  const legacy = path.join(home, ".codeium", "windsurf", "mcp_config.json");
  seed(legacy, "{}");
  run(["windsurf", "--write"]);
  verify("windsurf", read(legacy));
  console.log("setup: previews, isolated merges, backups, conflicts and idempotency passed");
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
