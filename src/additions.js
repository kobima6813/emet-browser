"use strict";

// A cleared entry box cannot confirm or refute an insertion. Compare the
// collection that gained the item, keeping the item text private.
const unknown = { found: [], missing: [], complete: false };
const uncertain = { inconclusive: true };

function partialView(url) {
  const u = URL.parse(url);
  if (!u || /\/(?:page|offset|limit|cursor)\/\d+/i.test(u.pathname)) return true;
  const restricted = /^(?:page|pg|p|q|query|search|filters?|view|tab|offset|start|limit|cursor|take|skip|before|after|per[_-]?page|page[_-]?(?:size|number|token))(?:\[|$)/i;
  return [...u.searchParams.keys()].some(k => restricted.test(k)) ||
    u.hash.split(/[?#&]/).some(pair => restricted.test(pair.split("=")[0]));
}

function unique(groups, key) {
  const matches = groups.filter(g => g.key === key);
  return matches.length === 1 ? matches[0] : null;
}

// Rows are sorted in each snapshot. Keep duplicate counts, and allow the
// server to sort the new item into a different position.
const same = (a, b) => a.length === b.length && a.every((row, i) => row === b[i]);
function contains(row, value) {
  const pos = row.indexOf(value);
  return pos >= 0 && !/[\p{L}\p{N}]$/u.test(row.slice(0, pos)) &&
    !/^[\p{L}\p{N}]/u.test(row.slice(pos + value.length));
}
function added(rows, old, value) {
  return rows.length === old.length + 1 && same(old, rows.filter(row => !contains(row, value)));
}

function detectAddition(edits, ctx, live, writes = []) {
  const { before, after } = ctx;
  if (edits.length !== 1 || !before || before.url !== after?.url ||
      (!before.collections && !after.collections)) return null;
  const edit = edits[0];
  const value = edit.value.replace(/[\s\u200b]+/g, " ").trim().toLowerCase();
  if (!value || edit.role !== "textbox" || live.get(edit.key)?.value !== "") return null;
  // Do not fall back to interpreting a blank add control as a lost field.
  const prior = before.collections, current = after.collections;
  if (!prior?.groups || !current?.groups || prior.partial || current.partial ||
      partialView(before.url) || writes.some(w => partialView(w.url))) return uncertain;
  const changes = current.groups.filter(g => g.rows.some(row => contains(row, value)));
  if (!changes.length) return edit.initial === "" ? uncertain : null;
  if (changes.length !== 1) return uncertain;
  const { key, rows } = changes[0];
  const old = unique(prior.groups, key)?.rows;
  if (!old || !unique(current.groups, key) || !added(rows, old, value)) return uncertain;
  return { key, old, value, field: edit.key, urls: writes.map(w => w.url) };
}

function compareAddition(addition, seen) {
  const { key, old, value, field, urls } = addition;
  const list = seen.collections;
  const input = unique(seen.fields, field);
  if (!list?.groups || list.partial || seen.reads?.some(partialView) || input?.value !== "") return unknown;
  const rows = unique(list.groups, key)?.rows;
  if (!rows || list.total > rows.length) return unknown;
  const what = "new list or table item";
  if (added(rows, old, value)) return { found: [what], missing: [], complete: true };
  // A changed row or a match in another group could be the new item.
  if (!same(rows, old) || list.groups.some(g => g.rows.some(row => contains(row, value)))) return unknown;
  // An empty shell needs evidence that the collection was actually read.
  if (!old.length && !urls.includes(seen.url) &&
      !(list.emptyArray && seen.reads?.some(url => urls.includes(url)))) return unknown;
  return { found: [], missing: [{ key, what }], complete: false };
}

module.exports = { detectAddition, compareAddition };
