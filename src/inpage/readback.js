"use strict";
// Serialized into the disposable page's own realm. No hooks, response
// inspection or field scans from this module run on the working page.
function installReader(window, hash) {
  const { document } = window;
  const assigned = new WeakSet(), rendered = new WeakSet();
  const tagOf = el => el?.localName;

  // An unrelated read (e.g. theme settings) can finish immediately before
  // a script sets fixed defaults. Corroborate assignments with values the
  // app read from JSON. Retain only bounded fingerprints for this one visit.
  const values = new Set(), pairs = new Set();
  let jsonSeen = false, left = 1024;
  let partial = false, emptyArray = false, total = 0;
  function collect(data, key = "", depth = 0) {
    jsonSeen = true;
    if (--left < 0 || depth > 10) { partial = true; return; }
    // Some APIs expose pagination only in the JSON envelope. These cues
    // can veto an absence verdict, never establish one on their own.
    if (/^(?:pages?|paging|pagination|page[_-]?(?:info|size|number|token)|per[_-]?page|cursor|offset|limit|filters?)$/i.test(key) ||
        /^(?:has[_-]?)?(?:next|more)(?:[_-]?(?:page|cursor|token))?$/i.test(key))
      partial = true;
    if (/^total(?:[_-]?(?:count|items|rows|results|elements))?$/i.test(key) &&
        (typeof data === "string" || typeof data === "number") && /^\d+$/.test(String(data)))
      total = Math.max(total, Number(data));
    if (data && typeof data === "object") {
      if (Array.isArray(data)) {
        if (!data.length) emptyArray = true;
        // A client can slice a complete response without a visible pager.
        total = Math.max(total, data.length);
      }
      for (const k in data) {
        if (left <= 0) break;
        if (Object.hasOwn(data, k)) collect(data[k], k, depth + 1);
      }
    } else {
      const text = String(data ?? "");
      if (text.length > 4096) return;
      const token = hash(text);
      values.add(token);
      if (key && key.length <= 128) pairs.add(key + "|" + token);
    }
  }

  let received = false;
  const mark = el => {
    if (!received) return;
    if (tagOf(el) === "option") el = el.closest("select");
    if (el) assigned.add(el);
  };
  function receivedData() {
    if (received) return;
    received = true;
    // setAttribute, textarea text and templates rendered with innerHTML
    // do not necessarily use the JS property setters below.
    new window.MutationObserver(records => {
      for (const r of records) {
        if (r.type === "attributes" || tagOf(r.target) === "textarea" || r.target.isContentEditable) mark(r.target);
        for (const node of r.addedNodes) {
          if (node.nodeType !== 1 || document.readyState === "loading") continue;
          rendered.add(node);
          if (tagOf(node) === "option" && node.defaultSelected) mark(node);
        }
      }
    }).observe(document, { subtree: true, childList: true,
      attributeFilter: ["value", "checked", "selected", "aria-checked", "aria-pressed"] });
  }
  const fetch = window.fetch;
  if (fetch) window.fetch = function (...args) {
    const request = fetch.apply(this, args);
    request.then(r => { if (r.ok) receivedData(); }, () => {});
    return request;
  };
  const response = window.Response?.prototype;
  if (response?.json) {
    const json = response.json;
    response.json = function (...args) {
      const result = json.apply(this, args);
      if (this.ok && this.url) result.then(data => collect(data), () => {});
      return result;
    };
  }
  const xhr = window.XMLHttpRequest.prototype;
  const open = xhr.open;
  function observeXHR() {
    if (this.readyState < 2 || this.status < 200 || this.status >= 300) return;
    receivedData();
    if (this.readyState !== 4) return;
    try {
      if (this.responseType === "json") collect(this.response);
      else if ((!this.responseType || this.responseType === "text") &&
          /json/i.test(this.getResponseHeader("Content-Type")) && this.responseText.length <= 65536)
        collect(JSON.parse(this.responseText));
    } catch { /* A non-JSON response may still populate the editor. */ }
  }
  xhr.open = function (...args) {
    const result = open.apply(this, args);
    this.addEventListener("readystatechange", observeXHR, true);
    return result;
  };
  // Even assigning "" or false over the identical HTML default counts.
  for (const [type, ...attrs] of [
    ["HTMLInputElement", "value", "defaultValue", "checked", "defaultChecked", "valueAsNumber", "valueAsDate"],
    ["HTMLTextAreaElement", "value", "defaultValue"], ["HTMLSelectElement", "value", "selectedIndex"],
    ["HTMLOptionElement", "selected", "defaultSelected"],
  ]) {
    for (const key of attrs) {
      const proto = window[type].prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, key);
      if (!desc?.configurable || !desc.set) continue;
      Object.defineProperty(proto, key, { ...desc, set(value) {
        desc.set.call(this, value);
        mark(this);
      } });
    }
  }
  const initialized = (el, value) => {
    const tokens = tagOf(el) === "select" ? Array.from(el.selectedOptions, o => hash(o.value)) : [hash(value)];
    // Some pages skip assignments if the fresh data already matches the
    // HTML. Require both the field identity and its value in that case.
    if (tokens.length === 1 && [el.id, el.getAttribute("name")].some(k => k && pairs.has(k + "|" + tokens[0])))
      return true;
    if (jsonSeen && (!tokens.length || !tokens.every(t => values.has(t)))) return false;
    if (assigned.has(el)) return true;
    for (let node = el; node; node = node.parentElement) if (rendered.has(node)) return true;
    return false;
  };
  initialized.collection = () => ({ partial: partial || left <= 0, emptyArray, total });
  return initialized;
}

module.exports = { source: "(" + installReader.toString() + ")" };
