"use strict";

// Race a protocol call or cleanup against a deadline. Always release the timer
// when the operation wins, so a library caller can exit as soon as it is done.
async function withTimeout(operation, ms, fallback) {
  let timer;
  try {
    return await Promise.race([operation, new Promise(resolve => { timer = setTimeout(resolve, ms, fallback); })]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { withTimeout };
