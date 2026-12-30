"use strict";

const {
  createCloudClient, loadCloudCredentials, mcpChecksRequested, hostTrusted,
} = require("./cloud");
const {
  SNAPSHOT_BUDGET, READ_TOOLS, RISKY_TOOLS, fitSnapshot, snapshotKey, pageFingerprint,
  uniqueName, actionPayload,
} = require("./cloud-snapshot");

const CHECKED = new Set(["open", "observe", "extract", "click", "fill", "select", "press"]);
const ACTIVATE = /^(Enter| |Space|Spacebar)$/i;

function publicResult(result, extra = {}) {
  return {
    decision: result.decision,
    summary: result.summary,
    reasons: result.reasons,
    ...extra,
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

function unresolved(result) {
  return result?.decision === "REVIEW" && result.reasons.some(reason => reason.code === "action_unresolved");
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
  delete process.env.EMET_CLOUD_API_KEY;

  const cache = new Map();
  let task = null;
  let taskLocked = false;
  let navigation = { url: null, controls: "", page: null };

  function remember(key, result) {
    cache.set(key, result);
    if (cache.size > 48) cache.delete(cache.keys().next().value);
  }

  async function send(payload) {
    const key = snapshotKey(payload);
    if (cache.has(key)) return cache.get(key);
    const result = await client.check(payload);
    remember(key, result);
    return result;
  }

  function prepare(snap, action) {
    return fitSnapshot({
      url: snap.url,
      html: snap.html || "",
      action,
      task: task || undefined,
      budget: SNAPSHOT_BUDGET,
    });
  }

  async function pageCheck(snap) {
    const payload = prepare(snap);
    const fingerprint = pageFingerprint(payload.url, payload.html);
    const controls = fingerprint;
    if (navigation.url === payload.url && navigation.page && navigation.controls === controls) {
      return navigation.page;
    }
    // Same URL and the same control names: treat leftover text churn as the
    // same navigation and reuse the page-level verdict.
    if (navigation.url === payload.url && navigation.page?.decision === "ALLOW" &&
        navigation.names === snapshotNames(payload.html)) {
      return navigation.page;
    }
    const result = await send(payload);
    navigation = { url: payload.url, controls, names: snapshotNames(payload.html), page: result };
    return result;
  }

  function snapshotNames(html) {
    try {
      return require("./cloud-snapshot").snapshotControls(html).map(item => item.name).sort().join("\n");
    } catch {
      return "";
    }
  }

  async function mapPress(args, session, html) {
    const key = String(args.key || "");
    let info;
    try {
      info = await session.pressInfo(args.target);
    } catch (error) {
      if (/no session/.test(String(error?.message || error))) return { skip: true };
      throw error;
    }
    if (info && info.ok === false) return { skip: true };
    if (!ACTIVATE.test(key)) return { pageOnly: true };
    const target = info?.submit && /^(input|textarea|select)$/.test(info.tag) ? info.submit : info;
    const name = uniqueName(html, target?.name);
    if (!name) return { pageOnly: true, unverified: true };
    const type = info?.submit && target === info.submit ? "submit" : "click";
    return { action: actionPayload(type, target, html) };
  }

  async function inspect(tool, args, session) {
    if (!requested) return null;
    if (setupError || !client.enabled) {
      return deny(failure(setupError || new Error("Cloud credentials are missing")), {
        decision: null, summary: "Cloud check could not start.", reasons: [],
      });
    }
    if (tool === "open") {
      task = typeof args.task === "string" && args.task.trim() ? args.task.trim().slice(0, 8192) : null;
      taskLocked = true;
      navigation = { url: null, controls: "", page: null };
    } else if (args.task !== undefined) {
      return deny("The session task can be set only on open.", {
        decision: null, summary: "Task is locked for this session.", reasons: [],
      });
    }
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
    try {
      if (hostTrusted(snap.url)) {
        return { cloud: { decision: "ALLOW", trusted: true, summary: "Host is on the user trusted-sites allowlist. No remote check was sent.", reasons: [] } };
      }
    } catch (error) {
      return deny(failure(error), { decision: null, summary: "The trusted-sites allowlist could not be read.", reasons: [] });
    }

    try {
      if (tool === "open") {
        const payload = prepare(snap, { type: "open" });
        const result = await send(payload);
        navigation = {
          url: payload.url,
          controls: pageFingerprint(payload.url, payload.html),
          names: snapshotNames(payload.html),
          page: result.decision === "ALLOW" ? result : null,
        };
        if (result.decision === "ALLOW") return null;
        return deny(explain(result), publicResult(result));
      }

      const page = await pageCheck(snap);
      if (page.decision !== "ALLOW") return deny(explain(page), publicResult(page));
      if (READ_TOOLS.has(tool)) return null;

      if (tool === "press") {
        const mapped = await mapPress(args, session, prepare(snap).html);
        if (mapped.skip) return null;
        if (mapped.pageOnly) {
          return mapped.unverified
            ? { cloud: publicResult(page, { action_verified: false, summary: page.summary + " The key press was not verified as a named control action." }) }
            : null;
        }
        return actionCheck(snap, mapped.action, page);
      }

      if (RISKY_TOOLS.has(tool)) {
        let resolved = null;
        if (args.target) {
          try {
            resolved = await session.resolveTarget(args.target);
          } catch (error) {
            if (/no session/.test(String(error?.message || error))) return null;
            return deny(failure(error), { decision: null, summary: "Could not resolve the target.", reasons: [] });
          }
          if (!resolved?.ok) return null;
        }
        const html = prepare(snap).html;
        const type = tool === "fill" ? "fill" : tool === "select" ? "select" : "click";
        const action = actionPayload(type, resolved, html);
        if (!action.name) {
          return { cloud: publicResult(page, { action_verified: false, summary: page.summary + " The specific action was not verified because its control name was missing or not unique in the snapshot." }) };
        }
        return actionCheck(snap, action, page);
      }
      return null;
    } catch (error) {
      return deny(failure(error), {
        decision: null, summary: "The cloud check did not complete.", reasons: [],
        ...(error?.status ? { status: error.status } : {}),
        ...(error?.retryAfter ? { retry_after: error.retryAfter } : {}),
      });
    }
  }

  function redactUrlSafe(url) {
    try { return require("./cloud-snapshot").redactUrl(url); } catch { return url; }
  }

  async function actionCheck(snap, action, page) {
    const result = await send(prepare(snap, action));
    if (result.decision === "ALLOW") return null;
    if (unresolved(result) && page?.decision === "ALLOW") {
      // The page itself was allowed. Surface that this control was not
      // verified instead of dead-ending an ordinary page on a name mismatch.
      return { cloud: publicResult(page, {
        action_verified: false,
        summary: page.summary + " The specific action was not verified (action_unresolved).",
        reasons: [...page.reasons, ...result.reasons],
      }) };
    }
    return deny(explain(result), publicResult(result));
  }

  function reset() {
    cache.clear();
    task = null;
    taskLocked = false;
    navigation = { url: null, controls: "", page: null };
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
