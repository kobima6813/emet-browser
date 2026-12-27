"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

let cached;
/** Locate a Chromium/Chrome binary. Returns null when none is installed (the light engine still works). */
function findChromium(explicit) {
  if (explicit) return fs.existsSync(explicit) ? explicit : null;
  if (cached !== undefined) return cached;
  const env = process.env.EMET_CHROME || process.env.CHROME_PATH || process.env.CHROME_BIN || process.env.PUPPETEER_EXECUTABLE_PATH;
  if (env && fs.existsSync(env)) return (cached = env);
  const names = ["chrome-headless-shell", "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"];
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      const p = path.join(dir, n);
      try {
        fs.accessSync(p, fs.constants.X_OK);
        return (cached = p);
      } catch {
        /* not here */
      }
    }
  }
  // Playwright / Puppeteer caches
  const roots = [path.join(os.homedir(), ".cache", "ms-playwright"), path.join(os.homedir(), ".cache", "puppeteer", "chrome")];
  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root).sort().reverse();
    } catch {
      continue;
    }
    for (const e of entries) {
      for (const rel of ["chrome-linux/headless_shell", "chrome-linux64/chrome", "chrome-linux/chrome", "chrome-headless-shell-linux64/chrome-headless-shell"]) {
        const p = path.join(root, e, rel);
        if (fs.existsSync(p)) return (cached = p);
      }
    }
  }
  return (cached = null);
}

module.exports = { findChromium };
