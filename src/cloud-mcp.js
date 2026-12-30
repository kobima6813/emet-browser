"use strict";

const {
  createCloudClient, loadCloudCredentials, mcpChecksRequested, hostTrusted,
} = require("./cloud");
const {
  SNAPSHOT_BUDGET, READ_TOOLS, RISKY_TOOLS, snapshotChunks, snapshotKey,
  actionPayload, lowRiskFallback, coverageText, coveredBy,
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

function createMcpGuard() {
  let requested = false;
  let client = { enabled: false, check: async () => null };
  let setupError = null;
  let pinnedTask = "";
  try {
    requested = mcpChecksRequested();
    if (requested) {
      const creds = loadCloudCredentials();
      pinnedTask = String(creds.task || "").trim().slice(0, 8192);
      client = createCloudClient({ url: creds.url, apiKey: creds.apiKey });
      if (!client.enabled) setupError = new Error("MCP cloud checks are enabled but EMET_CLOUD_URL and an API key are missing");
    }
  } catch (error) {
    requested = true;
    setupError = error;
  }
  delete process.env.EMET_CLOUD_API_KEY;

  const cache = new Map();
  let task = pinnedTask || null;
  let taskLocked = Boolean(pinnedTask);
  let coverage = "";
  let coverageUrl = "";
  let lastPage = null;

  function remember(key, result) {
    cache.set(key, result);
    if (cache.size > 64) cache.delete(cache.keys().next().value);
  }

  async function send(payload) {
    const key = snapshotKey(payload);
    if (cache.has(key)) return cache.get(key);
    const result = await client.check(payload);
    remember(key, result);
    return result;
  }

  function lockTask(args) {
    if (pinnedTask) {
      task = pinnedTask;
      taskLocked = true;
      return null;
    }
    if (typeof args.task === "string" && args.task.trim()) {
      if (taskLocked && task && args.task.trim() !== task) {
        return deny("The session task is locked after the first value.", {
          decision: null, summary: "Task is locked for this MCP session.", reasons: [],
        });
      }
      if (!taskLocked) {
        task = args.task.trim().slice(0, 8192);
        taskLocked = true;
      }
    }
    return null;
  }

  async function checkChunks(snap, action, htmlOverride) {
    const chunks = snapshotChunks({
      url: snap.url,
      html: htmlOverride || snap.html || "",
      action,
      task: task || undefined,
      budget: SNAPSHOT_BUDGET,
    });
    const results = await Promise.all(chunks.map(chunk => send(chunk)));
    const result = results.find(item => item.decision === "BLOCK") || results.find(item => item.decision !== "ALLOW") || results.at(-1);
    coverage = coverageText(snap.html || "");
    coverageUrl = snap.url;
    lastPage = result;
    return result;
  }

  async function pageCheck(snap) {
    const current = coverageText(snap.html || "");
    if (coverageUrl === snap.url && lastPage?.decision === "ALLOW" && coveredBy(coverage, current)) return lastPage;
    return checkChunks(snap);
  }

  async function mapPress(args, session) {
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
    const search = info?.inputType === "search" || info?.role === "searchbox" || /search/i.test(info?.name || "");
    if (search && /^(input|textarea)$/.test(info.tag)) {
      return { target: info.submit || info, type: "submit" };
    }
    const target = info?.submit && /^(input|textarea|select)$/.test(info.tag) ? info.submit : info;
    if (!target?.focused && !target?.name && !info?.name) return { unresolved: true, target: info };
    return { target: target || info, type: info?.submit && target === info.submit ? "submit" : "click" };
  }

  async function inspect(tool, args, session) {
    if (!requested) return null;
    if (setupError || !client.enabled) {
      return deny(failure(setupError || new Error("Cloud credentials are missing")), {
        decision: null, summary: "Cloud check could not start.", reasons: [],
      });
    }
    if (tool === "open") {
      const locked = lockTask(args);
      if (locked) return locked;
    } else if (args.task !== undefined) {
      return deny("The session task can be set only on the first open.", {
        decision: null, summary: "Task is locked for this MCP session.", reasons: [],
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
        coverage = coverageText(snap.html || "");
        coverageUrl = snap.url;
        lastPage = { decision: "ALLOW", summary: "trusted", reasons: [] };
        return { cloud: { decision: "ALLOW", trusted: true, summary: "Host is on the user trusted-sites allowlist. All checks on this host are skipped.", reasons: [] } };
      }
    } catch (error) {
      return deny(failure(error), { decision: null, summary: "The trusted-sites allowlist could not be read.", reasons: [] });
    }

    try {
      if (tool === "open") {
        const result = await checkChunks(snap, { type: "open" });
        if (result.decision === "ALLOW") return null;
        return deny(explain(result), publicResult(result));
      }

      const page = await pageCheck(snap);
      if (page.decision !== "ALLOW") return deny(explain(page), publicResult(page));
      if (READ_TOOLS.has(tool)) return null;

      if (tool === "press") {
        const mapped = await mapPress(args, session);
        if (mapped.skip) return null;
        if (mapped.pageOnly) return null;
        if (mapped.unresolved) {
          return deny("Cloud check could not verify this key press. The action was not performed.", {
            decision: null, summary: "Unknown or unnamed press target.", reasons: [],
          });
        }
        return actionCheck(snap, mapped.type, mapped.target, page);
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
        const type = tool === "fill" ? "fill" : tool === "select" ? "select" : "click";
        return actionCheck(snap, type, resolved, page);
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

  async function actionCheck(snap, type, resolved, page) {
    const prepared = actionPayload(type, resolved, require("./cloud-snapshot").dropNoise(require("./cloud-snapshot").redactHtml(snap.html || "")));
    if (!prepared.name) {
      if (lowRiskFallback(type, resolved, snap.url) && page?.decision === "ALLOW") {
        return { cloud: publicResult(page, {
          action_verified: false,
          summary: page.summary + " Only a same-site navigation link or GET search used the page-level fallback.",
        }) };
      }
      return deny("Cloud check could not verify this action. The action was not performed.", {
        decision: null, summary: "The control name was missing or could not be made unique.", reasons: [],
      });
    }
    const result = await checkChunks(snap, prepared.action, prepared.html);
    if (result.decision === "ALLOW") return null;
    return deny(explain(result), publicResult(result));
  }

  async function after(session) {
    if (!requested) return null;
    let snap;
    try {
      snap = await session.snapshot();
    } catch {
      return null;
    }
    if (!snap?.url || !/^https?:\/\//i.test(snap.url)) return null;
    try {
      if (hostTrusted(snap.url)) return null;
    } catch (error) {
      return deny(failure(error), { decision: null, summary: "The trusted-sites allowlist could not be read.", reasons: [] });
    }
    try {
      const page = await pageCheck(snap);
      if (page.decision === "ALLOW") return null;
      return deny(explain(page), publicResult(page));
    } catch (error) {
      return deny(failure(error), {
        decision: null, summary: "The cloud check did not complete.", reasons: [],
        ...(error?.status ? { status: error.status } : {}),
        ...(error?.retryAfter ? { retry_after: error.retryAfter } : {}),
      });
    }
  }

  function reset() {
    cache.clear();
    coverage = "";
    coverageUrl = "";
    lastPage = null;
    // Task stays locked for the whole MCP process.
  }

  return {
    enabled: requested,
    inspect,
    after,
    reset,
    note: requested
      ? " When cloud checks are enabled, this tool checks the current page first. Only ALLOW proceeds. BLOCK, REVIEW and check failures return isError and do not count as ALLOW."
      : "",
  };
}

module.exports = { createMcpGuard, CHECKED };
