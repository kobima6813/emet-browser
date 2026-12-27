"use strict";
/*
 * Start the fixture server in its own process and return its address.
 *
 * Test and benchmark scripts must not run the server inside the process that runs the light engine: a page
 * that makes a synchronous request blocks that process until the answer arrives, so a server living in the
 * same process could never answer.
 */
const { spawn } = require("node:child_process");
const path = require("node:path");

function startFixtures() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, "server.js"), "0"], { stdio: ["ignore", "pipe", "inherit"] });
    let buf = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("fixture server did not start"));
    }, 15000);
    child.stdout.on("data", (d) => {
      buf += String(d);
      const m = /FIXTURES_URL=(\S+)/.exec(buf);
      if (!m) return;
      clearTimeout(timer);
      resolve({
        base: m[1],
        pid: child.pid,
        stop: () =>
          new Promise((done) => {
            if (child.exitCode !== null) return done();
            child.once("exit", () => done());
            child.kill();
          }),
      });
    });
    child.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

module.exports = { startFixtures };
