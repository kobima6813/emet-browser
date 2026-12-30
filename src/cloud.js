"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Only an explicit check sends data. A client never has access to a browser session.
const REQUEST_LIMIT = 1024 * 1024;
const RESPONSE_LIMIT = 128 * 1024;
const DISABLED = Object.freeze({ enabled: false, check: async () => null });

class CloudCheckError extends Error {
  constructor(message, { status, retryAfter } = {}) {
    super(message);
    this.name = "CloudCheckError";
    if (status !== undefined) this.status = status;
    if (retryAfter) this.retryAfter = retryAfter;
  }
}

function endpoint(value) {
  const dest = URL.parse(value);
  if (!dest || dest.username || dest.password || dest.search || dest.hash ||
      !["/", "/v1/check", "/v1/check/"].includes(dest.pathname)) {
    throw new TypeError("Expected a service origin or /v1/check URL without credentials, query or fragment");
  }
  const local = ["127.0.0.1", "[::1]", "localhost"].includes(dest.hostname);
  if (dest.protocol !== "https:" && !(local && dest.protocol === "http:")) {
    throw new TypeError("Cloud checks require HTTPS outside loopback");
  }
  return new URL("/v1/check", dest);
}

function field(value, name, max) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new TypeError("Invalid check field " + name);
  }
  return value;
}

function encode(input) {
  const url = field(input?.url, "url", 8192);
  const address = URL.parse(url);
  if (!address || !/^https?:\/\//i.test(url) || !/^https?:$/.test(address.protocol) || address.username || address.password) {
    throw new TypeError("Expected an HTTP(S) page URL without credentials");
  }
  // Construct the wire object explicitly. Never spread a caller's cookies,
  // browser settings, request headers or typed values into the payload.
  const body = { url, html: field(input.html, "html", REQUEST_LIMIT) };
  if (input.task !== undefined) body.task = field(input.task, "task", 8192);
  const { action } = input;
  if (action !== undefined) {
    body.action = { type: field(action?.type, "action.type", 64) };
    if (action.ref !== undefined) body.action.ref = field(action.ref, "action.ref", 128);
    if (action.name !== undefined) body.action.name = field(action.name, "action.name", 512);
  }
  const text = JSON.stringify(body);
  if (Buffer.byteLength(text) > REQUEST_LIMIT) throw new RangeError("Cloud check exceeds 1 MiB");
  return text;
}

async function readResult(response) {
  if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") || "")) {
    await response.body?.cancel();
    const retryAfter = response.headers.get("retry-after") || undefined;
    const extra = retryAfter ? "; Retry-After: " + retryAfter : "";
    throw new CloudCheckError("Unexpected cloud check response (HTTP " + response.status + ")" + extra, {
      status: response.status, retryAfter,
    });
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > RESPONSE_LIMIT) throw new RangeError("Cloud check response exceeds 128 KiB");
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new CloudCheckError("Invalid cloud check JSON");
  }
  if (!["ALLOW", "REVIEW", "BLOCK"].includes(data?.decision) ||
      typeof data.summary !== "string" || !Array.isArray(data.reasons) ||
      !data.reasons.every(r => typeof r?.code === "string" && typeof r.message === "string")) {
    throw new CloudCheckError("Invalid cloud check result");
  }
  return { decision: data.decision, reasons: data.reasons.map(({ code, message }) => ({ code, message })), summary: data.summary };
}

function credentialsPath() {
  if (process.env.EMET_CLOUD_CREDENTIALS) return path.resolve(process.env.EMET_CLOUD_CREDENTIALS);
  return path.join(os.homedir(), ".emet", "cloud.json");
}

function trustPath() {
  if (process.env.EMET_CLOUD_TRUST) return path.resolve(process.env.EMET_CLOUD_TRUST);
  return path.join(path.dirname(credentialsPath()), "cloud-trust.json");
}

function readTrustFile(file = trustPath()) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return [];
  if (!info.isFile()) throw new Error("Cloud trust path must be a regular file");
  if (process.platform !== "win32" && (info.mode & 0o077)) {
    throw new Error("Cloud trust file must be readable only by its owner");
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error("Cloud trust file is not valid JSON");
  }
  const hosts = Array.isArray(data) ? data : data?.hosts;
  if (!Array.isArray(hosts) || !hosts.every(host => typeof host === "string" && host.trim())) {
    throw new Error("Cloud trust file is invalid");
  }
  return [...new Set(hosts.map(host => host.trim().toLowerCase()))];
}

function writeTrustFile(hosts, file = trustPath()) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ hosts: [...new Set(hosts.map(host => host.trim().toLowerCase()))] }, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* Windows cannot express POSIX modes */ }
  return file;
}

function hostTrusted(url, hosts = readTrustFile()) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return hosts.includes(host);
  } catch {
    return false;
  }
}

