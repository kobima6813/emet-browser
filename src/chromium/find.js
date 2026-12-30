"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const MAC_APPS = ["Google Chrome", "Chromium", "Google Chrome for Testing", "Google Chrome Beta", "Google Chrome Canary", "Microsoft Edge"];

function executable(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

// Generate lazily. Most machines will hit PATH or an installed app before reading any caches.
function* chromiumCandidates({ platform = process.platform, env = process.env, home = os.homedir(), arch = process.arch, readdir = fs.readdirSync } = {}) {
  const win = platform === "win32", mac = platform === "darwin";
  const paths = win ? path.win32 : path.posix;
  const { join } = paths;
  const names = win ? ["chrome.exe", "chromium.exe", "chrome-headless-shell.exe", "msedge.exe"]
    : ["chrome-headless-shell", "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"];
  for (const dir of (env.PATH || env.Path || "").split(paths.delimiter)) {
    const d = win ? dir.replace(/^"(.*)"$/, "$1") : dir;
    if (d) for (const name of names) yield join(d, name);
  }

  const app = (name) => join(name + ".app", "Contents", "MacOS", name);
  const local = win && (env.LOCALAPPDATA || join(home, "AppData", "Local"));
  if (mac) {
    for (const root of ["/Applications", join(home, "Applications")]) {
      for (const name of MAC_APPS) yield join(root, app(name));
    }
  } else if (win) {
    const roots = new Set([env.ProgramW6432, env.ProgramFiles || env.PROGRAMFILES || "C:\\Program Files", env["ProgramFiles(x86)"] || env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", local].filter(Boolean));
    for (const rel of ["Google/Chrome/Application/chrome.exe", "Chromium/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"]) {
      for (const root of roots) yield join(root, rel);
    }
  } else if (platform === "linux") {
    yield "/snap/bin/chromium";
    yield "/opt/google/chrome/chrome";
  }

  const cache = join(home, ".cache");
  const playwright = win ? local : mac ? join(home, "Library", "Caches") : env.XDG_CACHE_HOME || cache;
  const puppeteer = env.PUPPETEER_CACHE_DIR || join(cache, "puppeteer");
  const roots = new Set([
    env.PLAYWRIGHT_BROWSERS_PATH !== "0" && env.PLAYWRIGHT_BROWSERS_PATH,
    join(playwright, "ms-playwright"), join(cache, "ms-playwright"),
    join(puppeteer, "chrome"), join(puppeteer, "chrome-headless-shell"),
  ].filter(Boolean));
  const rels = win ? ["chrome-win64/chrome.exe", "chrome-win/chrome.exe", "chrome-headless-shell-win64/chrome-headless-shell.exe", "chrome-win/headless_shell.exe"]
    : mac ? [
      join("chrome-mac", app("Chromium")), "chrome-mac/headless_shell",
      ...[arch === "arm64" ? "arm64" : "x64", arch === "arm64" ? "x64" : "arm64"].flatMap((cpu) => [
        join("chrome-mac-" + cpu, app("Google Chrome for Testing")), join("chrome-mac-" + cpu, app("Chromium")),
        "chrome-headless-shell-mac-" + cpu + "/chrome-headless-shell",
      ]),
    ] : ["chrome-linux/headless_shell", "chrome-linux64/chrome", "chrome-linux/chrome", "chrome-headless-shell-linux64/chrome-headless-shell"];
  for (const root of roots) {
    let entries;
    try {
      entries = readdir(root).sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
    } catch {
      continue;
    }
    for (const e of entries) for (const rel of rels) yield join(root, e, rel);
  }
}

let cached;
/** Locate Chromium without starting a process. An explicit path is authoritative. */
function findChromium(explicit) {
  if (explicit) return executable(explicit) ? explicit : null;
  for (const key of ["EMET_CHROME", "CHROME_PATH", "CHROME_BIN", "PUPPETEER_EXECUTABLE_PATH"]) {
    if (process.env[key] && executable(process.env[key])) return process.env[key];
  }
  if (cached && executable(cached)) return cached;
  for (const candidate of chromiumCandidates()) {
    if (executable(candidate)) return (cached = candidate);
  }
  return null;
}

module.exports = { findChromium, chromiumCandidates };
