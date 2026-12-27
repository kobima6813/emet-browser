"use strict";
/*
 * Layout check for the light engine.
 *
 * The light engine has no geometry. When its CSS analysis cannot rule out that another layer lies over the
 * element about to be clicked, it hands the current page (the DOM as it is now, scripts removed, the target
 * marked) to a Chromium instance and asks one question: does a click at this element reach it?
 *
 *   - the scenario is not replayed and the session stays in the light engine;
 *   - the document is never requested from the server: it is answered locally. Chromium only fetches style
 *     sheets, fonts and images (GET). Scripts, frames, XHR and every other request are refused;
 *   - the browser is started on first use and reused for later checks of the same run.
 */
const { performance } = require("node:perf_hooks");

class LayoutChecker {
  constructor(engineOptions = {}) {
    this.engineOptions = engineOptions;
    this.engine = null;
    this.starting = null;
    this.unavailable = null; // reason, once starting the browser has failed
    this.stats = { checks: 0, clear: 0, obscured: 0, hidden: 0, inconclusive: 0, ms: 0, start_ms: 0 };
  }

  async _engine() {
    if (this.unavailable) throw new Error(this.unavailable);
    if (this.engine) return this.engine;
    if (!this.starting) {
      this.starting = (async () => {
        const t0 = performance.now();
        const { ChromiumEngine } = require("./chromium/engine");
        // no scripts run in a snapshot, so the page is quiet as soon as its style sheets are in
        const engine = new ChromiumEngine({ ...this.engineOptions, snapshotMode: true, dialogs: "dismiss", quietMs: 5 });
        try {
          await engine.start();
        } catch (e) {
          this.unavailable = "the full browser engine could not be started: " + String((e && e.message) || e).slice(0, 160);
          try {
            await engine.close();
          } catch {
            /* nothing to close */
          }
          throw new Error(this.unavailable);
        }
        this.stats.start_ms = Math.round(performance.now() - t0);
        this.engine = engine;
        return engine;
      })();
    }
    return this.starting;
  }

  /**
   * @param {{url: string, html: string}} snapshot from the in-page serializeForLayout()
   * @returns {{verdict: "clear"|"obscured"|"hidden"|"inconclusive", by?: string, message?: string, ms: number}}
   */
  async check(snapshot) {
    const t0 = performance.now();
    const done = (out) => {
      out.ms = Math.round(performance.now() - t0);
      this.stats.checks++;
      this.stats.ms += out.ms;
      this.stats[out.verdict]++;
      return out;
    };
    try {
      const engine = await this._engine();
      const nav = await engine.loadSnapshot(snapshot.url, snapshot.html);
      if (!nav || !nav.committed) return done({ verdict: "inconclusive", message: "the page snapshot did not load in the layout engine" + (nav && nav.error ? ": " + nav.error.message : "") });
      // dialogs that the page opened with showModal(): open them the same way, so that everything else is inert
      await engine.evaluate(`(() => { for (const d of document.querySelectorAll("dialog[data-emet-modal]")) { try { d.removeAttribute("open"); d.showModal(); } catch (e) {} } })()`).catch(() => {});
      const r = await engine.call("resolve", { css: "[data-emet-probe]" }, { allowHidden: true });
      if (!r || !r.ok) return done({ verdict: "inconclusive", message: "the element was not found in the page snapshot" });
      const chk = await engine.call("check", r.ref, "click", {});
      if (chk.ok) return done({ verdict: "clear" });
      if (chk.code === "obscured") return done({ verdict: "obscured", by: chk.by, message: chk.message });
      if (chk.code === "not_visible") return done({ verdict: "hidden", message: chk.message });
      return done({ verdict: "inconclusive", message: `the layout engine could not place the element (${chk.code}: ${chk.message})` });
    } catch (e) {
      return done({ verdict: "inconclusive", message: String((e && e.message) || e).slice(0, 200) });
    }
  }

  async memory() {
    try {
      return this.engine && typeof this.engine.memory === "function" ? await this.engine.memory() : null;
    } catch {
      return null;
    }
  }

  async close() {
    const engine = this.engine || (this.starting ? await this.starting.catch(() => null) : null);
    this.engine = null;
    this.starting = null;
    if (engine) {
      try {
        await engine.close();
      } catch {
        /* already gone */
      }
    }
  }
}

module.exports = { LayoutChecker };
