"use strict";

/*
 * A document Chrome lets the parent read is already traversed by the normal
 * agent. For opaque children, run the same agent in the child's own default
 * execution context. Only the controller sees the combined results. Never
 * grant the parent access, relax site isolation, or send input a second time.
 */
const { classifyPage } = require("../navigation-state");
const RANGE = 1000000;
const INACCESSIBLE = "frame_inaccessible";
const inaccessible = (message = "Chromium could not inspect this frame or its browsing context has changed") =>
  ({ ok: false, code: INACCESSIBLE, message });

const attach = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
const refOf = (target) => {
  if (typeof target === "number") return target;
  if (typeof target === "string") return Number(/^(?:@|ref=)(\d+)$/.exec(target.trim())?.[1]);
  return Number(target?.ref);
};

class Frames {
  constructor(engine, source) {
    this.engine = engine;
    this.source = source;
    this.sessions = new Set([engine.sid]);
    this.contexts = new Map();
    this.parents = new Map();
    this.serial = 0;
    this.active = null;
    const cdp = engine.cdp;
    cdp.on("Page.frameAttached", ({ frameId, parentFrameId }, sid) => {
      if (this.sessions.has(sid)) this.parents.set(frameId, parentFrameId);
    });
    cdp.on("Page.frameNavigated", ({ frame }, sid) => {
      if (!this.sessions.has(sid)) return;
      if (frame.parentId) this.parents.set(frame.id, frame.parentId);
      if (frame.id === engine.mainFrame) {
        // A prior document can be kept in the back/forward cache without
        // detach events for every descendant. Never resolve against its tree.
        this.active = this.innerLines = this.outerLines = null;
        this.parents.clear();
        for (const id of this.contexts.keys()) if (id !== engine.mainFrame) this.contexts.delete(id);
      } else if (frame.id === this.active && frame.unreachableUrl) this.block("Chromium blocked navigation inside the frame");
    });
    cdp.on("Runtime.executionContextCreated", ({ context }, sid) => {
      const { isDefault, frameId } = context.auxData || {};
      if (!this.sessions.has(sid) || !isDefault || !frameId) return;
      this.contexts.set(frameId, { frameId, sid, id: context.id, unique: context.uniqueId, base: ++this.serial * RANGE });
    });
    const forget = (sid, id) => {
      for (const [key, ctx] of this.contexts) if (sid === ctx.sid && (!id || ctx.id === id)) this.contexts.delete(key);
    };
    cdp.on("Runtime.executionContextDestroyed", (p, sid) => forget(sid, p.executionContextId));
    cdp.on("Runtime.executionContextsCleared", (_, sid) => forget(sid));
    cdp.on("Target.detachedFromTarget", ({ sessionId }) => {
      this.sessions.delete(sessionId);
      forget(sessionId);
    });
    const remove = frameId => {
      this.parents.delete(frameId);
      this.contexts.delete(frameId);
      for (const [child, parent] of this.parents) if (parent === frameId) remove(child);
    };
    cdp.on("Page.frameDetached", ({ frameId, reason }) => {
      if (reason !== "swap") remove(frameId); // process swap keeps the same frame
    });
    cdp.on("Log.entryAdded", ({ entry }, sid) => {
      if (!this.sessions.has(sid) || entry.level !== "error" || entry.source !== "security") return;
      // Log.enable can replay old entries in a newly attached renderer.
      if (!this.actionStart || entry.timestamp < this.actionStart) return;
      // A sandboxed form may instead preventDefault() and handle the action
      // with JS. Report a restriction only when Chrome actually enforces it.
      if (/sandbox/i.test(entry.text) && /blocked form submission|unsafe attempt to initiate navigation|blocked opening/i.test(entry.text)) {
        this.block("The frame sandbox blocked " + (/form submission/i.test(entry.text) ? "form submission (allow-forms is missing)" : "navigation"));
      }
    });
  }
  block(text) {
    this.engine._log("notes", { type: "frame-inaccessible", text });
  }
  async watch(sid, target, blockedURLs) {
    const send = (method, params) => this.engine.cdp.send(method, params, sid);
    this.sessions.add(sid);
    if (target.parentFrameId) this.parents.set(target.targetId, target.parentFrameId);
    try {
      await Promise.allSettled([
        send("Page.enable"), send("Runtime.enable"), send("Log.enable"), send("Network.enable"),
        send("Page.addScriptToEvaluateOnNewDocument", { source: this.source, runImmediately: true }),
        send("Target.setAutoAttach", attach),
        send("Network.setBypassServiceWorker", { bypass: true }),
        ...(blockedURLs ? [send("Network.setBlockedURLs", { urls: blockedURLs })] : []),
        ...(this.engine.userAgent ? [send("Emulation.setUserAgentOverride", { userAgent: this.engine.userAgent })] : []),
      ]);
      await send("Runtime.runIfWaitingForDebugger");
    } catch {
      this.block("could not initialize frame");
    }
  }

