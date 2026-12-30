"use strict";

const {
  credentialsPath, loadCloudCredentials, writeCredentialsFile, clearCredentialsFile, mcpChecksRequested,
} = require("./cloud");

const HELP = [
  "Usage: emet cloud enable --url URL",
  "       emet cloud status",
  "       emet cloud disable",
  "",
  "Store the service URL and API key in a user-only credentials file.",
  "The key is read from stdin, never from the command line.",
  "MCP checks stay off until this file sets mcp, or EMET_CLOUD_MCP=1.",
].join("\n");

async function readSecret() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function main(argv) {
  if (!argv.length || argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(HELP + "\n");
    return argv.length ? 0 : 2;
  }
  const cmd = argv[0];
  try {
    if (cmd === "status") {
      let creds;
      try {
        creds = loadCloudCredentials();
      } catch (error) {
        process.stdout.write(JSON.stringify({ enabled: false, error: error.message, file: credentialsPath() }) + "\n");
        return 1;
      }
      const ready = Boolean(creds.url?.trim() && creds.apiKey?.trim());
      process.stdout.write(JSON.stringify({
        credentials: ready,
        mcp: mcpChecksRequested() && ready,
        source: creds.source,
        url: creds.url || null,
        file: credentialsPath(),
      }) + "\n");
      return 0;
    }
    if (cmd === "disable") {
      clearCredentialsFile();
      process.stdout.write("Cloud credentials removed: " + credentialsPath() + "\n");
      return 0;
    }
    if (cmd === "enable") {
      let url;
      for (let i = 1; i < argv.length; i++) {
        if (argv[i] === "--url" && argv[i + 1]) url = argv[++i];
        else throw new Error(HELP);
      }
      if (!url) throw new Error("cloud enable needs --url");
      if (process.stdin.isTTY) process.stderr.write("Paste the API key, then end input.\n");
      const apiKey = await readSecret();
      if (!apiKey) throw new Error("cloud enable reads the API key from stdin");
      const file = writeCredentialsFile({ url, apiKey, mcp: true });
      process.stdout.write("Cloud credentials saved: " + file + "\n");
      process.stdout.write("Restart MCP clients so emet mcp can read the file. The key is not written to client config.\n");
      return 0;
    }
    throw new Error(HELP);
  } catch (error) {
    process.stderr.write("emet cloud: " + error.message + "\n");
    return 2;
  }
}

module.exports = { main };
