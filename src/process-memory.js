"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);
const linux = process.platform === "linux" && fs.existsSync("/proc/self/status");
const windows = process.platform === "win32";

// Single, locale-independent table for the whole group. No page data is passed to a shell.
function rssFromTable(roots, text, bytes = false) {
  const rss = new Map(), children = new Map();
  for (const row of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(row);
    if (!m || !Number(m[1])) continue;
    const pid = Number(m[1]), parent = Number(m[2]);
    rss.set(pid, Number(m[3]));
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(pid);
  }
  let total = 0;
  const seen = new Set();
  const stack = [...roots];
  while (stack.length) {
    const pid = stack.pop();
    if (seen.has(pid) || !rss.has(pid)) continue;
    seen.add(pid);
    total += rss.get(pid);
    for (const child of children.get(pid) || []) stack.push(child);
  }
  return { count: seen.size, rss: total ? total / (bytes ? 1024 : 1) : null, pss: null };
}

async function systemRss(roots) {
  const options = { encoding: "utf8", timeout: 2500, maxBuffer: 4 * 1024 * 1024, windowsHide: true };
  if (windows) {
    const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const script = 'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize)" }';
    const { stdout } = await run(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], options);
    return rssFromTable(roots, stdout, true);
  }
  const { stdout } = await run("/bin/ps", ["-axo", "pid=,ppid=,rss="], options);
  return rssFromTable(roots, stdout);
}

// Linux can measure proportional memory too. Read only the requested trees on the
// high-frequency RSS path, and include all thread parents for Chromium.
function procMemory(roots, withPss) {
  const children = new Map();
  if (withPss) {
    for (const pid of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        const stat = fs.readFileSync("/proc/" + pid + "/stat", "utf8");
        const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(Number(pid));
      } catch { /* process ended */ }
    }
  }
  const stack = [...roots], seen = new Set();
  let rss = 0, pss = 0, count = 0, complete = withPss;
  while (stack.length) {
    const pid = stack.pop();
    if (!pid || seen.has(pid)) continue;
    seen.add(pid);
    if (withPss) {
      for (const child of children.get(pid) || []) stack.push(child);
    } else {
      try {
        const list = fs.readFileSync("/proc/" + pid + "/task/" + pid + "/children", "utf8");
        for (const child of list.trim().split(/\s+/)) if (child) stack.push(Number(child));
      } catch { /* process ended */ }
    }
    try {
      const m = /^VmRSS:\s+(\d+) kB/m.exec(fs.readFileSync("/proc/" + pid + "/status", "utf8"));
      if (!m) continue;
      rss += Number(m[1]);
      count++;
    } catch { continue; }
    if (withPss) {
      try {
        const m = /^Pss:\s+(\d+) kB/m.exec(fs.readFileSync("/proc/" + pid + "/smaps_rollup", "utf8"));
        if (m) pss += Number(m[1]);
        else complete = false;
      } catch { complete = false; }
    }
  }
  return { count, rss: rss || null, pss: complete && pss ? pss : null };
}

class MemorySampler {
  constructor(roots, { withPss = false, interval = windows ? 2000 : 200 } = {}) {
    this.roots = roots;
    this.withPss = withPss;
    this.last = { count: 0, rss: null, pss: null };
    this.peakRss = this.peakPss = null;
    this.timer = setInterval(() => this.sample(), interval);
    this.timer.unref();
    if (!linux || !withPss) this.sample();
  }

  // Slow system tools never block an action and overlapping ticks share one query.
  sample() {
    if (!this.active) this.active = this._read().finally(() => { this.active = null; });
    return this.active;
  }

  async _read() {
    try {
      const roots = this.roots().filter((pid) => Number.isInteger(pid) && pid > 0);
      if (!roots.length) return;
      const sample = linux ? procMemory(roots, this.withPss) : await systemRss(roots);
      if (!sample.count) return;
      this.last = sample;
      if (sample.rss) this.peakRss = Math.max(this.peakRss || 0, sample.rss);
      if (sample.pss) this.peakPss = Math.max(this.peakPss || 0, sample.pss);
    } catch {
      // Missing tools, permissions or processes must not break browsing or be reported as zero memory.
    }
  }

  stop() {
    clearInterval(this.timer);
    return this.active;
  }
}

function browserMemory(sampler) {
  const own = process.memoryUsage().rss / 1048576;
  const ownPeak = Math.max(own, process.resourceUsage().maxRSS / 1024);
  const { pss, rss, count } = sampler?.last || {};
  const mb = (kb) => kb == null ? null : +(kb / 1024).toFixed(1);
  // Keep the historical controller + browser PSS total on Linux. Name the
  // fallback explicitly so RSS (including shared pages) never masquerades as PSS.
  return {
    rss_mb: +(own + (pss || rss || 0) / 1024).toFixed(1),
    peak_rss_mb: +(ownPeak + ((pss ? sampler.peakPss : sampler?.peakRss) || 0) / 1024).toFixed(1),
    browser_pss_mb: mb(pss),
    browser_peak_pss_mb: mb(sampler?.peakPss),
    browser_rss_mb: mb(rss),
    browser_peak_rss_mb: mb(sampler?.peakRss),
    browser_memory_source: pss ? "pss" : rss ? "rss" : "unavailable",
    controller_rss_mb: +own.toFixed(1),
    processes: (count || 0) + 1,
  };
}

module.exports = { MemorySampler, browserMemory, rssFromTable };