  // Resolve the embedding element in the parent session. Its bounding box,
  // borders, scaling, scroll position and hit-test all belong to the parent.
  async owner(frameId, point) {
    const parent = this.contexts.get(this.parents.get(frameId));
    if (!parent) return inaccessible();
    const send = (method, params) => this.engine.cdp.send(method, params, parent.sid);
    let objectId;
    try {
      const { backendNodeId } = await send("DOM.getFrameOwner", { frameId });
      const { object } = await send("DOM.resolveNode", { backendNodeId, executionContextId: parent.id });
      objectId = object.objectId;
      if (!objectId) return inaccessible();
      const { result } = await send("Runtime.callFunctionOn", {
        objectId, returnByValue: true, arguments: [{ value: point || null }],
        functionDeclaration: `function(point) {
          let w = window;
          if (!point) while (w.frameElement) w = w.parent;
          return w.__emet_a.frameOwner(this, point);
        }`,
      });
      return result.value || inaccessible();
    } catch {
      return inaccessible();
    } finally {
      if (objectId) send("Runtime.releaseObject", { objectId }).catch(() => {});
    }
  }

  async project(ctx, point) {
    let id = ctx.frameId;
    while (id && id !== this.engine.mainFrame) {
      point = await this.owner(id, point);
      if (!point.ok) return point;
      id = this.parents.get(id);
    }
    return id ? point : inaccessible();
  }

  async initialize(ctx) {
    if (ctx.initialized) return;
    const info = await this.engine._invoke(ctx, "frameInit", ctx.base);
    ctx.blocked = info.blocked;
    ctx.initialized = true;
  }

  // Refresh visibility whenever looking for targets. Keep inaccessible hosts
  // distinct from known-visible documents in which nothing matched.
  async list() {
    const frames = [...this.parents.keys()];
    const views = await Promise.all(frames.map(async (frameId) => {
      const owner = await this.owner(frameId);
      const ctx = this.contexts.get(frameId);
      const item = { frameId, owner, ctx };
      if (owner.ok && !owner.local && ctx) {
        ctx.noScripts = owner.sandbox !== null && !/\ballow-scripts\b/i.test(owner.sandbox);
        try {
          await this.initialize(ctx);
        } catch {
          item.ctx = null;
        }
      }
      return item;
    }));
    const index = new Map(views.map(v => [v.frameId, v]));
    const visible = [];
    let blocked = false;
    for (const view of views) {
      const { frameId, ctx, owner } = view;
      let parent = this.parents.get(frameId);
      let hidden = owner.code === "not_visible";
      while (parent && parent !== this.engine.mainFrame) {
        const ancestor = index.get(parent)?.owner;
        if (!ancestor?.ok) hidden = true;
        if (!ancestor?.local && !view.host) view.host = parent;
        parent = this.parents.get(parent);
      }
      if (hidden || owner.local) continue;
      if (!owner.ok || !ctx || ctx.blocked) { blocked = true; continue; }
      visible.push(view);
    }
    return { visible, blocked };
  }
  async collect(name, args) {
    const { visible, blocked } = await this.list();
    const results = await Promise.all(visible.map(async (view) => {
      try {
        return { ...view, value: await this.engine._invoke(view.ctx, name, ...args) };
      } catch {
        return null; // the document navigated or detached while being read
      }
    }));
    return { results: results.filter(Boolean), blocked: blocked || results.includes(null) };
  }

  async snapshot(options) {
    const args = [{ ...options, frameSlots: true }];
    const [root, { results }] = await Promise.all([this.engine._invoke(null, "snapshot", ...args), this.collect("snapshot", args)]);
    const render = (snap, host) => {
      const lines = snap.text.split("\n");
      for (const { slot, at, title } of snap.slots || []) {
        const child = results.find(v => v.host === host && v.owner.slot === slot);
        if (!child) { lines[at] = "[frame" + title + " inaccessible]"; continue; }
        lines[at] = "[frame" + title + "]\n" + render(child.value, child.frameId) + "\n[/frame]";
        root.interactive += child.value.interactive;
        root.truncated ||= child.value.truncated;
      }
      return lines.join("\n");
    };
    root.text = render(root);
    if (options?.maxChars > 0 && root.text.length > options.maxChars) {
      const end = root.text.lastIndexOf("\n", options.maxChars);
      root.text = root.text.slice(0, Math.max(0, end)) + "\n… [map truncated at " + options.maxChars + " chars]";
      root.truncated = true;
    }
    delete root.slots;
    root.lines = root.text ? root.text.split("\n").length : 0;
    return root;
  }

