"use strict";
/*
 * emet serve — one browsing session for an agent, JSON lines on stdin/stdout.
 *
 *   → {"id":1,"method":"open","params":{"url":"https://example.org","engine":"light"}}
 *        engine: "light" | "chromium" | "auto". "auto" is the light engine plus a layout check in a real browser
 *        whenever the light engine cannot rule out that the element it is about to click is covered.
 *   → {"id":2,"method":"step","params":{"click":"@4"}}                 any scenario step (see docs/SCENARIO.md)
 *   → {"id":3,"method":"observe","params":{"map":"interactive"}}       page map + state + sizes
 *   → {"id":4,"method":"extract","params":{"price":{"css":".price"}}}
 *   → {"id":5,"method":"audit"}                                        fidelity report of the light engine
 *   → {"id":6,"method":"close"}
 *   ← {"id":1,"result":{…}}   or   {"id":1,"error":{"message":"…"}}
 *
 * A step answer is the same verified step record the scenario runner produces, plus the lines that changed.
 *
 *   open takes  "output":"diff"        compact step results
 *               "persist_check":false  opt out of automatic save verification
 *               "cdp":"9222"          attach to a running browser
 *   → {"id":9,"method":"set","params":{"output":"diff"}}              change output or persist_check
 *   → {"id":10,"method":"workflow_save","params":{"name":"export"}}   keep the steps of this session as a workflow
 */
const { stringifyPageData } = require("./page-data");
const readline = require("node:readline");
const { Session, normalizeStep } = require("./session");
const { compactStep } = require("./diff");

