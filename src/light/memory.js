"use strict";
/*
 * Keeps the memory of a long session bounded.
 *
 * Every page is a whole V8 context. V8 only frees closed contexts in a full collection, and on a machine with
 * a few GB of RAM it does not start one until hundreds of MB of dead pages have piled up (measured during
 * development: 430-720 MB after 240 pages). So after a page is closed we look at the heap, and when it has grown
 * by more than a fixed slack since the last collection we ask V8 for a full collection right away.
 * Measured cost: about 40 ms per collection, once every 25-40 pages (about 2 ms per page).
 *
 * EMET_GC_SLACK_MB sets the slack (default 64); 0 turns this off.
 */
const v8 = require("node:v8");
const vm = require("node:vm");

let gcFn;
function getGc() {
  if (gcFn !== undefined) return gcFn;
  gcFn = null;
  try {
    if (typeof globalThis.gc === "function") gcFn = globalThis.gc;
    else {
      v8.setFlagsFromString("--expose-gc");
      gcFn = vm.runInNewContext("gc");
      v8.setFlagsFromString("--no-expose-gc");
    }
  } catch {
    gcFn = null;
  }
  return gcFn;
}

const slack = (() => {
  const v = Number(process.env.EMET_GC_SLACK_MB);
  return (Number.isFinite(v) && process.env.EMET_GC_SLACK_MB !== undefined ? v : 64) * 1048576;
})();
let floor = 0;
const stats = { collections: 0, ms: 0 };

/** Call after a page (or engine) was closed. Cheap: one heap-statistics read unless a collection is due. */
function pageClosed() {
  if (!slack) return;
  const used = v8.getHeapStatistics().used_heap_size;
  if (!floor || used < floor) {
    floor = used;
    return;
  }
  if (used - floor < slack) return;
  const gc = getGc();
  if (!gc) return;
  const t0 = performance.now();
  gc();
  stats.collections++;
  stats.ms += performance.now() - t0;
  floor = v8.getHeapStatistics().used_heap_size;
}

module.exports = { pageClosed, stats };
