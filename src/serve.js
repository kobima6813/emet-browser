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
 */
const readline = require("node:readline");
const { Session } = require("./session");

async function serve(args) {
  let engine = null;
  let session = null;
  let layout = null;
  let engineOptions = null;
  const closeAll = async () => {
    if (layout) await layout.close().catch(() => {});
    layout = null;
    if (engine) await engine.close().catch(() => {});
    engine = null;
    session = null;
  };
  const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
  const open = async (params) => {
    await closeAll();
    const kind = params.engine === "chromium" ? "chromium" : "light";
    const Engine = kind === "chromium" ? require("./chromium/engine").ChromiumEngine : require("./light/engine").LightEngine;
    engineOptions = { javascript: params.javascript !== false, userAgent: params.user_agent, dialogs: params.dialogs || "accept", blockTrackers: params.block_trackers !== false, navTimeoutMs: params.nav_timeout_ms || 30000, chromePath: args.chrome };
    engine = new Engine(engineOptions);
    if (engine.start) await engine.start();
    if (params.engine === "auto" && !process.env.EMET_RESTRICTED && require("./chromium/find").findChromium(args.chrome)) {
      layout = new (require("./layout-check").LayoutChecker)({ blockTrackers: params.block_trackers !== false, chromePath: args.chrome });
    }
    session = new Session(engine, { stepTimeoutMs: params.step_timeout_ms || 15000, layout });
    const rec = params.url ? await session.step({ action: "goto", url: params.url }) : null;
    return { engine: kind, layout_checks: layout ? "available" : "not available", step: rec, page: params.url ? await session.observe({ map: params.map || "full" }) : null, fidelity: engine.audit ? await engine.audit() : undefined };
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
    const fresh = new Session(next, { stepTimeoutMs: session.options.stepTimeoutMs });
    try {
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
      if (layout && rec.reason?.code === "frame_input_unsupported") rec = await switchForFrame(params, rec);
      return { step: rec, url: (await engine.pageInfo() || {}).url || null };
    },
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
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();
  let exit = false;
  rl.on("line", (line) => {
    if (!line.trim()) return;
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch (e) {
        out({ id: null, error: { message: "invalid JSON: " + e.message } });
        return;
      }
      const fn = handlers[msg.method];
      if (!fn) {
        out({ id: msg.id === undefined ? null : msg.id, error: { message: `unknown method ${msg.method}; methods: ${Object.keys(handlers).join(", ")}` } });
        return;
      }
      try {
        out({ id: msg.id === undefined ? null : msg.id, result: await fn(msg.params || {}) });
      } catch (e) {
        out({ id: msg.id === undefined ? null : msg.id, error: { message: String((e && e.message) || e) } });
      }
      if (msg.method === "close" && args.exit_on_close !== "false") exit = true;
    });
  });
  await new Promise((resolve) => rl.on("close", resolve));
  await chain;
  await closeAll();
  return 0;
}

module.exports = { serve };