// The JSON-lines CLI and MCP have separate transports and validation. Share
// the engine lifetime, session and frame handoff between them.
function createHandlers(args = {}) {
  let engine = null;
  let session = null;
  let layout = null;
  let engineOptions = null;
  let history = []; // the steps of this session as they were asked for, for workflow_save
  const closeAll = async () => {
    if (layout) await layout.close().catch(() => {});
    layout = null;
    if (engine) await engine.close().catch(() => {});
    engine = null;
    session = null;
  };
  const shape = (rec) => (session && session.options.diff ? compactStep(rec) : rec);
  // Only repeat the current read. In particular, never replay the actions
  // that led to a later goto in a long-lived interactive session.
  const switchNavigation = async (params, rec, reason) => {
    if (session.sentNonGet) {
      (rec.warnings ||= []).push("cannot switch this session to Chromium: a state-changing request was already sent");
      return rec;
    }
    const next = new (require("./chromium/engine").ChromiumEngine)(engineOptions);
    try {
      // Keep the light result usable if the browser is installed but cannot start.
      if (layout.engine) await layout.close();
      await next.start();
      if (session.sentNonGet) {
        (rec.warnings ||= []).push("cannot switch this session to Chromium: the page sent a state-changing request");
        return rec;
      }
      const previous = session;
      await closeAll();
      if (previous.sentNonGet) throw new Error("a state-changing request was sent while closing the light page");
      engine = next;
      session = new Session(engine, { ...previous.options, layout: null });
      session.steps = previous.steps.slice(0, -1);
      const step = await session.step({ ...normalizeStep(params), url: rec.url });
      step.engine_switch = { from: "light", to: "chromium", reason };
      return step;
    } catch (err) {
      if (!session || engine === next) throw err;
      (rec.warnings ||= []).push("cannot switch this session to Chromium: " + String(err.message || err).slice(0, 160));
      return rec;
    } finally {
      if (engine !== next) await next.close().catch(() => {});
    }
  };
  const open = async (params) => {
    await closeAll();
    history = [];
    const cdp = params.cdp !== undefined && params.cdp !== null && params.cdp !== false ? String(params.cdp) : null;
    const kind = cdp || params.engine === "chromium" ? "chromium" : "light";
    const Engine = kind === "chromium" ? require("./chromium/engine").ChromiumEngine : require("./light/engine").LightEngine;
    engineOptions = { javascript: params.javascript !== false, userAgent: params.user_agent, dialogs: params.dialogs || "accept", blockTrackers: params.block_trackers !== false, navTimeoutMs: params.nav_timeout_ms || 30000, chromePath: args.chrome };
    if (cdp) Object.assign(engineOptions, { cdp, cdpTab: params.cdp_tab, cdpAllowRemote: Boolean(params.cdp_allow_remote) });
    for (const k of ["loadBudgetMs", "actionBudgetMs", "settleTimeoutMs", "longRequestMs"]) {
      const key = k.replace(/[A-Z]/g, c => "_" + c.toLowerCase());
      if (params[key] !== undefined) engineOptions[k] = params[key];
    }
    engine = new Engine(engineOptions);

    if (kind === "light" && params.engine === "auto" && !process.env.EMET_RESTRICTED && require("./chromium/find").findChromium(args.chrome)) {
      layout = new (require("./layout-check").LayoutChecker)({ blockTrackers: params.block_trackers !== false, chromePath: args.chrome });
    }
    const map = params.map || "full";
    const diff = (params.output ?? args.defaults?.output) === "diff" || params.diff === true;
    // The initial diff and open response can use exactly the same full map.
    // Interactive-only maps still need a separate full diff baseline.
    const shareDiff = diff && params.url && map === "full";
    session = new Session(engine, {
      busyTimeoutMs: params.busy_timeout_ms, stepTimeoutMs: params.step_timeout_ms || 15000, layout,
      diff: diff && !shareDiff,
      diffLines: params.diff_lines ?? args.defaults?.diffLines,
      persist: params.persist_check ?? args.defaults?.persist,
      persistRequired: Boolean(params.persist_required),
    });
    if (engine.start) await engine.start();
    const first = { goto: params.url };
    let rec = params.url ? await session.step(first) : null;
    if (params.url) history.push(first);
    if (layout && rec?.reason?.code === "blocked_page") rec = await switchNavigation(first, rec, "blocked_page");
    else if (layout && rec?.status === "ok" && engine.frameIssue() && !session.sentNonGet) {
      rec = await switchNavigation(first, rec, "frame_inaccessible");
    }
    let audit;
    const page = params.url ? await session.observe({ map, onAudit: content => { audit = content; } }) : null;
    if (shareDiff) {
      session.options.diff = true;
      session._recordDiff(rec, page);
    }
    const answer = { engine: engine.kind, layout_checks: layout ? "available" : "not available", step: rec ? shape(rec) : rec, page, fidelity: engine.audit ? await engine.audit(audit) : undefined };
    if (engine.attached && engine.attachedTo) answer.attached = { endpoint: engine.attachedTo.endpoint, browser: engine.attachedTo.browser || undefined, tab: engine.adoptedTab ? "existing" : "own" };
    return answer;
  };
  // Interactive callers may have made decisions between steps. Only reopen an
  // untouched page. Do not record or replay earlier inputs or clicks in serve.
  const switchForFrame = async (params, blocked) => {
    const warn = (why) => {
      (blocked.warnings ||= []).push("cannot switch this session to Chromium: " + why);
      return blocked;
    };
    if (session.sentNonGet) return warn("a state-changing request was already sent");
    const prior = session.steps.slice(0, -1);
    if (prior.length !== 1 || prior[0].action !== "goto" || prior[0].status !== "ok") {
      return warn("the session has earlier steps that cannot be reproduced safely");
    }
    const next = new (require("./chromium/engine").ChromiumEngine)(engineOptions);
    const fresh = new Session(next, { ...session.options, layout: null });
    try {
      if (layout.engine) await layout.close();
      await next.start();
      if (session.sentNonGet) return warn("the page sent a state-changing request");
      const opened = await fresh.step({ goto: prior[0].url });
      const page = await fresh.observe({ sizes: false });
      if (opened.status !== "ok" || page.url !== (await engine.pageInfo())?.url) return warn("the browser reached a different page");
      const target = await next.call("resolve", blocked.target);
      const old = blocked.resolved;
      if (!target.ok || !target.inFrame || target.role !== old.role || target.name !== old.name || target.matched !== old.matched) {
        return warn("the same field could not be identified in the browser");
      }
      if (session.sentNonGet) return warn("the page sent a state-changing request");
      // From this point on, only the browser may dispatch actions.
      await closeAll();
      engine = next;
      session = fresh;
    } catch (err) {
      return warn(String(err.message || err).slice(0, 160));
    } finally {
      if (engine !== next) {
        await next.close().catch(() => {});
        // A failed browser attempt must not make the next step eligible for yet another replay.
        if (fresh.sentNonGet && session) session.observedWrite = true;
      }
    }
    const rec = await session.step(params);
    rec.engine_switch = { from: "light", to: "chromium", reason: blocked.reason.code };
    return rec;
  };
  const handlers = {
    open,
    step: async (params) => {
      if (!session) throw new Error("no session: call open first");
      let rec = await session.step(params);
      if (layout && rec.action === "goto" && rec.reason?.code === "blocked_page") rec = await switchNavigation(params, rec, "blocked_page");
      if (layout && rec.reason?.code === "frame_input_unsupported") rec = await switchForFrame(params, rec);
      history.push(params);
      return { step: shape(rec), url: (await engine.pageInfo({ title: false }))?.url || null };
    },
    // change how the open session answers and what it checks
    set: async (params) => {
      if (!session) throw new Error("no session: call open first");
      const p = params || {};
      if (p.output !== undefined) session.options.diff = p.output === "diff";
      if (p.diff !== undefined) session.options.diff = Boolean(p.diff);
      if (p.diff_lines !== undefined) session.options.diffLines = p.diff_lines;
      if (p.persist_check !== undefined) session.options.persist = p.persist_check ?? args.defaults?.persist;
      if (p.persist_required !== undefined) session.options.persistRequired = Boolean(p.persist_required);
      const { diff, persist } = session.options;
      return { output: diff ? "diff" : "full", persist_check: persist !== false && persist !== "off" };
    },
    // keep what this session did as a workflow (workflows.js): the steps that were asked for, and the controls they landed on
    workflow_save: async (params) => {
      if (!session) throw new Error("no session: call open first");
      if (!params || !params.name) throw new Error("workflow_save needs params.name");
      const failed = session.steps.find((r) => r.status !== "ok" && !r.optional);
      if (failed && !params.allow_failed) throw new Error(`step ${failed.index} (${failed.action}) did not succeed (${failed.reason ? failed.reason.code : failed.status}); a workflow is saved from a session whose steps all worked`);
      if (history.length !== session.steps.length) throw new Error("session history is incomplete. Open a fresh session to record a workflow");
      const scenario = { name: params.name, steps: history.slice() };
      const saved = require("./workflows").save(params.name, scenario, { result: { success: !failed, steps: session.steps, engine: { used: engine.kind } }, description: params.description, overwrite: Boolean(params.overwrite) }, params.dir);
      return { saved: true, name: saved.workflow.name, file: saved.file, steps: history.length, variables: saved.workflow.variables, ...(saved.workflow.secrets_removed ? { secrets_removed: saved.workflow.secrets_removed } : {}) };
    },
    workflow_list: async (params) => ({ workflows: require("./workflows").list(params && params.dir) }),
    observe: async (params) => {
      if (!session) throw new Error("no session: call open first");
      return session.observe({ map: (params && params.map) || "full", maxChars: params && params.max_chars, sizes: !(params && params.sizes === false) });
    },
    extract: async (params) => {
      if (!session) throw new Error("no session: call open first");
      return session.extract(params || {});
    },
    audit: async () => (engine && engine.audit ? engine.audit() : { level: "ok", issues: [] }),
    state: async () => (session ? session.pageState() : { kind: "no_page" }),
    close: async () => {
      await closeAll();
      return { closed: true };
    },
  };
  // MCP cloud checks read a snapshot here. These helpers stay off the
  // JSON-lines protocol so serve never returns raw HTML by accident.
  Object.defineProperties(handlers, {
    snapshot: {
      enumerable: false,
      value: async () => {
        if (!engine) throw new Error("no session: call open first");
        const info = await engine.pageInfo({ title: true });
        const html = !info || info.navigationError ? "" : await engine.call("outerHTML");
        return { url: info?.url || null, title: info?.title || "", html };
      },
    },
    resolveTarget: {
      enumerable: false,
      value: async (target) => {
        if (!engine) throw new Error("no session: call open first");
        return engine.call("resolve", target, { strict: true });
      },
    },
    pressInfo: {
      enumerable: false,
      value: async (target) => {
        if (!engine) throw new Error("no session: call open first");
        return engine.call("cloudPressInfo", target);
      },
    },
  });
  return handlers;
}