function readCredentialsFile(file = credentialsPath()) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile()) throw new Error("Cloud credentials path must be a regular file");
  if (process.platform !== "win32" && (info.mode & 0o077)) {
    throw new Error("Cloud credentials file must be readable only by its owner");
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error("Cloud credentials file is not valid JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Cloud credentials file is invalid");
  const url = typeof data.url === "string" ? data.url : "";
  const apiKey = typeof data.apiKey === "string" ? data.apiKey : "";
  return { url, apiKey, mcp: data.mcp === true, task: typeof data.task === "string" ? data.task : "", file };
}

function envFlag(name) {
  const value = process.env[name];
  if (value === undefined || value === "") return undefined;
  return /^(1|true|yes|on)$/i.test(value);
}

/**
 * Load the service URL and API key. Explicit environment values win, including
 * empty strings used by tests to force the client off. The key is never logged.
 */
function loadCloudCredentials() {
  const envUrl = process.env.EMET_CLOUD_URL;
  const envKey = process.env.EMET_CLOUD_API_KEY;
  if (envUrl !== undefined || envKey !== undefined) {
    return { url: envUrl || "", apiKey: envKey || "", mcp: envFlag("EMET_CLOUD_MCP") === true, task: process.env.EMET_CLOUD_TASK || "", source: "env" };
  }
  const file = readCredentialsFile();
  if (!file) return { url: "", apiKey: "", mcp: envFlag("EMET_CLOUD_MCP") === true, task: process.env.EMET_CLOUD_TASK || "", source: "none" };
  return {
    url: file.url, apiKey: file.apiKey,
    mcp: envFlag("EMET_CLOUD_MCP") ?? file.mcp,
    task: file.task || process.env.EMET_CLOUD_TASK || "",
    source: "file", file: file.file,
  };
}

function mcpChecksRequested() {
  const flag = envFlag("EMET_CLOUD_MCP");
  if (flag !== undefined) return flag;
  try {
    return Boolean(readCredentialsFile()?.mcp);
  } catch {
    // A present but unreadable credentials file must not silently disable a
    // requested check. The MCP guard fails closed when loading later fails.
    return fs.existsSync(credentialsPath());
  }
}

function writeCredentialsFile({ url, apiKey, mcp = true, task = "" }, file = credentialsPath()) {
  endpoint(url);
  if (!/^[!-~]+$/.test(apiKey)) throw new TypeError("Invalid cloud API key format");
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + ".tmp";
  const body = { url, apiKey, mcp: Boolean(mcp) };
  if (task) body.task = String(task).slice(0, 8192);
  fs.writeFileSync(tmp, JSON.stringify(body, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* Windows cannot express POSIX modes */ }
  return file;
}

function clearCredentialsFile(file = credentialsPath()) {
  fs.rmSync(file, { force: true });
}

function writePinnedTask(task, file = credentialsPath()) {
  const current = readCredentialsFile(file);
  if (!current?.url || !current?.apiKey) throw new Error("Pin a task after cloud enable");
  return writeCredentialsFile({ url: current.url, apiKey: current.apiKey, mcp: current.mcp, task }, file);
}

/**
 * @param {{url?:string,apiKey?:string,timeoutMs?:number}} [options]
 * @returns {{enabled:boolean, check: (page:object) => Promise<object|null>}}
 */
function createCloudClient({
  url,
  apiKey,
  timeoutMs = 10000,
} = {}) {
  if (url === undefined && apiKey === undefined) {
    const loaded = loadCloudCredentials();
    url = loaded.url;
    apiKey = loaded.apiKey;
  } else {
    url = url ?? process.env.EMET_CLOUD_URL;
    apiKey = apiKey ?? process.env.EMET_CLOUD_API_KEY;
  }
  if (!url?.trim() || !apiKey?.trim()) return DISABLED;
  const target = endpoint(url);
  if (!/^[!-~]+$/.test(apiKey)) throw new TypeError("Invalid cloud API key format");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) {
    throw new RangeError("Invalid cloud check timeout");
  }
  async function check(input) {
    const body = encode(input);
    const signal = AbortSignal.timeout(timeoutMs);
    const response = await fetch(target, {
      method: "POST", signal, redirect: "manual", credentials: "omit",
      headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: "Bearer " + apiKey },
      body,
    });
    return readResult(response);
  }
  return Object.freeze({ enabled: true, check });
}

module.exports = {
  REQUEST_LIMIT, CloudCheckError, createCloudClient, encode, loadCloudCredentials,
  mcpChecksRequested, credentialsPath, readCredentialsFile, writeCredentialsFile, clearCredentialsFile,
  trustPath, readTrustFile, writeTrustFile, hostTrusted, writePinnedTask,
};
