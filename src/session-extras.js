"use strict";
// Optional page diffs and automatic verification after a successful save.
const { verifySave } = require("./persistence");

const stripRefs = (l) => l.replace(/@\d+/g, "@");
const short = (s, n = 200) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/**
 * A page map cut into the pieces that change on their own: every control (`{@3 textbox "Name" = "Dana"}`),
 * every link (`[Orders](@2)`) and every stretch of text between them.
 */
function atomsOf(lines) {
  const out = [];
  const token = /\{@(\d+) ([a-z]+) "((?:[^"\\]|\\.)*)"([^{}]*)\}|\[[^\]\n]*\]\(@\d+\)/g;
  for (const line of lines) {
    let at = 0;
    let m;
    let any = false;
    token.lastIndex = 0;
    while ((m = token.exec(line))) {
      any = true;
      const gap = line.slice(at, m.index).trim();
      if (gap) out.push({ text: gap, key: stripRefs(gap) });
      out.push({ text: m[0], key: stripRefs(m[0]), ...(m[2] ? { control: { ref: m[1], role: m[2], name: m[3], rest: m[4].trim() } } : {}) });
      at = m.index + m[0].length;
    }
    const tail = (any ? line.slice(at) : line).trim();
    if (tail) out.push({ text: tail, key: stripRefs(tail) });
  }
  return out;
}

function install(Session) {
  Session.prototype._afterStep = async function _afterStep(step, rec, evidence) {
    await verifySave(this, step, rec, evidence);
    if (this.options.diff) await this._pageDiff(rec);
  };

  // ---------------------------------------------------------------------------------------------- diff
  Session.prototype._pageDiff = async function _pageDiff(rec) {
    let page;
    try {
      page = await this.observe({ map: "full", sizes: false });
    } catch {
      return;
    }
    this._recordDiff(rec, page);
  };

  Session.prototype._recordDiff = function _recordDiff(rec, page) {
    const max = Math.max(1, Number(this.options.diffLines) || 24);
    const lines = page.map ? page.map.split("\n") : [];
    const prev = this._diffPrev || { url: null, title: "", state: null, lines: null };
    const diff = {};
    const newDocument = prev.lines === null || Boolean(rec.effect && rec.effect.navigation) || ["goto", "reload", "back", "forward"].includes(rec.action);
    if (page.url !== prev.url) diff.url = page.url;
    if (page.title !== prev.title) diff.title = page.title;
    const state = page.state ? page.state.kind : null;
    if (state !== prev.state && state && state !== "ok") diff.state = page.state.reason ? `${state} (${page.state.reason})` : state;
    if (newDocument && page.url !== prev.url) {
      // another document: there is nothing to compare it with, so its map is given, cut to the same budget
      diff.new_page = true;
      diff.lines = lines.length;
      diff.added = lines.slice(0, max * 2).map((l) => short(l, 240));
      if (lines.length > max * 2) diff.more_added = lines.length - max * 2;
    } else {
      // Compared piece by piece: a line of the map can hold several controls, and one of them changing must not
      // repeat the whole line. A control that is on both sides under the same role and name is reported as changed.
      const before = atomsOf(prev.lines || []);
      const after = atomsOf(lines);
      const count = new Map();
      for (const a of before) count.set(a.key, (count.get(a.key) || 0) + 1);
      let added = [];
      for (const a of after) {
        const c = count.get(a.key) || 0;
        if (c > 0) count.set(a.key, c - 1);
        else added.push(a);
      }
      const left = new Map();
      for (const a of after) left.set(a.key, (left.get(a.key) || 0) + 1);
      let removed = [];
      for (const a of before) {
        const c = left.get(a.key) || 0;
        if (c > 0) left.set(a.key, c - 1);
        else removed.push(a);
      }
      const changed = [];
      for (const a of added.slice()) {
        if (!a.control) continue;
        const i = removed.findIndex((r) => r.control && r.control.role === a.control.role && r.control.name === a.control.name);
        if (i === -1) continue;
        const was = removed[i];
        changed.push(`@${a.control.ref} ${a.control.role} ${JSON.stringify(a.control.name)}: ${was.control.rest || "(nothing)"} → ${a.control.rest || "(nothing)"}`);
        removed.splice(i, 1);
        added = added.filter((x) => x !== a);
      }
      const half = Math.ceil(max / 2);
      if (changed.length) diff.changed = changed.slice(0, max).map((l) => short(l, 240));
      if (changed.length > max) diff.more_changed = changed.length - max;
      if (added.length) diff.added = added.slice(0, max).map((a) => short(a.text, 240));
      if (added.length > max) diff.more_added = added.length - max;
      if (removed.length) diff.removed = removed.slice(0, half).map((a) => short(stripRefs(a.text), 160));
      if (removed.length > half) diff.more_removed = removed.length - half;
      if (!added.length && !removed.length && !changed.length && !diff.url && !diff.title && !diff.state) diff.unchanged = true;
    }
    rec.diff = diff;
    this._diffPrev = { url: page.url, title: page.title, state, lines };
    this._diffFull = (this._diffFull || 0) + page.map.length; // what full maps after every step would have cost
  };
}

module.exports = { install };