  async resolve(target, options = {}) {
    this.active = this.innerLines = this.outerLines = null;
    const ref = refOf(target);
    const invoke = (ctx, ...args) => this.engine._invoke(ctx, "resolve", ...args);
    const use = (ctx, result) => {
      if (ctx && result.ok) {
        this.active = ctx.frameId;
        this.activeRef = result.ref;
        result.inFrame = true;
      }
      return result;
    };
    if (ref) {
      if (ref < RANGE) return invoke(null, target, options);
      const ctx = this.byRef(ref);
      if (!ctx) return { ok: false, code: "stale_reference", message: "the frame document has changed; take a new snapshot" };
      return use(ctx, await invoke(ctx, target, options).catch(() => inaccessible()));
    }
    const count = { ...options, countCandidates: true };
    const [first, { results, blocked }] = await Promise.all([invoke(null, target, count), this.collect("resolve", [target, count])]);
    let choices = [{ ctx: null, value: first }, ...results].filter(r => r.value.ok);
    if (!choices.length) {
      if (blocked && ["not_found", "scope_not_found"].includes(first.code)) return inaccessible("Chromium could not load or inspect an embedded frame. The target was absent from the readable documents");
      return first;
    }
    if (choices.some(r => !r.value.hidden)) choices = choices.filter(r => !r.value.hidden);
    if (choices.some(r => r.value.enabled)) choices = choices.filter(r => r.value.enabled);
    const total = choices.reduce((n, r) => n + r.value.count, 0);
    let nth = target?.nth;
    if (nth === undefined && total > 1 && (options.strict || target?.strict)) {
      return { ok: false, code: "ambiguous_target", message: total + " elements match " + JSON.stringify(target), matched: total, candidates: choices.map(r => r.value.first).slice(0, 6) };
    }
    if (nth !== undefined) nth = Number(nth) < 0 ? total + Number(nth) : Number(nth);
    for (const { ctx, value } of choices) {
      if (nth !== undefined && nth >= value.count) { nth -= value.count; continue; }
      if (nth < 0) break;
      const result = nth === undefined ? value.candidate : await invoke(ctx, { ...target, nth }, options).catch(() => inaccessible());
      if (total > 1 && result.ok) {
        result.matched = total;
        if (nth === undefined) result.warning = total + " elements match; used the first. Add nth or a narrower target.";
      }
      return use(ctx, result);
    }
    return { ok: false, code: "not_found", message: "nth=" + target.nth + " but only " + total + " match", matched: total };
  }

  byRef(ref) {
    if (ref >= RANGE) for (const ctx of this.contexts.values()) if (ref >= ctx.base && ref < ctx.base + RANGE) return ctx;
    return null;
  }

  async extract(spec) {
    const [out, { results, blocked }] = await Promise.all([this.engine._invoke(null, "extract", spec), this.collect("extract", [spec])]);
    for (const [key, entry] of Object.entries(out)) {
      const rule = spec[key] ?? spec;
      const values = [entry, ...results.map(r => r.value[key])].filter(v => v?.found);
      if (!values.length) {
        if (blocked && !entry.error && !entry.reason) {
          entry.reason = INACCESSIBLE;
          entry.error = "Chromium could not inspect an embedded frame and found no match in the readable documents";
        }
        continue;
      }
      if (rule.count || rule.exists) {
        const count = values.reduce((n, v) => n + (v.count || 0), 0);
        out[key] = { found: true, count, value: rule.count ? count : count > 0 };
      } else if (rule.page_text) out[key] = { ...values[0], value: values.map(v => v.value).join("\n") };
      else if ((rule.all || rule.links) && values.every(v => Array.isArray(v.value))) {
        const value = values.flatMap(v => v.value);
        out[key] = { found: true, count: values.reduce((n, v) => n + v.count, 0), value: rule.limit ? value.slice(0, rule.limit) : value };
      } else out[key] = values[0];
    }
    return out;
  }