const SERVE_METHODS = new Set([
  "open", "step", "set", "workflow_save", "workflow_list", "observe", "extract", "audit", "state", "close",
]);

async function serve(args = {}) {
  const handlers = createHandlers(args);
  const out = (o) => process.stdout.write(stringifyPageData(o) + "\n");
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();
  let exit = false;
  rl.on("line", (line) => {
    if (!line.trim()) return;
    chain = chain.then(async () => {
      if (exit) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch (e) {
        out({ id: null, error: { message: "invalid JSON: " + e.message } });
        return;
      }
      if (!msg || typeof msg.method !== "string") {
        out({ id: msg?.id ?? null, error: { message: "expected an object with a method" } });
        return;
      }
      if (!SERVE_METHODS.has(msg.method)) {
        out({ id: msg.id === undefined ? null : msg.id, error: { message: `unknown method ${msg.method}; methods: ${[...SERVE_METHODS].join(", ")}` } });
        return;
      }
      try {
        out({ id: msg.id === undefined ? null : msg.id, result: await handlers[msg.method](msg.params || {}) });
      } catch (e) {
        out({ id: msg.id === undefined ? null : msg.id, error: { message: String((e && e.message) || e) } });
      }
      if (msg.method === "close" && args.exit_on_close !== "false") {
        exit = true;
        rl.close();
      }
    });
  });
  await new Promise((resolve) => rl.on("close", resolve));
  await chain;
  await handlers.close();
  return 0;
}

module.exports = { serve, createHandlers };
