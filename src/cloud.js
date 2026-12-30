"use strict";

// Only an explicit check sends data. A client never has access to a browser session.
const REQUEST_LIMIT = 1024 * 1024;
const RESPONSE_LIMIT = 128 * 1024;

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
    throw new Error("Unexpected cloud check response (HTTP " + response.status + ")");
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
    throw new Error("Invalid cloud check JSON");
  }
  if (!["ALLOW", "REVIEW", "BLOCK"].includes(data?.decision) ||
      typeof data.summary !== "string" || !Array.isArray(data.reasons) ||
      !data.reasons.every(r => typeof r?.code === "string" && typeof r.message === "string")) {
    throw new Error("Invalid cloud check result");
  }
  return { decision: data.decision, reasons: data.reasons.map(({ code, message }) => ({ code, message })), summary: data.summary };
}

/**
 * @param {{url?:string,apiKey?:string,timeoutMs?:number}} [options]
 * @returns {{enabled:boolean, check: (page:object) => Promise<object|null>}}
 */
function createCloudClient({
  url = process.env.EMET_CLOUD_URL,
  apiKey = process.env.EMET_CLOUD_API_KEY,
  timeoutMs = 10000,
} = {}) {
  if (!url?.trim() || !apiKey?.trim()) return Object.freeze({ enabled: false, check: async () => null });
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

module.exports = { createCloudClient };
