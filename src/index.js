"use strict";
/* Library entry point. Run node with --experimental-vm-modules so pages that use ES modules work. */
const { runScenario, runOnce, parseScenario, VERSION } = require("./runner");
const { Session, normalizeStep } = require("./session");
const { estimateTokens } = require("./tokens");
const { classifyPage } = require("./classify");
module.exports = {
  VERSION,
  runScenario,
  runOnce,
  parseScenario,
  Session,
  normalizeStep,
  estimateTokens,
  classifyPage,
  /** Optional host hardening for the light engine (the CLI applies it by default). See src/light/harden.js. */
  harden: () => require("./light/harden").harden(),
  get LightEngine() {
    return require("./light/engine").LightEngine;
  },
  get ChromiumEngine() {
    return require("./chromium/engine").ChromiumEngine;
  },
};
