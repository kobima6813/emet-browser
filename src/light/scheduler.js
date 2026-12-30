"use strict";
/*
 * Virtual-time timer scheduler for one page.
 *
 * Page timers (setTimeout / setInterval / requestAnimationFrame / requestIdleCallback) are owned by this scheduler
 * instead of the Node event loop. That buys three things:
 *   - quiescence is knowable (we can see exactly what the page is still waiting for),
 *   - waiting is fast and deterministic: when the network is idle, virtual time can be advanced straight to the next
 *     timer instead of sleeping (same idea as Chrome's "virtual time budget"),
 *   - nothing keeps running after the page is disposed.
 * Date.now() / performance.now() inside the page follow the same virtual clock, so time-based animations stay coherent.
 */
const MAX_CHAIN_DEPTH = 12; // timers re-armed from timer callbacks deeper than this are treated as background loops
const MAX_INTERVAL_FIRES = 40; // an interval stops holding quiescence back after this many ticks

class Scheduler {
  constructor({ onError, onTimer } = {}) {
    this.offset = 0; // virtual ms added to real time
    this.seq = 0;
    this.timers = new Map();
    this.depth = 0;
    this.root = 0;
    this.fired = 0;
    this.disposed = false;
    this.onError = onError || (() => {});
    this.onTimer = onTimer;
    this.realTimer = null;
    this.running = false;
  }

  now() {
    return performance.now() + this.offset;
  }

  add(fn, delay, { repeat = false, kind = "timeout", ticker = false } = {}) {
    if (this.disposed) return 0;
    let d = Number(delay);
    if (!Number.isFinite(d) || d < 0) d = 0;
    if (d > 2147483647) d = 1;
    // Browsers clamp nested timers to 4ms; a 1ms floor for intervals keeps tight loops from starving the pump.
    if (repeat && d < 4) d = 4;
    const id = ++this.seq;
    // Keep the original timer's identity across repeated ticks and callbacks
    // which arm their own successor (e.g. a news ticker).
    this.timers.set(id, { id, root: this.root || id, fn, due: this.now() + d, period: repeat ? d : 0, kind, ticker, depth: this.depth, fires: 0, seq: id });
    this._arm();
    return id;
  }

  clear(id) {
    if (this.timers.delete(Number(id))) this._arm();
  }

  /** Earliest due time among timers that should hold back quiescence, or null. */
  nextRelevantDue(after = 0, repeatUntil = Infinity, skipTickers = false) {
    let best = null;
    for (const t of this.timers.values()) {
      if (t.root <= after || (skipTickers && t.ticker)) continue;
      if (t.depth > MAX_CHAIN_DEPTH) continue;
      if (t.period && (t.fires >= MAX_INTERVAL_FIRES || (t.fires > 0 && t.due > repeatUntil))) continue;
      if (best === null || t.due < best) best = t.due;
    }
    return best;
  }

  pendingSummary() {
    const out = { total: this.timers.size, relevant: 0, background: 0 };
    for (const t of this.timers.values()) {
      if (t.ticker || t.depth > MAX_CHAIN_DEPTH || (t.period && t.fires >= MAX_INTERVAL_FIRES)) out.background++;
      else out.relevant++;
    }
    return out;
  }

  advance(ms) {
    if (ms > 0) {
      this.offset += ms;
      // A partial explicit wait may end between ticks. The real-time pump
      // must use the new deadline even if runDue() finds nothing yet.
      if (this.realTimer) this._arm();
    }
  }

  /** Run every timer whose virtual due time has passed. Returns the number of callbacks run. */
  runDue(limit = 500) {
    if (this.disposed || this.running) return 0;
    this.running = true;
    let ran = 0;
    try {
      while (ran < limit && !this.disposed) {
        const now = this.now();
        let next = null;
        for (const t of this.timers.values()) {
          if (t.due <= now && (next === null || t.due < next.due || (t.due === next.due && t.seq < next.seq))) next = t;
        }
        if (next === null) break;
        if (next.period) {
          next.fires++;
          next.due = Math.max(next.due + next.period, now);
          next.seq = ++this.seq;
        } else {
          this.timers.delete(next.id);
        }
        const prevDepth = this.depth;
        const prevRoot = this.root;
        this.depth = next.depth + 1;
        this.root = next.root;
        try {
          if (this.onTimer) this.onTimer(next, now);
          else next.fn(now);
        } catch (e) {
          this.onError(e);
        } finally {
          this.depth = prevDepth;
          this.root = prevRoot;
        }
        ran++;
        this.fired++;
      }
    } finally {
      this.running = false;
    }
    if (ran || !this.realTimer) this._arm();
    return ran;
  }

  /** Real-time pump: makes timers fire on schedule even when nobody is awaiting settle(). */
  _arm() {
    if (this.realTimer) {
      clearTimeout(this.realTimer);
      this.realTimer = null;
    }
    if (this.disposed || this.timers.size === 0) return;
    let earliest = Infinity;
    for (const t of this.timers.values()) if (t.due < earliest) earliest = t.due;
    const wait = Math.max(0, Math.min(earliest - this.now(), 2 ** 31 - 1));
    this.realTimer = setTimeout(() => {
      this.realTimer = null;
      this.runDue();
    }, wait);
    if (this.realTimer.unref) this.realTimer.unref();
  }

  dispose() {
    this.disposed = true;
    this.onTimer = null;
    this.timers.clear();
    if (this.realTimer) clearTimeout(this.realTimer);
    this.realTimer = null;
  }
}

module.exports = { Scheduler };
