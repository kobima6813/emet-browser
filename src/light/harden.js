"use strict";
/*
 * Optional hardening of the host realm for the light engine.
 *
 * jsdom's DOM functions are ordinary Node functions, so any page can write
 *     document.createElement.constructor("return process")()
 * and receive Node's `process` object. This closes that well-known one-liner by replacing the `constructor`
 * property of the host's function prototypes. Host code that calls `Function(...)` or `new Function(...)`
 * by name keeps working (jsdom needs that); only the route through `someFunction.constructor` is cut.
 *
 * This is a seat belt, not a sandbox: the light engine runs page scripts inside the Node process and jsdom was
 * never designed as a security boundary. For hostile pages use the Chromium engine or an OS-level sandbox
 * (see docs/SECURITY.md).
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