  // Verify both the child and the outer page, which can respond to postMessage.
  // Deliberately leave other frames out of the action's evidence.
  async pair(name, args, ctx) {
    if (name === "noticesFor" || name === "marksFor") {
      // Only send a line back to the document it came from. Page scripts
      // can observe calls made in their execution context.
      const read = (world, lines) => this.engine._invoke(world, name, args[0].map(text =>
        lines?.some(line => line.includes(text)) ? text : "")).catch(() => []);
      const [outer, inner] = await Promise.all([read(null, this.outerLines), read(ctx, this.innerLines)]);
      return args[0].map((_, i) => inner[i] && inner[i].found !== false ? inner[i] : outer[i]);
    }
    const [outer, inner] = await Promise.all([this.engine._invoke(null, name, ...args), this.engine._invoke(ctx, name, ...args).catch(() => null)]);
    if (!inner) return outer;
    if (name === "busy") return [...outer, ...inner];
    return this.merge(outer, inner);
  }
  merge(outer, inner) {
    this.outerLines = outer.lines;
    this.innerLines = inner.lines;
    return { ...inner, lines: [...outer.lines, ...inner.lines], errors: [...outer.errors, ...inner.errors],
      notices: { list: [...outer.notices.list, ...inner.notices.list] }, storage: outer.storage + "|" + inner.storage,
      loginForm: inner.loginForm || outer.loginForm, outage: inner.outage || outer.outage };
  }

  async call(name, args) {
    const invoke = (ctx = null) => this.engine._invoke(ctx, name, ...args);
    if (name === "resolve") return this.resolve(...args);
    if (name === "snapshot") return this.snapshot(...args);
    if (name === "extract") return this.extract(...args);
    if (name === "hasText") return await invoke() || (await this.collect(name, args)).results.some(r => r.value);
    const active = this.contexts.get(this.active);
    if (active && ["busy", "probe", "noticesFor", "marksFor"].includes(name)) return this.pair(name, args, active);
    const ref = name === "helper" ? (args[0] === "scrollPage" ? args[1]?.ref : args[1]) : args[0];
    if (typeof ref !== "number" || ref < RANGE) return invoke();
    const ctx = this.byRef(ref);
    if (!ctx) {
      if (name === "checkAction") return { check: inaccessible() };
      return name === "state" ? { connected: false } : null;
    }
    if (name === "checkAction") {
      const pre = await this.engine._invoke(ctx, name, ref, args[1], { ...args[2], noScripts: ctx.noScripts }).catch(() => ({ check: inaccessible() }));
      if (!pre.check.ok) return pre;
      if (pre.check.x !== undefined) pre.check = await this.project(ctx, pre.check);
      if (pre.check.ok) {
        const outer = await this.engine._invoke(null, "probe", args[2]?.probe);
        pre.probe = this.merge(outer, pre.probe);
        pre.busy = [...await this.engine._invoke(null, "busy"), ...pre.busy];
      }
      return pre;
    }
    const value = await invoke(ctx);
    if (name === "helper" && args[0] === "point" && value) {
      const pt = await this.project(ctx, value);
      return pt.ok ? pt : null;
    }
    return value;
  }

  async record(method, read) {
    const ctx = this.contexts.get(this.active);
    if (method === "start") this.beforeAction = ctx;
    if (method === "stop" && !ctx && this.parents.has(this.active)) {
      this.block("Chromium lost access to the target frame before its response could be verified");
    }
    if (!ctx) return read();
    if (method === "stop" && this.beforeAction && ctx !== this.beforeAction) {
      // The child, not the main page, navigated. Keep the top-level URL
      // unchanged while applying the normal wall and error-page checks.
      try {
        await this.initialize(ctx);
        if (ctx.blocked) this.block("Chromium blocked navigation inside the frame");
        else {
          const signals = await this.engine._invoke(ctx, "pageSignals", {});
          const state = classifyPage({}, signals);
          if (state.kind === "blocked" || state.kind === "error") {
            this.engine._log("notes", { type: "frame-failure", code: state.kind === "blocked" ? "blocked_page" : "error_page",
              text: "The frame reached " + state.reason + (state.detail ? ": " + state.detail : "") });
          }
        }
      } catch {
        this.block("Chromium could not verify the frame's new document");
      }
    }
    const [outer, inner] = await Promise.all([read(), read(ctx)]);
    if (inner == null) return outer;
    if (outer == null) return inner;
    if (method === "stop") {
      if (ctx.noScripts && ctx === this.beforeAction && !inner.invalid?.length) {
        const invalid = await this.engine._invoke(ctx, "frameValidation", this.activeRef).catch(() => null);
        if (invalid) inner.invalid = [invalid];
      }
      for (const key of ["texts", "gone", "invalid", "notices", "replacements", "revealed"]) outer[key] = [...(outer[key] || []), ...(inner[key] || [])];
      outer.restoredField ||= inner.restoredField;
      return outer;
    }
    if (method === "pulse") return {
      seq: outer.seq.endsWith("|complete") ? outer.seq + ";" + inner.seq : outer.seq,
      due: outer.due < 0 ? inner.due : inner.due < 0 ? outer.due : Math.min(outer.due, inner.due),
    };
    if (method === "dueOwn") return outer < 0 ? inner : inner < 0 ? outer : Math.min(outer, inner);
    return outer;
  }
}

module.exports = { Frames, attach };
