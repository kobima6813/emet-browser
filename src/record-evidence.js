"use strict";

// An endpoint change alone says nothing about the record. Keep the parent
// route (including tenant IDs) and compare only recognizable identifiers.
const OPERATION = /^(edit|view|show|details?|read|load|get|save|write|update|amend|patch)$/i;
const GENERIC = /^(record|entity|row|item)?$/;
const singular = s => s.toLowerCase().replace(/([^s])s$/, "$1");

function identifier(value) {
  if (typeof value !== "string") return;
  if (/^\d{1,40}$/.test(value)) return value.replace(/^0+(?=\d)/, "");
  // Human-readable identifiers like note-81 compare only with other
  // identifiers in that series, never with an arbitrary endpoint name.
  if (/^[a-zA-Z]{1,16}[-_]?\d{1,20}$/.test(value)) return value.toLowerCase();
  if (/^(?:[a-f0-9]{24}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(value))
    return value.toLowerCase();
}

function idType(id) {
  if (/^\d+$/.test(id)) return "decimal";
  if (id.length === 36 && id.includes("-")) return "uuid";
  if (/^[a-f0-9]{24}$/.test(id)) return "hex";
  return "series:" + id.replace(/\d+$/, "");
}

function endpoint(raw) {
  const url = URL.parse(raw);
  if (!url) return;
  const parts = url.pathname.replace(/\.(?:html?|json|php)$/i, "").split("/").filter(Boolean);
  if (parts[0] === "api") parts.shift();
  if (/^v\d+$/i.test(parts[0])) parts.shift();
  if (OPERATION.test(parts.at(-1))) parts.pop();
  let id = identifier(parts.at(-1));
  if (id) parts.pop();
  if (OPERATION.test(parts.at(-1))) parts.pop();
  if (OPERATION.test(parts[0])) parts.shift();

  let kind = singular(parts.pop() || "");
  for (const [key, value] of url.searchParams) {
    const match = /^(?:id|([a-z]+)(?:[_-]id|Id|ID))$/.exec(key);
    if (!match) continue;
    // A second ID or a parent/filter parameter isn't a unique target.
    if (id) return;
    id = identifier(value);
    if (!id) return;
    const type = match[1];
    if (type && !GENERIC.test(type)) {
      if (kind && kind !== type) return;
      kind = type;
    }
  }
  return { origin: url.origin, scope: [...parts, kind].join("/"), kind, id };
}

// Only corroborates repeated *old values* in the very same field. The
// caller independently checks for matching edits and formatting changes.
function wrongRecord(seen, writes, edit, fresh) {
  if (writes.length !== 1 || writes[0].inFrame || !/^(POST|PUT|PATCH)$/i.test(writes[0].method)) return false;
  const target = endpoint(writes[0].url);
  const page = endpoint(seen.url);
  if (!target?.id || page?.origin !== target.origin) return false;
  // A related record loaded into a sidebar may have a different identity
  // from the editor. Do not override an incompatible document route.
  if (page.scope !== target.scope && (page.id || page.kind === target.kind)) return false;
  const ids = new Set();
  const include = source => {
    if (source?.id && source.origin === target.origin && source.scope === target.scope)
      ids.add(source.id);
  };
  include(page);
  for (const url of seen.reads || []) include(endpoint(url));

  const before = edit.record, after = fresh.record;
  if (before || after) {
    const id = identifier(before?.id);
    if (!id || id !== identifier(after?.id) || before.kind !== after.kind) return false;
    // A generic data-id can belong to a different collection. Require a
    // matching editor route, a read of the collection or an explicit kind.
    if (!before.kind || singular(before.kind) !== target.kind) {
      if (!GENERIC.test(before.kind) || (page.scope !== target.scope && !ids.size)) return false;
    }
    ids.add(id);
  }
  if (ids.size !== 1 || ids.has(target.id)) return false;
  // An external key and a database key can refer to the same record.
  const [displayed] = ids;
  return idType(displayed) === idType(target.id);
}

module.exports = { wrongRecord };
