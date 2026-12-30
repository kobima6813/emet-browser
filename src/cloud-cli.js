"use strict";

const {
  credentialsPath, loadCloudCredentials, writeCredentialsFile, clearCredentialsFile, mcpChecksRequested,
  trustPath, readTrustFile, writeTrustFile, writePinnedTask,
} = require("./cloud");

const HELP = [
  "Usage: emet cloud enable --url URL",
  "       emet cloud status",
  "       emet cloud disable",
  "       emet cloud trust add HOST",
  "       emet cloud trust remove HOST",
  "       emet cloud trust list",
  "       emet cloud task TEXT",
  "",
  "Store the service URL and API key in a user-only credentials file.",
  "On a terminal the key is typed hidden and accepted with Enter.",
  "Piped stdin is also accepted. The key is never taken from the command line.",
  "MCP checks stay off until this file sets mcp, or EMET_CLOUD_MCP=1.",
  "Trusted hosts skip every remote MCP check on that host. Adding one needs an interactive confirmation.",
  "An agent with shell access could edit the allowlist file.",
].join("\n");

function readHidden() {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stderr = process.stderr;
    stderr.write("API key: ");
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const done = (error, result) => {
      stdin.off("data", onData);
      try { stdin.setRawMode(false); } catch { /* already closed */ }
      stdin.pause();
      stderr.write("\n");
      if (error) reject(error);
      else resolve(result);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\n" || ch === "\r" || ch === "\u0004") return done(null, value.trim());
        if (ch === "\u0003") return done(new Error("cancelled"));
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else if (ch >= " ") value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function readSecret() {
  if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") return readHidden();
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").trim();
}

function normalizeHost(value) {
  const host = String(value || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!/^[a-z0-9.-]+$/.test(host) || host.startsWith(".") || host.endsWith(".")) {
    throw new Error("trust needs a hostname such as example.com");
  }
  return host;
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
        trust: readTrustFile(),
        trust_file: trustPath(),
        task: creds.task || null,
      }) + "\n");
      return 0;
    }
    if (cmd === "disable") {
      clearCredentialsFile();
      process.stdout.write("Cloud credentials removed: " + credentialsPath() + "\n");
      return 0;
    }
    if (cmd === "trust") {
      const sub = argv[1];
      const hosts = readTrustFile();
      if (sub === "list" || sub === undefined) {
        process.stdout.write(JSON.stringify({ file: trustPath(), hosts }) + "\n");
        return 0;
      }
      const host = normalizeHost(argv[2]);
      if (sub === "add") {
        if (!process.stdin.isTTY) throw new Error("cloud trust add needs an interactive confirmation");
        process.stderr.write("Trusting " + host + " skips ALL cloud checks on that host. Type the hostname to confirm: ");
        const typed = await new Promise((resolve) => {
          const rl = require("node:readline").createInterface({ input: process.stdin, output: process.stderr });
          rl.question("", (answer) => { rl.close(); resolve(String(answer || "").trim().toLowerCase()); });
        });
        if (typed !== host) throw new Error("trust add was not confirmed");
        writeTrustFile(hosts.concat(host));
        process.stdout.write("Trusted host added: " + host + "\n");
        return 0;
      }
      if (sub === "remove") {
        writeTrustFile(hosts.filter(item => item !== host));
        process.stdout.write("Trusted host removed: " + host + "\n");
        return 0;
      }
      throw new Error(HELP);
    }
    if (cmd === "task") {
      const text = argv.slice(1).join(" ").trim();
      if (!text) throw new Error("cloud task needs the user's instruction text");
      const file = writePinnedTask(text);
      process.stdout.write("Cloud task pinned in " + file + "\n");
      return 0;
    }
    if (cmd === "enable") {
      let url;
      for (let i = 1; i < argv.length; i++) {
        if (argv[i] === "--url" && argv[i + 1]) url = argv[++i];
        else throw new Error(HELP);
      }
      if (!url) throw new Error("cloud enable needs --url");
      const apiKey = await readSecret();
      if (!apiKey) throw new Error("cloud enable needs an API key");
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
