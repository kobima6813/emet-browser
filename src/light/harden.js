"use strict";
/*
 * Optional hardening of the host realm for the light engine.
 *
 * jsdom exposes host functions through its DOM. Replacing the constructor
 * on host function prototypes restricts code generation through these
 * references while allowing jsdom to call Function directly.
 *
 * Light runs page scripts inside the Node process. Use the Chromium engine
 * or an OS-level sandbox for untrusted pages.
 *
 * The CLI applies this at startup. Library users call require("emet-browser").harden() if they want it:
 * it changes a built-in of the whole process, so it is not done behind their back.
 */
let applied = false;
function harden() {
  if (applied) return true;
  // Each replacement keeps the original name, so host code that only looks at `fn.constructor.name`
  // (a common way to detect async functions) still sees "AsyncFunction", "GeneratorFunction", ...
  const kinds = [
    ["Function", Function.prototype],
    ["AsyncFunction", Object.getPrototypeOf(async function () {})],
    ["GeneratorFunction", Object.getPrototypeOf(function* () {})],
    ["AsyncGeneratorFunction", Object.getPrototypeOf(async function* () {})],
  ];
  for (const [name, proto] of kinds) {
    const refuse = {
      [name]() {
        throw new EvalError("code generation through .constructor is disabled (emet hardening)");
      },
    }[name];
    try {
      Object.defineProperty(proto, "constructor", { value: refuse, writable: false, configurable: false, enumerable: false });
    } catch {
      return false;
    }
  }
  applied = true;
  return true;
}
module.exports = { harden, isHardened: () => applied };
