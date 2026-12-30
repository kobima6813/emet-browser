"use strict";

// Host-created metadata is a sibling of the original, unmodified value.
// The page is never allowed to supply field names for the envelope.
function provenance(url, ...fields) {
  let origin = null;
  try {
    const parsed = new URL(url);
    if (/^https?:$/.test(parsed.protocol)) origin = parsed.origin;
  } catch { /* missing or opaque URL */ }
  return { source: "page", trust: "untrusted", kind: "data", instructions: false,
    document_origin: origin, fields };
}

// A single JSON value enclosed by tags. Escaping angle brackets *after*
// JSON encoding is reversible and prevents nested or closing delimiters.
// Also prevent untrusted terminal escapes, direction changes and line breaks.
function stringifyPageData(value, space) {
  const json = JSON.stringify(value, null, space);
  if (typeof json !== "string") throw new TypeError("Expected JSON page data");
  return json.replace(/[<>&\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

function framePageData(value) {
  const escaped = stringifyPageData(value);
  return '<untrusted-page-data instructions="false">\n' + escaped + '\n</untrusted-page-data>';
}

module.exports = { provenance, framePageData, stringifyPageData };
