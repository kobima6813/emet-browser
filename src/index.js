"use strict";
/* Library entry point. Run node with --experimental-vm-modules so pages that use ES modules work. */
const { runScenario, runOnce, parseScenario, VERSION } = require("./runner");
const { Session, normalizeStep } = require("./session");
const { estimateTokens } = require("./tokens");
const { classifyPage } = require("./navigation-state");
module.exports = {
  VERSION,
  stringifyPageData: require("./page-data").stringifyPageData,
  framePageData: require("./page-data").framePageData,
  runScenario,
  runOnce,
  parseScenario,
  Session,
  normalizeStep,
  estimateTokens,
  classifyPage,
  createCloudClient: require("./cloud").createCloudClient,
  /** The compact form of a result or of one step: the verified verdict and what changed. See src/diff.js. */
  compactResult: (result) => require("./diff").compactResult(result),
  compactStep: (rec) => require("./diff").compactStep(rec),
  /** Saved site workflows: save, load, list, remove, run. See src/workflows.js and docs/SESSION-FEATURES.md. */
  get workflows() {
    return require("./workflows");
  },
  /** Optional host hardening for the light engine (the CLI applies it by default). See src/light/harden.js. */
  harden: () => require("./light/harden").harden(),
  get LightEngine() {
    return require("./light/engine").LightEngine;
  },
  get ChromiumEngine() {
    return require("./chromium/engine").ChromiumEngine;
  },
};
