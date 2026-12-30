"use strict";

const {
  createCloudClient, loadCloudCredentials, mcpChecksRequested,
} = require("./cloud");
const { fitSnapshot, snapshotKey, actionPayload } = require("./cloud-snapshot");

const CHECKED = new Set(["open", "observe", "extract", "click", "fill", "select", "press"]);
const TARGETED = new Set(["click", "fill", "select", "press"]);

function publicResult(result) {
  return {
    decision: result.decision,
    summary: result.summary,
    reasons: result.reasons,
  };
}

function deny(message, cloud) {
  return { blocked: true, error: message, cloud };
}

function explain(result) {
  const reasons = result.reasons.map(r => r.code + ": " + r.message).join("; ");
  if (result.decision === "BLOCK") {
    return "Cloud check blocked this action. " + result.summary + (reasons ? " " + reasons : "");
  }
  return "Cloud check returned REVIEW, which is not treated as ALLOW. The action was not performed. " +
    result.summary + (reasons ? " " + reasons : "");
}

function failure(error) {
  const status = error?.status ? " (HTTP " + error.status + ")" : "";
  const retry = error?.retryAfter ? " Retry-After: " + error.retryAfter + "." : "";
  return "Cloud check failed" + status + ". The action was not performed and the failure is not treated as ALLOW." +
    retry + " " + String(error?.message || error).slice(0, 240);
}

function createMcpGuard() {
  let requested = false;
  let client = { enabled: false, check: async () => null };
  let setupError = null;
  try {
    requested = mcpChecksRequested();
    if (requested) {
      const creds = loadCloudCredentials();
      client = createCloudClient({ url: creds.url, apiKey: creds.apiKey });
      if (!client.enabled) setupError = new Error("MCP cloud checks are enabled but EMET_CLOUD_URL and an API key are missing");
    }
  } catch (error) {
    requested = true;
    setupError = error;
  }
  // Keep the key in this closure only. Page processes, child browsers and
  // scenario interpolation must not see EMET_CLOUD_API_KEY.
  delete process.env.EMET_CLOUD_API_KEY;

  const cache = new Map();

  async function inspect(tool, args, session) {
    if (!requested) return null;
    if (setupError || !client.enabled) {
      return deny(failure(setupError || new Error("Cloud credentials are missing")), {
        decision: null, summary: "Cloud check could not start.", reasons: [],
      });
    }
    if (TARGETED.has(tool) && args.target) {
      let resolved;
      try {
        resolved = await session.resolveTarget(args.target);
      } catch (error) {
        if (/no session/.test(String(error?.message || error))) return null;
        return deny(failure(error), { decision: null, summary: "Could not resolve the target.", reasons: [] });
      }
      if (!resolved?.ok) return null;
      return check(tool, args, session, resolved);
    }
    return check(tool, args, session, null);
  }

  async function check(tool, args, session, resolved) {
    let snap;
    try {
      snap = await session.snapshot();
    } catch (error) {
      if (/no session/.test(String(error?.message || error))) return null;
      return deny(failure(error), { decision: null, summary: "Could not read the current page.", reasons: [] });
    }
    if (!snap?.url || !/^https?:\/\//i.test(snap.url)) {
      return deny("Cloud check needs an HTTP(S) page URL. The action was not performed and this is not treated as ALLOW.", {
        decision: null, summary: "No checkable page URL.", reasons: [],
      });
    }
    let payload;
    try {
      payload = fitSnapshot({
        url: snap.url,
        html: snap.html || "",
        action: actionPayload(tool, resolved, args.target),
      });
    } catch (error) {
      return deny(failure(error), { decision: null, summary: "The page snapshot could not be prepared.", reasons: [] });
    }
    const key = snapshotKey(payload);
    const cached = cache.get(key);
    if (cached) {
      if (cached.decision === "ALLOW") return null;
      return deny(explain(cached), publicResult(cached));
    }
    let result;
    try {
      result = await client.check(payload);
    } catch (error) {
      return deny(failure(error), {
        decision: null, summary: "The cloud check did not complete.", reasons: [],
        ...(error?.status ? { status: error.status } : {}),
        ...(error?.retryAfter ? { retry_after: error.retryAfter } : {}),
      });
    }
    cache.set(key, result);
    if (cache.size > 32) cache.delete(cache.keys().next().value);
    if (result.decision === "ALLOW") return null;
    return deny(explain(result), publicResult(result));
  }

  function reset() {
    cache.clear();
  }

  return {
    enabled: requested,
    inspect,
    reset,
    note: requested
      ? " When cloud checks are enabled, this tool checks the current page first. Only ALLOW proceeds. BLOCK, REVIEW and check failures return isError and do not count as ALLOW."
      : "",
  };
}

module.exports = { createMcpGuard, CHECKED };
