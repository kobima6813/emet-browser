"use strict";
/* Soak test: many navigations and actions in ONE process. Looks for crashes, leaks and drift.
 *   node --experimental-vm-modules --expose-gc bench/soak.js [iterations]                                        */
const { startFixtures } = require("../fixtures/start");
const { LightEngine } = require("../src/light/engine");
const { Session } = require("../src/session");
const N = Number(process.argv[2]) || 300;
startFixtures().then(async (fixtures) => {
  const base = fixtures.base;
  const eng = new LightEngine();
  const session = new Session(eng);
  const paths = ["/docs/pricing", "/shop/", "/react/", "/vue/", "/svelte/", "/alpine/", "/htmx/", "/wc/", "/dyn/fetch-table", "/dyn/jquery", "/trap/overlay", "/shop/p/3"];
  const heap = [];
  let failed = 0, steps = 0;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) {
    const p = paths[i % paths.length];
    const r = await session.step({ goto: base + p });
    steps++;
    if (r.status !== "ok") failed++;
    if (p === "/react/") { const s = await session.step({ fill: { target: { label: "Filter tasks" }, value: "report" } }); steps++; if (s.status !== "ok") failed++; }
    if (p === "/svelte/") { const s = await session.step({ click: { role: "button", name: "Count a visitor" } }); steps++; if (s.status !== "ok") failed++; }
    if (p === "/shop/") { const s = await session.step({ click: { role: "link", name: "Next" } }); steps++; if (s.status !== "ok") failed++; }
    await session.observe({});
    if ((i + 1) % 50 === 0) {
      // Native wrappers (contexts, modules) are released over several collections with event-loop turns in
      // between, so collect three times with a pause before reading the heap.
      for (let k = 0; k < 3 && global.gc; k++) { await new Promise((r) => setTimeout(r, 10)); global.gc(); }
      const m = process.memoryUsage();
      heap.push(Math.round(m.heapUsed / 1048576));
      console.log(`after ${String(i + 1).padStart(4)} navigations: heapUsed ${Math.round(m.heapUsed / 1048576)}MB rss ${Math.round(m.rss / 1048576)}MB  steps ${steps} failed ${failed}  ${Math.round((performance.now() - t0) / (i + 1))}ms/nav`);
    }
  }
  session.steps.length = 0;
  const result = { navigations: N, steps, failed, heap_mb_samples: heap, heap_growth_mb_last_vs_first: heap[heap.length - 1] - heap[0], ms_per_navigation: Math.round((performance.now() - t0) / N), total_s: +((performance.now() - t0) / 1000).toFixed(1), node: process.version };
  try { require("node:fs").writeFileSync(require("node:path").join(__dirname, "results", "soak.json"), JSON.stringify(result, null, 2)); } catch {}
  console.log(JSON.stringify({ navigations: N, steps, failed, heap_mb_samples: heap, heap_growth_mb_last_vs_first: heap[heap.length - 1] - heap[0], total_s: +((performance.now() - t0) / 1000).toFixed(1) }));
  await eng.close(); await fixtures.stop(); setTimeout(() => process.exit(0), 20);
});
