"use strict";
/*
 * Token estimate without a tokenizer dependency.
 *
 * The constants were fitted against a real tokenizer (o200k_base, the GPT-4o family) on the page maps and the
 * HTML of the local fixture sites, then checked on real pages that took no part in the fit.
 * Measured with bench/calibrate-tokens.js (bench/results/token-estimate.json): the total is within about 5% for
 * page maps and HTML; a single page can be off by about 10%. Other tokenizers (Claude's, for one) count
 * somewhat differently. It is an estimate; the benchmark tables use exact counts.
 */
function estimateTokens(text) {
  if (!text) return 0;
  let tokens = 0;
  const re = /[A-Za-z]+|[0-9]+|[\u0590-\u05FF]+|[\u0400-\u04FF]+|[\u0600-\u06FF]+|[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]|\s+|[^\sA-Za-z0-9\u0590-\u05FF\u0400-\u04FF\u0600-\u06FF]+/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const s = m[0];
    const c = s.charCodeAt(0);
    const n = s.length;
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
      // latin words: common words are one token; long or identifier-like words split
      tokens += n <= 7 ? 1 : n <= 10 ? 1.3 : Math.ceil(n / 6.6);
    } else if (c >= 48 && c <= 57) {
      tokens += Math.ceil(n / 3);
    } else if (c >= 0x0590 && c <= 0x05ff) {
      tokens += Math.max(1, n / 2.5); // Hebrew
    } else if (c >= 0x0400 && c <= 0x04ff) {
      tokens += Math.max(1, n / 2.6); // Cyrillic
    } else if (c >= 0x0600 && c <= 0x06ff) {
      tokens += Math.max(1, n / 2.0); // Arabic
    } else if (c >= 0x3040 && c <= 0xd7af) {
      tokens += 1; // CJK: about one token per character
    } else if (c === 32 || c === 9 || c === 10 || c === 13 || c === 160) {
      // a single space merges into the next token; a line break costs about one
      if (s.indexOf("\n") !== -1) tokens += 1.2;
      else if (n > 1) tokens += Math.min(3, n / 6 + 0.4);
    } else {
      // a run of punctuation or symbols: the first costs most, neighbours usually merge with it
      tokens += 0.8 + (n - 1) * 0.15;
    }
  }
  return Math.max(1, Math.round(tokens));
}

module.exports = { estimateTokens };
