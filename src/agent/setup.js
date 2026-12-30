"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isUtf8 } = require("node:buffer");
const { isDeepStrictEqual } = require("node:util");

const HELP = [
  "Usage: emet setup <claude|claude-desktop|codex|cursor|windsurf|all> [--config FILE] [--write]",
  "       emet setup generic",
  "",
  "Print the proposed local stdio MCP entry. Preview is the default.",
  "  claude       Claude Code, user scope (alias claude-code)",
  "  generic      print only the mcpServers JSON for another host",
  "  --config     use a specific config path for a single client",
  "  --write      merge into user config, backing up any changed file first",
  "Close clients before writing. Conflicting emet entries require manual review.",
].join("\n");

// An absolute command and separate arguments also work in GUI clients with a minimal PATH.
const server = { command: process.execPath, args: [path.resolve(__dirname, "../../bin/emet"), "mcp"] };
const jsonEntry = { mcpServers: { emet: server } };

function configPaths() {
  const home = os.homedir();
  const env = process.env;
  const config = process.platform === "win32"
    ? env.APPDATA || path.join(home, "AppData", "Roaming")
    : env.XDG_CONFIG_HOME || path.join(home, ".config");
  const desktop = process.platform === "darwin" ? path.join(home, "Library", "Application Support") : config;
  // Cascade moved the MCP menu to the Devin settings directory. Keep using
  // an existing Windsurf configuration on installations with only the old path.
  const cascade = path.join(config, "devin", "mcp_config.json");
  const old = path.join(home, ".codeium", "windsurf", "mcp_config.json");
  return {
    claude: path.join(env.CLAUDE_CONFIG_DIR || home, ".claude.json"),
    "claude-desktop": path.join(desktop, "Claude", "claude_desktop_config.json"),
    codex: path.join(env.CODEX_HOME || path.join(home, ".codex"), "config.toml"),
    cursor: path.join(home, ".cursor", "mcp.json"),
    windsurf: !fs.existsSync(cascade) && fs.existsSync(old) ? old : cascade,
  };
}

function snippet(client) {
  if (client === "codex") return require("smol-toml").stringify({ mcp_servers: { emet: server } });
  return JSON.stringify(jsonEntry, null, 2) + "\n";
}

function parse(text, toml) {
  try {
    return toml ? require("smol-toml").parse(text) : JSON.parse(text);
  } catch {
    // Parser exceptions may quote unrelated settings, including credentials.
    throw new Error("Cannot safely merge " + (toml ? "TOML" : "JSON") + ". Use the preview to merge manually.");
  }
}

// JSON.parse already validated the syntax. Locate the top-level mcpServers
// object without reserializing other settings (even numbers beyond 2^53).
function insertJson(text, root) {
  let pos = text.indexOf("{") + 1;
  let parent = root, addition = jsonEntry;
  if (Object.hasOwn(root, "mcpServers")) {
    let depth = 0, found = false;
    for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]/g)) {
      const first = token[0][0];
      if (first === "{" || first === "[") depth++;
      else if (first === "}" || first === "]") depth--;
      else if (depth === 1 && token[0].endsWith(":") && JSON.parse(token[0].slice(0, -1)) === "mcpServers") {
        if (found) throw new Error("Duplicate mcpServers keys. Merge manually.");
        found = true;
        pos = text.indexOf("{", token.index + token[0].length) + 1;
      }
    }
    if (!found) throw new Error("Cannot locate mcpServers. Merge manually.");
    parent = root.mcpServers;
    addition = jsonEntry.mcpServers;
  }
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const indent = parent === root ? "" : "  ";
  const field = JSON.stringify(addition, null, 2).slice(1, -2).replaceAll("\n", nl + indent);
  const end = Object.keys(parent).length ? "," : nl + indent;
  return text.slice(0, pos) + field + end + text.slice(pos);
}

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function merge(client, old) {
  const entry = snippet(client);
  if (old === null || !old.trim()) return entry;
  const toml = client === "codex";
  const key = toml ? "mcp_servers" : "mcpServers";
  const root = parse(old, toml);
  if (!object(root) || (Object.hasOwn(root, key) && !object(root[key]))) {
    throw new Error("Expected a configuration object with an optional " + key + " object.");
  }
  if (root[key] && Object.hasOwn(root[key], "emet")) {
    if (isDeepStrictEqual({ ...root[key].emet }, server)) return old;
    throw new Error("An emet entry already exists with different settings. Merge manually.");
  }
  const next = toml ? old + "\n\n" + entry : insertJson(old, root);
  // A valid TOML inline table, for example, cannot be extended by a new section.
  if (!isDeepStrictEqual({ ...parse(next, toml)[key]?.emet }, server)) {
    throw new Error("Cannot verify the proposed emet entry. Merge manually.");
  }
  return next;
}

function readConfig(file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile()) throw new Error("Refusing to replace a symlink or non-regular file.");
  const bytes = fs.readFileSync(file, { flag: fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) });
  if (!isUtf8(bytes)) throw new Error("Config must be UTF-8.");
  return bytes.toString("utf8");
}

function commit({ file, old, next }) {
  if (old === next) return console.log("Already configured: " + file);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const prefix = file + ".emet-" + randomUUID();
  const tmp = prefix + ".tmp";
  const options = { mode: 0o600, flag: "wx", flush: true };
  fs.writeFileSync(tmp, next, options);
  try {
    if (old === null) {
      // Publish only if nobody created this file since planning.
      fs.linkSync(tmp, file);
    } else {
      const backup = prefix + ".bak";
      fs.writeFileSync(backup, old, options);
      console.log("Backup: " + backup);
      if (readConfig(file) !== old) throw new Error("Config changed during setup. Retry after closing the client.");
      fs.renameSync(tmp, file);
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  console.log("Configured: " + file);
}

function setup(argv) {
  if (!argv.length || argv.includes("--help") || argv.includes("-h")) return console.log(HELP);
  let target, config, write = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--write" && !write) write = true;
    else if (arg === "--config" && !config && argv[i + 1] && !argv[i + 1].startsWith("-")) config = argv[++i];
    else if (!target && !arg.startsWith("-")) target = arg;
    else throw new Error(HELP);
  }
  if (target === "generic" && !config && !write) return process.stdout.write(snippet(target));
  if (target === "claude-code") target = "claude";
  const paths = configPaths();
  if (target === "all" ? config : !Object.hasOwn(paths, target)) throw new Error(HELP);
  const clients = target === "all" ? Object.keys(paths) : [target];
  // Validate all destinations before touching any of them.
  const plans = clients.map(client => {
    const file = path.resolve(config || paths[client]);
    if (!write) {
      const label = "# " + client + " (preview): " + file + "\n";
      (clients.length === 1 ? process.stderr : process.stdout).write(label);
      process.stdout.write(snippet(client));
      return;
    }
    try {
      const old = readConfig(file);
      return { file, old, next: merge(client, old) };
    } catch (err) {
      throw new Error(file + ": " + err.message);
    }
  });
  if (write) plans.forEach(commit);
  else console.error("No changes made. Add --write to merge, then restart the client.");
}

function main(argv) {
  try {
    setup(argv);
    return 0;
  } catch (err) {
    console.error("emet setup: " + err.message);
    return 2;
  }
}

module.exports = { main };
