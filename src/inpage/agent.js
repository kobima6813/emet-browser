"use strict";
/*
 * In-page agent library. Runs inside the page (jsdom window in the light engine, a real page in Chromium).
 * `install` is serialized with toString(); it must be fully self-contained.
 *
 * It answers four questions about a page, without an LLM and without layout guesses it cannot back up:
 *   snapshot()  what is on the page and what can be acted on      -> the compact "action + information map"
 *   resolve()   which element does this target mean               -> ref, or an honest "not found / ambiguous"
 *   check()     can a user actually act on it right now           -> hidden / disabled / covered / read-only
 *   probe()     what does the page look like now                  -> fingerprint used to verify an action's effect
 * plus extract() for structured data and pageSignals() for block / consent / error detection.
 */
function install(window, cfg) {
  const document = window.document;
  const HAS_LAYOUT = Boolean(cfg && cfg.layout);
  const registry = (cfg && cfg.registry) || { listeners: new WeakMap(), closedShadow: new WeakMap(), shadowHosts: new Set(), modal: new Set(), popoverOpen: new WeakSet(), scroll: { x: 0, y: 0 } };

  // ------------------------------------------------------------------ small utilities
  const norm = (s) => String(s === null || s === undefined ? "" : s).replace(/[\s\u00a0\u200b]+/g, " ").trim();
  const lower = (s) => norm(s).toLowerCase();
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
  const q = (s) => '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  const hash = (s) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return h.toString(36);
  };
  const attr = (el, name) => (el.getAttribute ? el.getAttribute(name) : null);
  const tagOf = (el) => (el && el.localName) || "";

  // ------------------------------------------------------------------ per-call caches
  let pass = null;
  let beginPass = function () {
    pass = { style: new Map(), shown: new Map(), role: new Map(), name: new Map(), nothing: new Map(), overlays: null, interactive: null, hints: null, layers: null, pseudo: null };
  };
  beginPass();

  // jsdom returns a fresh wrapper around a live style declaration on every
  // call. Reuse the wrapper only; read the values anew after each DOM edit.
  const liveStyles = HAS_LAYOUT ? null : new WeakMap();
  function styleOf(el) {
    let s = pass.style.get(el);
    if (s !== undefined) return s;
    s = { display: "block", visibility: "visible", raw: null };
    try {
      const view = el.ownerDocument.defaultView || window;
      let cs = liveStyles?.get(el);
      if (!cs) {
        cs = view.getComputedStyle(el);
        liveStyles?.set(el, cs);
      }
      s.raw = cs;
      s.display = cs.display || "block";
      s.visibility = cs.visibility || "visible";
    } catch (e) {
      /* detached or foreign node */
    }
    pass.style.set(el, s);
    return s;
  }
  const css = (el, prop) => {
    const s = styleOf(el);
    try {
      return s.raw ? s.raw[prop] || "" : "";
    } catch (e) {
      return "";
    }
  };

  function shadowOf(el) {
    return el.shadowRoot || registry.closedShadow.get(el) || null;
  }
  function parentOf(el) {
    if (el.assignedSlot) return el.assignedSlot;
    if (el.parentElement) return el.parentElement;
    const p = el.parentNode;
    if (p && p.nodeType === 11 && p.host) return p.host;
    const view = el.ownerDocument && el.ownerDocument.defaultView;
    try {
      if (view && view !== window && view.frameElement) return view.frameElement;
    } catch (e) {
      /* cross-origin */
    }
    return null;
  }
  /** Children as a user would see them: shadow tree instead of light children, slots resolved, frames entered. */
  function kids(el) {
    const tag = tagOf(el);
    if (tag === "slot" && typeof el.assignedNodes === "function") {
      const assigned = el.assignedNodes({ flatten: true });
      if (assigned.length) return assigned;
    }
    if (tag === "iframe" || tag === "frame") {
      try {
        const doc = el.contentDocument;
        if (doc && doc.body) return [doc.body];
      } catch (e) {
        /* cross-origin frame: opaque */
      }
      return [];
    }
    const root = shadowOf(el);
    return root ? root.childNodes : el.childNodes;
  }

  const NEVER = { script: 1, style: 1, template: 1, head: 1, meta: 1, link: 1, base: 1, title: 1, param: 1, source: 1, track: 1, datalist: 1, colgroup: 1, col: 1, noscript: 1 };
  function shown(el) {
    let v = pass.shown.get(el);
    if (v !== undefined) return v;
    v = computeShown(el);
    pass.shown.set(el, v);
    return v;
  }
  function computeShown(el) {
    if (el.nodeType !== 1) return true;
    const tag = tagOf(el);
    if (NEVER[tag]) return false;
    if (tag === "input" && lower(attr(el, "type")) === "hidden") return false;
    const parent = parentOf(el);
    if (parent && !shown(parent)) return false;
    if (HAS_LAYOUT) {
      if (typeof el.checkVisibility === "function") {
        if (el.checkVisibility()) return true;
        return styleOf(el).display === "contents";
      }
      return styleOf(el).display !== "none";
    }
    if (el.hasAttribute("popover") && !registry.popoverOpen.has(el)) return false;
    if (parent && tagOf(parent) === "details" && !parent.hasAttribute("open")) {
      if (!(tag === "summary" && parent.querySelector(":scope > summary") === el)) return false;
    }
    if (tag === "dialog" && !el.hasAttribute("open")) return false;
    return styleOf(el).display !== "none";
  }
  function visible(el) {
    if (!shown(el)) return false;
    const v = styleOf(el).visibility;
    return v !== "hidden" && v !== "collapse";
  }

  // ------------------------------------------------------------------ roles, names, states
  const INTERACTIVE_ROLES = { link: 1, button: 1, textbox: 1, searchbox: 1, combobox: 1, listbox: 1, checkbox: 1, radio: 1, switch: 1, slider: 1, spinbutton: 1, tab: 1, menuitem: 1, menuitemcheckbox: 1, menuitemradio: 1, option: 1, treeitem: 1 };
  const TEXT_INPUT = /^(text|search|email|url|tel|password|number|date|datetime-local|month|week|time|color|)$/;
  const CLICK_EVENTS = ["click", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "touchend"];

  function frameworkClick(el) {
    try {
      for (const k of Object.keys(el)) {
        if (k.charCodeAt(0) !== 95) continue; // "_"
        if (k.startsWith("__reactProps$") || k.startsWith("__reactEventHandlers$")) {
          const p = el[k];
          if (p && (p.onClick || p.onMouseDown || p.onMouseUp || p.onPointerDown || p.onPointerUp || p.onTouchStart)) return true;
        } else if (k === "_vei") {
          const v = el[k];
          if (v && (v.onClick || v.onMousedown || v.onPointerdown || v.onMouseup)) return true;
        } else if (k === "__click" || k === "__mousedown" || k === "__pointerdown") {
          if (el[k]) return true;
        } else if (k === "_x_attributeCleanups") {
          for (const name of Object.keys(el[k] || {})) if (/^(@|x-on:)(click|mousedown|pointerdown)/.test(name)) return true;
        }
      }
    } catch (e) {
      /* exotic host object */
    }
    return false;
  }
  function directClick(el) {
    if (el.hasAttribute("onclick") || el.hasAttribute("onmousedown") || el.hasAttribute("ng-click") || el.hasAttribute("@click") || el.hasAttribute("x-on:click") || el.hasAttribute("v-on:click")) return true;
    const t = tagOf(el);
    if (t !== "form" && !el.hasAttribute("hx-trigger")) {
      for (const a of ["hx-get", "hx-post", "hx-put", "hx-delete", "hx-patch", "data-hx-get", "data-hx-post"]) if (el.hasAttribute(a)) return true;
    } else if (/\bclick\b/.test(attr(el, "hx-trigger") || "")) return true;
    if (typeof el.onclick === "function") {
      // React assigns an empty onclick to containers (an old Safari workaround): that is not a handler
      let src = "";
      try {
        src = Function.prototype.toString.call(el.onclick);
      } catch (e) {
        src = "";
      }
      if (!/\{\s*\}\s*$/.test(src)) return true;
    }
    return frameworkClick(el);
  }
  function listenerClick(el) {
    const set = registry.listeners.get(el);
    if (set) for (const t of CLICK_EVENTS) if (set.has(t)) return true;
    return false;
  }

  function roleInfo(el) {
    let r = pass.role.get(el);
    if (r !== undefined) return r;
    r = computeRole(el);
    pass.role.set(el, r);
    return r;
  }
  function computeRole(el) {
    const tag = tagOf(el);
    const explicit = lower(attr(el, "role")).split(" ")[0];
    let role = "";
    let sub = "";
    if (explicit && explicit !== "presentation" && explicit !== "none" && explicit !== "generic") role = explicit;
    if (!role) {
      if ((tag === "a" || tag === "area") && el.hasAttribute("href")) role = "link";
      else if (tag === "button") role = "button";
      else if (tag === "summary") role = "button";
      else if (tag === "textarea") role = "textbox";
      else if (tag === "select") role = el.multiple || Number(attr(el, "size")) > 1 ? "listbox" : "select";
      else if (tag === "input") {
        const type = lower(attr(el, "type"));
        if (type === "checkbox") role = "checkbox";
        else if (type === "radio") role = "radio";
        else if (type === "range") role = "slider";
        else if (type === "file") role = "file";
        else if (/^(button|submit|reset|image)$/.test(type)) role = "button";
        else if (type === "hidden") role = "";
        else if (TEXT_INPUT.test(type) || true) {
          role = type === "search" ? "searchbox" : "textbox";
          if (type && type !== "text" && type !== "search") sub = type;
        }
      } else if (tag === "option") role = "option";
      else if (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) {
        role = "textbox";
        sub = "rich";
      }
    }
    let interactive = Boolean(INTERACTIVE_ROLES[role]) || role === "select" || role === "file";
    if (role === "option" && tag === "option") interactive = false; // native options are part of their <select>
    if (role === "listbox" && tag !== "select") interactive = false; // an ARIA listbox is a container; its options are the controls
    if (!interactive && !role && tag !== "html" && tag !== "body" && tag !== "label") {
      // A nested list may have a delegated row listener AND a separate
      // disclosure listener on its label. Keep the label and its descendants
      // addressable. Dispatching to the row alone skips the disclosure.
      if (tag === "li" && el.childElementCount >= 2 && el.querySelector("ul,ol,[role=group]")) {
        let branch = false, label = false;
        for (const child of el.children) {
          if (/^(?:ul|ol)$/.test(tagOf(child)) || attr(child, "role") === "group") branch = true;
          else if ((listenerClick(child) || directClick(child)) && norm(child.textContent) && visible(child)) label = true;
        }
        if (branch && label) return { role, sub, interactive: false, tag };
      }
      const direct = directClick(el);
      const listened = !direct && listenerClick(el);
      if (direct || listened) {
        // A listener on a container that holds other controls is event delegation (framework roots, lists):
        // the container itself is not something a user clicks.
        const inner = el.querySelector("a[href],button,input,select,textarea,[role=button],[role=link],[role=tab],[role=menuitem],[onclick]") !== null;
        if (direct || (!inner && (el.textContent || "").length <= 400)) {
          role = "clickable";
          interactive = true;
        }
      }
      if (!interactive) {
        const ti = attr(el, "tabindex");
        if (ti !== null && Number(ti) >= 0 && css(el, "cursor") === "pointer") {
          role = "clickable";
          interactive = true;
        } else if (css(el, "cursor") === "pointer") {
          const p = el.parentElement;
          if (p && css(p, "cursor") !== "pointer" && !el.querySelector("a[href],button,input,select,textarea")) {
            role = "clickable";
            interactive = true;
          }
        }
      }
    }
    return { role, sub, interactive, tag };
  }

  const ICON_WORDS = /(?:^|[-_ :/#])(close|dismiss|search|menu|hamburger|delete|trash|remove|edit|pencil|add|plus|minus|next|prev|previous|back|forward|cart|basket|user|account|profile|settings|gear|share|download|upload|play|pause|filter|sort|more|expand|collapse|like|heart|star|favorite|save|bookmark|print|refresh|reload|home|info|help|check|copy|chevron-(?:left|right|up|down)|arrow-(?:left|right|up|down)|caret-(?:up|down)|bell|notifications?|logout|login|external|calendar|eye|lock|mail|phone|send|sun|moon|globe|language)(?:$|[-_ ])/i;

  /** Text a user can read inside el (no markup, no tokens). */
  function plainText(el, includeHidden) {
    let out = "";
    const walk = (node) => {
      for (const c of kids(node)) {
        if (c.nodeType === 3) {
          out += c.data;
        } else if (c.nodeType === 1) {
          const t = tagOf(c);
          if (NEVER[t]) continue;
          if (!includeHidden && !shown(c)) continue;
          if (!includeHidden && styleOf(c).visibility === "hidden" && !c.firstElementChild) continue;
          if (t === "br") out += " ";
          else if (t === "img") {
            const alt = attr(c, "alt") || attr(c, "aria-label");
            if (alt) out += " " + alt + " ";
          } else if (t === "svg") {
            const lab = attr(c, "aria-label") || (c.querySelector("title") ? c.querySelector("title").textContent : "");
            if (lab) out += " " + lab + " ";
          } else if (t === "input") {
            const type = lower(attr(c, "type"));
            if (/^(button|submit|reset)$/.test(type)) out += " " + (c.value || "") + " ";
          } else if (t === "select" || t === "textarea") {
            /* control values are not part of surrounding text */
          } else {
            const al = !c.firstChild ? attr(c, "aria-label") : null;
            if (al) out += " " + al + " ";
            else {
              out += " ";
              walk(c);
              out += " ";
            }
          }
        }
      }
    };
    walk(el);
    return norm(out);
  }

  function labelText(el) {
    const parts = [];
    const doc = el.getRootNode();
    const id = el.id;
    if (id) {
      try {
        // A form can have hundreds of fields. Index labels once per tree
        // in this pass only, preserving order and duplicate label semantics.
        pass.labels ||= new Map();
        if (!pass.labels.has(doc)) {
          const index = new Map();
          for (const label of doc.querySelectorAll("label[for]")) {
            const key = attr(label, "for");
            if (!index.has(key)) index.set(key, []);
            index.get(key).push(label);
          }
          pass.labels.set(doc, index);
        }
        for (const l of pass.labels.get(doc).get(id) || []) parts.push(labelOwnText(l, el));
      } catch (e) {
        /* odd id */
      }
    }
    const wrap = el.closest ? el.closest("label") : null;
    if (wrap && !parts.length) parts.push(labelOwnText(wrap, el));
    return norm(parts.join(" "));
  }
  function labelOwnText(label, control) {
    let out = "";
    const walk = (node) => {
      for (const c of node.childNodes) {
        if (c.nodeType === 3) out += c.data;
        else if (c.nodeType === 1) {
          if (c === control) continue;
          const t = tagOf(c);
          if (t === "input" || t === "select" || t === "textarea" || t === "button" || NEVER[t]) continue;
          out += " ";
          walk(c);
          out += " ";
        }
      }
    };
    walk(label);
    return norm(out);
  }

  function nameOf(el) {
    let n = pass.name.get(el);
    if (n !== undefined) return n;
    n = computeName(el);
    pass.name.set(el, n);
    return n;
  }
  function computeName(el) {
    const tag = tagOf(el);
    const doc = el.ownerDocument;
    const by = attr(el, "aria-labelledby");
    if (by) {
      const t = norm(by.split(/\s+/).map((id) => { const r = doc.getElementById(id); return r ? plainText(r, true) : ""; }).join(" "));
      if (t) return t;
    }
    const al = norm(attr(el, "aria-label"));
    if (al) return al;
    if (tag === "input" || tag === "select" || tag === "textarea") {
      const type = lower(attr(el, "type"));
      if (tag === "input" && /^(button|submit|reset)$/.test(type)) return norm(el.value) || (type === "submit" ? "Submit" : type === "reset" ? "Reset" : "");
      if (tag === "input" && type === "image") return norm(attr(el, "alt")) || norm(attr(el, "title")) || "Submit";
      const lt = labelText(el);
      if (lt) return lt;
      const ph = norm(attr(el, "placeholder"));
      if (ph) return ph;
      const ti = norm(attr(el, "title"));
      if (ti) return ti;
      // last resort: nearby text of a table cell / preceding sibling
      const prev = el.previousElementSibling;
      if (prev && !prev.querySelector("input,select,textarea,button") && plainText(prev).length <= 60 && plainText(prev)) return plainText(prev);
      return norm(attr(el, "name")) || norm(el.id);
    }
    if (tag === "img") return norm(attr(el, "alt")) || norm(attr(el, "title"));
    if (tag === "fieldset") {
      const lg = el.querySelector(":scope > legend");
      return lg ? plainText(lg) : "";
    }
    if (tag === "table") {
      const cap = el.querySelector(":scope > caption");
      return cap ? plainText(cap) : "";
    }
    if (tag === "iframe" || tag === "frame") return norm(attr(el, "title")) || norm(attr(el, "name"));
    let t = plainText(el);
    if (t) return t;
    t = norm(attr(el, "title")) || norm(attr(el, "value")) || norm(attr(el, "alt")) || norm(attr(el, "data-original-title")) || norm(attr(el, "data-tooltip"));
    if (t) return t;
    // icon-only control: derive a hint from icon classes / sprite references
    let hint = "";
    const probe = (node) => {
      if (hint) return;
      // icon fonts and sprite references only; ids and link targets are too noisy ("user-content-…")
      const src = [attr(node, "class"), attr(node, "data-icon"), tagOf(node) === "use" ? attr(node, "href") || attr(node, "xlink:href") : "", attr(node, "data-testid")].filter(Boolean).join(" ");
      const m = ICON_WORDS.exec(src);
      if (m) hint = m[1].toLowerCase();
    };
    probe(el);
    if (!hint) for (const d of el.querySelectorAll("*")) probe(d);
    if (hint) return hint + " (icon)";
    if (tag === "a") {
      const href = attr(el, "href") || "";
      const seg = href.replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop();
      if (seg && seg.length < 40 && !/^(javascript:|#)/.test(href)) return decodeSafe(seg) + " (from URL)";
    }
    return "";
  }
  function decodeSafe(s) {
    try {
      return decodeURIComponent(s);
    } catch (e) {
      return s;
    }
  }

  function isDisabled(el) {
    try {
      if (el.matches && el.matches(":disabled")) return true;
    } catch (e) {
      /* selector unsupported */
    }
    for (let n = el; n && n.nodeType === 1; n = parentOf(n)) {
      if (lower(attr(n, "aria-disabled")) === "true") return true;
      if (n.hasAttribute("inert")) return true;
    }
    return false;
  }

  function fieldValue(el) {
    const tag = tagOf(el);
    if (tag === "select") return [...el.selectedOptions].map((o) => norm(o.label || o.textContent)).join(", ");
    if (tag === "input" || tag === "textarea") {
      if (lower(attr(el, "type")) === "password") return "•".repeat(Math.min(String(el.value).length, 12));
      return String(el.value);
    }
    if (el.isContentEditable) return plainText(el);
    const av = attr(el, "aria-valuetext") || attr(el, "aria-valuenow");
    return av === null ? "" : av;
  }

  function stateBits(el, info) {
    const bits = [];
    const role = info.role;
    if (isDisabled(el)) bits.push("disabled");
    if (role === "checkbox" || role === "radio" || role === "switch" || role === "menuitemcheckbox" || role === "menuitemradio") {
      /* rendered as a box, see controlToken */
    }
    const exp = attr(el, "aria-expanded");
    if (exp !== null) bits.push(lower(exp) === "true" ? "expanded" : "collapsed");
    else if (tagOf(el) === "summary" && el.parentElement && tagOf(el.parentElement) === "details") bits.push(el.parentElement.hasAttribute("open") ? "expanded" : "collapsed");
    const pressed = attr(el, "aria-pressed");
    if (pressed !== null && lower(pressed) !== "false") bits.push("pressed");
    const sel = attr(el, "aria-selected");
    if (sel !== null && lower(sel) === "true") bits.push("selected");
    const cur = attr(el, "aria-current");
    if (cur !== null && lower(cur) !== "false") bits.push("current");
    if (el.required || lower(attr(el, "aria-required")) === "true") bits.push("required");
    if (el.readOnly && (tagOf(el) === "input" || tagOf(el) === "textarea")) bits.push("readonly");
    if (lower(attr(el, "aria-invalid")) === "true") {
      let msg = "";
      const eid = attr(el, "aria-errormessage") || attr(el, "aria-describedby");
      if (eid) msg = norm(eid.split(/\s+/).map((id) => { const r = el.ownerDocument.getElementById(id); return r && shown(r) ? plainText(r) : ""; }).join(" "));
      bits.push(msg ? "invalid: " + cut(msg, 80) : "invalid");
    }
    if (attr(el, "aria-haspopup") && lower(attr(el, "aria-haspopup")) !== "false") bits.push("has popup");
    return bits;
  }
  function checkedOf(el) {
    const tag = tagOf(el);
    if (tag === "input") return el.indeterminate ? "mixed" : el.checked ? "true" : "false";
    const v = lower(attr(el, "aria-checked"));
    return v === "true" || v === "mixed" ? v : "false";
  }

  // ------------------------------------------------------------------ references
  let refSeq = 0;
  // Chromium gives each independently inspected document its own numeric
  // range. Same-origin descendants still participate in their parent's map.
  let frameSeq = 0;
  const frameSlots = new WeakMap();
  function frameSlot(el) {
    if (!frameSlots.has(el)) frameSlots.set(el, ++frameSeq);
    return frameSlots.get(el);
  }
  const refOf = new WeakMap();
  const refs = new Map(); // id -> { el: WeakRef, fp }
  const mkRef = typeof window.WeakRef === "function" ? (el) => new window.WeakRef(el) : (el) => ({ deref: () => el });
  function fingerprint(el) {
    const info = roleInfo(el);
    return info.role + "|" + lower(cut(nameOf(el), 80)) + "|" + tagOf(el) + "|" + (attr(el, "name") || "") + "|" + (attr(el, "type") || "");
  }
  function ref(el) {
    let id = refOf.get(el);
    if (!id) {
      id = ++refSeq;
      refOf.set(el, id);
      refs.set(id, { el: mkRef(el), fp: fingerprint(el) });
    }
    return id;
  }
  /** Element for a ref. If the node was replaced by a re-render, re-bind to the unique element with the same identity. */
  function element(id, meta) {
    const rec = refs.get(Number(id));
    if (!rec) return null;
    const el = rec.el.deref();
    if (el && el.isConnected) return el;
    const candidates = interactiveList().filter((e) => fingerprint(e) === rec.fp);
    if (candidates.length === 1) {
      const fresh = candidates[0];
      refOf.set(fresh, Number(id));
      rec.el = mkRef(fresh);
      if (meta) meta.rebound = true;
      return fresh;
    }
    if (meta) meta.stale = candidates.length === 0 ? "gone" : "ambiguous";
    return null;
  }

  function everyElement(visit) {
    const walk = (node) => {
      for (const c of kids(node)) {
        if (c.nodeType !== 1) continue;
        if (visit(c) === false) continue;
        walk(c);
      }
    };
    if (document.documentElement) {
      visit(document.documentElement);
      walk(document.documentElement);
    }
  }
  function interactiveList() {
    if (pass.interactive) return pass.interactive;
    const out = [];
    everyElement((el) => {
      if (NEVER[tagOf(el)]) return false;
      if (roleInfo(el).interactive) out.push(el);
      return true;
    });
    pass.interactive = out;
    return out;
  }

  // ------------------------------------------------------------------ the map
  const INLINE_DISPLAY = /^(inline|inline-block|inline-flex|inline-grid|inline-table|contents|ruby|ruby-text)$/;
  const LANDMARK = { nav: "nav", main: "main", header: "header", footer: "footer", aside: "aside", search: "search" };
  const ROLE_LANDMARK = { navigation: "nav", main: "main", banner: "header", contentinfo: "footer", complementary: "aside", search: "search", region: "region" };

  const BLOCK_TAGS = /^(address|article|aside|blockquote|details|dialog|dd|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|ul)$/;
  function isBlock(el) {
    const d = styleOf(el).display;
    if (!INLINE_DISPLAY.test(d)) return true;
    const p = el.parentElement;
    if (p && d !== "contents") {
      const pd = styleOf(p).display;
      if (pd === "flex" || pd === "inline-flex" || pd === "grid" || pd === "inline-grid") return true;
    }
    // an inline box that holds block content (custom elements, wrappers around cards) behaves as a block for reading
    let n = 0;
    for (const c of kids(el)) {
      if (c.nodeType !== 1) continue;
      if (++n > 40) break;
      const t = tagOf(c);
      if (NEVER[t]) continue;
      if (BLOCK_TAGS.test(t) && shown(c) && !INLINE_DISPLAY.test(styleOf(c).display)) return true;
      if (t.indexOf("-") !== -1 && shadowOf(c) && shown(c)) return true;
    }
    return false;
  }

  function linkHint(el, opts) {
    if (opts.links === "none") return "";
    const raw = attr(el, "href");
    if (raw === null) return "";
    if (/^\s*javascript:/i.test(raw)) return "";
    let url;
    try {
      url = new window.URL(raw, el.ownerDocument.baseURI);
    } catch (e) {
      return "";
    }
    if (opts.links === "full") return " → " + url.href;
    const here = window.location;
    if (url.protocol !== "http:" && url.protocol !== "https:") return " → " + cut(url.href, 60);
    if (url.origin !== here.origin) return " → " + url.host + (url.pathname.length > 1 ? cut(url.pathname, 30) : "");
    if (attr(el, "download") !== null) return " → download " + cut(url.pathname.split("/").pop(), 40);
    if (attr(el, "target") && lower(attr(el, "target")) === "_blank") return " ↗";
    return "";
  }

  function controlToken(el, info, opts) {
    const role = info.role;
    const id = ref(el);
    // Count editors during the existing map walk. A search button can give
    // way to an input without changing the number of interactive controls.
    if (opts.controls && (role === "textbox" || role === "searchbox" || role === "combobox") && visible(el)) opts.controls.editors++;
    // A script can set .value without changing any attribute. Remember
    // visible editors during the existing pre-action map walk, in-page only.
    const fields = opts.controls?.fields;
    if (fields && fields.length < 48 && /^(input|textarea|select)$/.test(tagOf(el)) &&
        /^(textbox|searchbox|spinbutton|combobox|listbox|select)$/.test(role) &&
        el.type !== "password" && visible(el)) {
      fields.push({ el, root: el.getRootNode(), initial: el.value, changed: false });
    }
    const name = cut(nameOf(el), opts.nameMax);
    const bits = stateBits(el, info);
    let s = "@" + id + " ";
    if (role === "checkbox" || role === "switch" || role === "menuitemcheckbox") {
      const c = checkedOf(el);
      s += role + " " + q(name) + (c === "true" ? " [x]" : c === "mixed" ? " [-]" : " [ ]");
    } else if (role === "radio" || role === "menuitemradio") {
      s += role + " " + q(name) + (checkedOf(el) === "true" ? " (•)" : " ( )");
    } else if (role === "select" || role === "listbox" || role === "combobox") {
      s += (role === "select" ? "select" : role) + " " + q(name);
      const tag = tagOf(el);
      if (tag === "select") {
        s += " = " + q(fieldValue(el));
        const labels = [...el.options].filter((o) => !o.disabled || o.selected).map((o) => norm(o.label || o.textContent)).filter(Boolean);
        const max = opts.maxOptions;
        s += " [" + labels.slice(0, max).map((l) => cut(l, 40)).join(" | ") + (labels.length > max ? " | …+" + (labels.length - max) : "") + "]";
      } else {
        const v = fieldValue(el) || (tag === "input" ? el.value : "");
        if (v) s += " = " + q(cut(v, 80));
      }
    } else if (role === "textbox" || role === "searchbox" || role === "spinbutton") {
      s += role + (info.sub ? "(" + info.sub + ")" : "") + " " + q(name) + " = " + q(cut(fieldValue(el), opts.valueMax));
    } else if (role === "slider") {
      const v = tagOf(el) === "input" ? el.value : attr(el, "aria-valuenow") || "";
      const mn = attr(el, "min") || attr(el, "aria-valuemin");
      const mx = attr(el, "max") || attr(el, "aria-valuemax");
      s += "slider " + q(name) + " = " + v + (mn !== null && mx !== null ? " (" + mn + "–" + mx + ")" : "");
    } else if (role === "file") {
      s += "file " + q(name) + (el.files && el.files.length ? " = " + q([...el.files].map((f) => f.name).join(", ")) : "");
    } else {
      s += role + " " + q(name);
    }
    if (bits.length) s += " (" + bits.join(", ") + ")";
    return s;
  }

  function makeCtx(opts) {
    return { lines: [], opts, chars: 0, truncated: false, interactive: 0, skipped: 0, tables: 0, indent: 0 };
  }
  function emit(ctx, line) {
    if (ctx.truncated) {
      ctx.skipped++;
      return;
    }
    let s = line.replace(/[ \t\u00a0]+/g, " ").trim();
    if (!s) return;
    if (ctx.opts.mode === "interactive" && s.indexOf("@") === -1 && s[0] !== "#" && s[0] !== "[") return;
    const m = /^\{(@\d+ [^{}]*)\}$/.exec(s);
    if (m) s = m[1];
    if (ctx.indent) s = "  ".repeat(ctx.indent) + s;
    if (ctx.opts.maxChars && ctx.chars + s.length > ctx.opts.maxChars) {
      ctx.truncated = true;
      ctx.skipped++;
      return;
    }
    ctx.chars += s.length + 1;
    ctx.lines.push(s);
  }

  function blockish(el) {
    // does this interactive element wrap content too rich for a single inline token?
    if (el.querySelector("a[href],button,input,select,textarea,[role=button],[role=link]")) return true;
    return plainText(el).length > 160;
  }

  // Use the pre-tick reading only for the verification probe. Observations,
  // extractions and public diffs always show the current clock value.
  function mapText(node, ctx) {
    const tick = ctx.opts.controls?.ticks?.get(node.parentElement);
    const value = tick && tick.node === node && tick.current === node.data ? tick.previous : node.data;
    return value.replace(/[\s\u00a0]+/g, " ");
  }

  /** Inline rendering: returns a string with link/control tokens; "\n" marks line breaks. */
  function inline(node, ctx) {
    let out = "";
    for (const c of kids(node)) {
      if (c.nodeType === 3) {
        const p = c.parentElement;
        if (!p || styleOf(p).visibility !== "hidden") out += mapText(c, ctx);
        continue;
      }
      if (c.nodeType !== 1 || !shown(c)) continue;
      out += inlineElement(c, ctx);
    }
    return out;
  }
  function inlineElement(c, ctx) {
    const tag = tagOf(c);
    const info = roleInfo(c);
    if (tag === "br") return "\n";
    if (tag === "hr") return "\n---\n";
    if (tag === "img" || info.role === "img") {
      const alt = cut(norm(attr(c, "alt") || attr(c, "aria-label") || attr(c, "title")), 120);
      return alt ? " ![" + alt + "] " : "";
    }
    if (tag === "svg") {
      const lab = norm(attr(c, "aria-label") || (c.querySelector("title") ? c.querySelector("title").textContent : ""));
      return lab ? " ![" + cut(lab, 80) + "] " : "";
    }
    if (tag === "canvas" || tag === "video" || tag === "audio" || tag === "object" || tag === "embed") {
      const lab = norm(attr(c, "aria-label") || attr(c, "title"));
      return " [" + tag + (lab ? " " + q(cut(lab, 60)) : "") + "] ";
    }
    if (tag === "label" && c.control && shown(c.control)) {
      // the control line carries the label text; emit only controls nested inside the label
      let s = "";
      for (const d of c.querySelectorAll("input,select,textarea,button")) if (shown(d) && roleInfo(d).interactive) s += " {" + controlToken(d, roleInfo(d), ctx.opts) + "} ";
      if (s) ctx.interactive++;
      return s;
    }
    if (info.interactive && visible(c)) {
      ctx.interactive++;
      if (info.role === "link") {
        if (blockish(c)) return "\n{@" + ref(c) + " link:} " + inline(c, ctx) + "\n";
        const rawName = nameOf(c);
        // nameless in-page anchors are heading permalink markers: noise for an agent
        if (!rawName && /^#/.test(attr(c, "href") || "")) {
          ctx.interactive--;
          return "";
        }
        const name = cut(rawName, ctx.opts.nameMax) || "(unnamed link)";
        const bits = stateBits(c, info);
        return " [" + name.replace(/\]/g, "\\]") + "](@" + ref(c) + linkHint(c, ctx.opts) + ")" + (bits.length ? " (" + bits.join(", ") + ")" : "") + " ";
      }
      if ((info.role === "clickable" || info.role === "button" || info.role === "tab" || info.role === "menuitem" || info.role === "option" || info.role === "treeitem") && blockish(c) && tag !== "button" && tag !== "input") {
        return "\n{@" + ref(c) + " " + info.role + ":} " + inline(c, ctx) + "\n";
      }
      return " {" + controlToken(c, info, ctx.opts) + "} ";
    }
    if (tag === "del" || tag === "s" || tag === "strike") {
      const t = norm(inline(c, ctx));
      return t ? " ~~" + t + "~~ " : "";
    }
    if (tag === "select") return "";
    if (!c.firstChild && !shadowOf(c) && tag !== "slot" && tag !== "iframe") {
      const al = norm(attr(c, "aria-label")) || (tag !== "input" && tag !== "textarea" ? norm(attr(c, "title")) : "");
      return al ? " " + cut(al, 120) + " " : "";
    }
    const inner = inline(c, ctx);
    if (!norm(inner) && !/[{[]/.test(inner)) {
      const al = norm(attr(c, "aria-label")) || norm(attr(c, "title"));
      if (al && !c.querySelector("img[alt],svg[aria-label]")) return " " + cut(al, 120) + " ";
    }
    return isBlock(c) ? "\n" + inner + "\n" : inner;
  }
  const flat = (s) => norm(s.replace(/\s*\n\s*/g, " / ")).replace(/^\/ | \/$/g, "").replace(/(?: \/)+ \//g, " /");

  function isDataTable(table) {
    const r = lower(attr(table, "role"));
    if (r === "presentation" || r === "none") return false;
    const rows = table.rows ? [...table.rows] : [];
    if (!rows.length) return false;
    if (table.querySelector(":scope > thead, :scope > caption") || table.querySelector("th")) return true;
    if (table.querySelector("table")) return false;
    const multi = rows.filter((row) => row.cells && row.cells.length >= 2).length;
    return multi >= 2;
  }

  function walk(container, ctx) {
    let run = "";
    const flush = () => {
      if (!run) return;
      const text = run;
      run = "";
      for (const line of text.split("\n")) emit(ctx, line);
    };
    for (const c of kids(container)) {
      if (ctx.truncated) {
        ctx.skipped++;
        continue;
      }
      if (c.nodeType === 3) {
        if (styleOf(container).visibility !== "hidden") run += mapText(c, ctx);
        continue;
      }
      if (c.nodeType !== 1 || !shown(c)) continue;
      const tag = tagOf(c);
      const info = roleInfo(c);
      const role = info.role;

      if (/^h[1-6]$/.test(tag) || role === "heading") {
        flush();
        const level = /^h[1-6]$/.test(tag) ? Number(tag[1]) : Math.min(6, Math.max(1, Number(attr(c, "aria-level")) || 2));
        const t = flat(inline(c, ctx));
        if (t) emit(ctx, "#".repeat(level) + " " + t);
        continue;
      }
      if (info.interactive && visible(c) && tag !== "button" && tag !== "input" && tag !== "select" && tag !== "textarea" && tag !== "summary" && /^(link|clickable|button|tab|menuitem|option|treeitem)$/.test(role) && blockish(c)) {
        // an actionable container with rich content (card link, clickable row): keep its inner structure
        flush();
        ctx.interactive++;
        const bits = stateBits(c, info);
        emit(ctx, "@" + ref(c) + " " + role + (role === "link" ? linkHint(c, ctx.opts) : "") + (bits.length ? " (" + bits.join(", ") + ")" : "") + ":");
        ctx.indent++;
        walk(c, ctx);
        ctx.indent--;
        continue;
      }
      if (info.interactive || tag === "img" || tag === "svg" || tag === "br" || tag === "label" || tag === "canvas" || tag === "video" || tag === "audio") {
        const piece = inlineElement(c, ctx);
        if (isBlock(c) && tag !== "br") {
          flush();
          run = piece;
          flush();
        } else run += piece;
        continue;
      }
      if (tag === "hr") {
        flush();
        emit(ctx, "---");
        continue;
      }
      if (tag === "ul" || tag === "ol" || tag === "menu" || role === "list" || role === "listbox" || role === "menu" || role === "tree") {
        flush();
        let n = 0;
        for (const li of kids(c)) {
          if (li.nodeType !== 1 || !shown(li)) continue;
          const sub = makeCtx(ctx.opts);
          sub.chars = ctx.chars;
          if (tagOf(li) === "li" || /^(listitem|option|menuitem|tab|treeitem|none|presentation)$/.test(roleInfo(li).role)) {
            if (roleInfo(li).interactive) {
              const piece = inlineElement(li, sub);
              for (const line of piece.split("\n")) emit(sub, line);
            } else walk(li, sub);
          } else {
            const piece = inlineElement(li, sub);
            for (const line of piece.split("\n")) emit(sub, line);
          }
          ctx.interactive += sub.interactive;
          n++;
          const bullet = tag === "ol" ? n + ". " : "- ";
          sub.lines.forEach((l, i) => emit(ctx, (i === 0 ? bullet : "  ") + l));
        }
        continue;
      }
      if (tag === "dl") {
        flush();
        let term = "";
        for (const d of c.querySelectorAll(":scope > dt, :scope > dd, :scope > div > dt, :scope > div > dd")) {
          if (!shown(d)) continue;
          const t = flat(inline(d, ctx));
          if (tagOf(d) === "dt") term = t;
          else {
            emit(ctx, (term ? term.replace(/:$/, "") + ": " : "") + t);
          }
        }
        continue;
      }
      if (tag === "table" || role === "table" || role === "grid") {
        flush();
        if (tag === "table" && isDataTable(c)) {
          const rows = [...c.rows].filter((r) => shown(r));
          const name = nameOf(c);
          ctx.tables++;
          emit(ctx, "[table" + (name ? " " + q(cut(name, 80)) : "") + " " + rows.length + " rows]");
          const max = ctx.opts.maxTableRows;
          rows.slice(0, max).forEach((row) => {
            const cells = [...row.cells].filter((cell) => shown(cell)).map((cell) => flat(inline(cell, ctx)).replace(/\|/g, "\\|"));
            emit(ctx, "| " + cells.join(" | ") + " |");
          });
          if (rows.length > max) emit(ctx, "| …+" + (rows.length - max) + " more rows (extract table " + ctx.tables + " for all) |");
          continue;
        }
        walk(c, ctx);
        continue;
      }
      if (tag === "pre") {
        flush();
        const text = (c.textContent || "").replace(/\s+$/, "");
        if (text) {
          emit(ctx, "```");
          for (const line of text.split("\n")) {
            if (ctx.truncated) break;
            const s = line.replace(/\s+$/, "");
            ctx.chars += s.length + 1;
            if (ctx.opts.maxChars && ctx.chars > ctx.opts.maxChars) {
              ctx.truncated = true;
              break;
            }
            ctx.lines.push(s);
          }
          emit(ctx, "```");
        }
        continue;
      }
      if (tag === "blockquote") {
        flush();
        const sub = makeCtx(ctx.opts);
        sub.chars = ctx.chars;
        walk(c, sub);
        ctx.interactive += sub.interactive;
        sub.lines.forEach((l) => emit(ctx, "> " + l));
        continue;
      }
      if (tag === "dialog" || role === "dialog" || role === "alertdialog") {
        flush();
        const modal = registry.modal.has(c) || lower(attr(c, "aria-modal")) === "true";
        emit(ctx, "[dialog" + (nameOf(c) && nameOf(c).length < 80 && (attr(c, "aria-label") || attr(c, "aria-labelledby")) ? " " + q(nameOf(c)) : "") + (modal ? " modal" : "") + "]");
        walk(c, ctx);
        emit(ctx, "[/dialog]");
        continue;
      }
      if (role === "alert" || role === "status") {
        flush();
        const t = flat(inline(c, ctx));
        if (t) emit(ctx, "[" + role + "] " + t);
        continue;
      }
      if (tag === "form" || role === "form") {
        flush();
        const named = attr(c, "aria-label") || attr(c, "aria-labelledby") || attr(c, "title");
        if (named) emit(ctx, "[form " + q(cut(norm(nameOf(c)) || norm(named), 60)) + "]");
        walk(c, ctx);
        if (named) emit(ctx, "[/form]");
        continue;
      }
      if (tag === "fieldset" || role === "group" || role === "radiogroup") {
        flush();
        const nm = tag === "fieldset" ? nameOf(c) : norm(attr(c, "aria-label")) || (attr(c, "aria-labelledby") ? nameOf(c) : "");
        if (nm) emit(ctx, "[group " + q(cut(nm, 60)) + "]");
        walk(c, ctx);
        continue;
      }
      if (tag === "legend" && container && tagOf(container) === "fieldset") continue;
      if (tag === "caption") continue;
      const lm = LANDMARK[tag] || ROLE_LANDMARK[role];
      if (lm && !(lm === "region" && !attr(c, "aria-label") && !attr(c, "aria-labelledby"))) {
        flush();
        const nm = norm(attr(c, "aria-label")) || (attr(c, "aria-labelledby") ? nameOf(c) : "");
        const before = ctx.lines.length;
        emit(ctx, "[" + lm + (nm ? " " + q(cut(nm, 50)) : "") + "]");
        const mark = ctx.lines.length;
        walk(c, ctx);
        if (ctx.lines.length === mark && mark > before) ctx.lines.pop(); // empty landmark: drop its marker
        continue;
      }
      if (tag === "iframe" || tag === "frame") {
        flush();
        const inner = kids(c);
        const nm = nameOf(c);
        if (inner.length) {
          emit(ctx, "[frame" + (nm ? " " + q(cut(nm, 50)) : "") + "]");
          walk(c, ctx);
          emit(ctx, "[/frame]");
        } else if (ctx.opts.frameSlots && HAS_LAYOUT) {
          // The controller replaces this exact line with the child map. No
          // child document or data is ever passed to the embedding script.
          const slot = frameSlot(c);
          const at = ctx.lines.length;
          emit(ctx, "[frame " + slot + " not readable]");
          if (ctx.lines.length > at) (ctx.slots ||= []).push({ at, slot, title: nm ? " " + q(cut(nm, 50)) : "" });
        } else {
          emit(ctx, "[frame" + (nm ? " " + q(cut(nm, 50)) : "") + " not readable: " + cut(attr(c, "src") || "no src", 80) + "]");
        }
        continue;
      }
      if (tag === "progress" || tag === "meter" || role === "progressbar" || role === "meter") {
        const v = attr(c, "value") || attr(c, "aria-valuenow");
        const mx = attr(c, "max") || attr(c, "aria-valuemax");
        run += " [" + (role || tag) + (v !== null ? " " + v + (mx ? "/" + mx : "") : "") + (nameOf(c) ? " " + q(cut(nameOf(c), 40)) : "") + "] ";
        continue;
      }
      if (isBlock(c)) {
        flush();
        if (!c.firstChild && !shadowOf(c) && tag !== "slot") {
          const al = norm(attr(c, "aria-label")) || norm(attr(c, "title"));
          if (al) emit(ctx, cut(al, 160));
          continue;
        }
        const mark = ctx.lines.length;
        walk(c, ctx);
        if (ctx.lines.length === mark) {
          const al = norm(attr(c, "aria-label")) || norm(attr(c, "title"));
          if (al && !ctx.truncated) emit(ctx, cut(al, 160));
        }
      } else {
        run += inlineElement(c, ctx);
      }
    }
    flush();
  }

  function snapshot(options) {
    beginPass();
    const opts = Object.assign({ mode: "full", links: "auto", maxChars: 0, nameMax: 160, valueMax: 200, maxOptions: 15, maxTableRows: 300 }, options || {});
    const ctx = makeCtx(opts);
    const root = document.body || document.documentElement;
    if (root) walk(root, ctx);
    // collapse runs of identical neighbouring lines (repeated separators, duplicated labels)
    const lines = [];
    let index = 0, next = 0;
    for (const l of ctx.lines) {
      const slot = ctx.slots?.[next];
      if (slot && slot.at === index) {
        slot.at = lines.length;
        next++;
        lines.push(l);
      } else if (l !== lines[lines.length - 1] || l.indexOf("@") !== -1) lines.push(l);
      index++;
    }
    if (ctx.truncated) lines.push("… [map truncated at " + opts.maxChars + " chars; " + ctx.skipped + " more nodes not shown — raise max_chars or use extract]");
    return { text: lines.join("\n"), lines: lines.length, interactive: ctx.interactive, truncated: ctx.truncated, refs: refSeq, ...(ctx.slots && { slots: ctx.slots }) };
  }

  // ------------------------------------------------------------------ target resolution
  function parseTarget(t) {
    if (t === null || t === undefined) return null;
    if (typeof t === "number") return { ref: t };
    if (typeof t === "object") return t;
    const s = String(t).trim();
    let m;
    if ((m = /^(?:@|ref=)(\d+)$/.exec(s))) return { ref: Number(m[1]) };
    if ((m = /^css=(.*)$/s.exec(s))) return { css: m[1] };
    if ((m = /^xpath=(.*)$/s.exec(s))) return { xpath: m[1] };
    if (s.startsWith("//") || s.startsWith("(//")) return { xpath: s };
    if ((m = /^text=(.*)$/s.exec(s))) return { text: unquote(m[1]) };
    if ((m = /^label=(.*)$/s.exec(s))) return { label: unquote(m[1]) };
    if ((m = /^placeholder=(.*)$/s.exec(s))) return { placeholder: unquote(m[1]) };
    if ((m = /^(?:testid|data-testid)=(.*)$/s.exec(s))) return { testid: unquote(m[1]) };
    if ((m = /^id=(.*)$/s.exec(s))) return { id: unquote(m[1]) };
    if ((m = /^name=(.*)$/s.exec(s))) return { name: unquote(m[1]) };
    if ((m = /^role=([a-z]+)(?:\[name=(.*)\])?$/is.exec(s))) return m[2] === undefined ? { role: m[1] } : { role: m[1], name: unquote(m[2]) };
    return { css: s };
  }
  function unquote(s) {
    s = s.trim();
    const m = /^(["'])(.*)\1(i?)$/s.exec(s);
    return m ? m[2] : s;
  }

  function deepQuery(selector, root) {
    const out = [];
    const seen = new Set();
    const scan = (r) => {
      let list;
      try {
        list = r.querySelectorAll(selector);
      } catch (e) {
        throw new Error("invalid_selector: " + selector);
      }
      for (const el of list) if (!seen.has(el)) (seen.add(el), out.push(el));
    };
    scan(root || document);
    // open/closed shadow roots and same-origin frames
    everyElement((el) => {
      const sr = shadowOf(el);
      if (sr) scan(sr);
      const t = tagOf(el);
      if (t === "iframe" || t === "frame") {
        try {
          if (el.contentDocument) scan(el.contentDocument);
        } catch (e) {
          /* cross-origin */
        }
      }
      return true;
    });
    return out;
  }
  function xpathAll(expr, root) {
    const out = [];
    const res = document.evaluate(expr, root || document, null, 7 /* ORDERED_NODE_SNAPSHOT_TYPE */, null);
    for (let i = 0; i < res.snapshotLength; i++) {
      const n = res.snapshotItem(i);
      if (n && n.nodeType === 1) out.push(n);
    }
    return out;
  }
  const matchText = (hay, needle, exact) => {
    const a = lower(hay);
    const b = lower(needle);
    if (!b) return 0;
    if (a === b) return 3;
    if (exact) return 0;
    if (a.startsWith(b)) return 2;
    return a.includes(b) ? 1 : 0;
  };

  function candidatesFor(t, scope) {
    const exact = Boolean(t.exact);
    if (t.css !== undefined) return { list: scope ? [...scope.querySelectorAll(t.css)] : deepQuery(t.css), how: "css" };
    if (t.xpath !== undefined) return { list: xpathAll(t.xpath, scope), how: "xpath" };
    if (t.id !== undefined) {
      const el = document.getElementById(t.id);
      return { list: el ? [el] : deepQuery("[id=" + JSON.stringify(String(t.id)) + "]"), how: "id" };
    }
    if (t.testid !== undefined) {
      const v = JSON.stringify(String(t.testid));
      return { list: deepQuery(`[data-testid=${v}],[data-test-id=${v}],[data-test=${v}],[data-qa=${v}],[data-cy=${v}]`), how: "testid" };
    }
    const inScope = (el) => !scope || scope.contains(el);
    const pool = interactiveList().filter(inScope);
    if (t.role !== undefined) {
      const want = lower(t.role);
      const alias = { select: ["select", "combobox", "listbox"], combobox: ["select", "combobox"], textbox: ["textbox", "searchbox"], listbox: ["listbox", "select"] };
      const roles = alias[want] || [want];
      let list;
      if (INTERACTIVE_ROLES[want] || want === "select" || want === "file" || want === "clickable") list = pool.filter((el) => roles.includes(roleInfo(el).role));
      else {
        list = [];
        everyElement((el) => {
          if (!inScope(el)) return true;
          const r = roleInfo(el).role || implicitRole(el);
          if (r === want) list.push(el);
          return true;
        });
      }
      if (t.name !== undefined) {
        const scored = list.map((el) => [el, matchText(nameOf(el), t.name, exact)]).filter((x) => x[1] > 0);
        const best = Math.max(0, ...scored.map((x) => x[1]));
        list = scored.filter((x) => x[1] === best).map((x) => x[0]);
      }
      return { list, how: "role" };
    }
    if (t.label !== undefined || t.placeholder !== undefined || t.name !== undefined) {
      const fields = pool.filter((el) => /^(textbox|searchbox|select|combobox|listbox|checkbox|radio|switch|slider|spinbutton|file)$/.test(roleInfo(el).role));
      let scored;
      if (t.label !== undefined) scored = fields.map((el) => [el, matchText(nameOf(el), t.label, exact)]);
      else if (t.placeholder !== undefined) scored = fields.map((el) => [el, matchText(attr(el, "placeholder") || "", t.placeholder, exact)]);
      else scored = fields.concat(pool.filter((el) => roleInfo(el).role === "button")).map((el) => [el, lower(attr(el, "name")) === lower(t.name) ? 3 : 0]);
      scored = scored.filter((x) => x[1] > 0);
      const best = Math.max(0, ...scored.map((x) => x[1]));
      return { list: scored.filter((x) => x[1] === best).map((x) => x[0]), how: t.label !== undefined ? "label" : t.placeholder !== undefined ? "placeholder" : "name" };
    }
    if (t.text !== undefined) {
      // 1) interactive elements by accessible name; 2) otherwise the smallest element holding the text
      let scored = pool.map((el) => [el, matchText(nameOf(el), t.text, exact)]).filter((x) => x[1] > 0);
      if (scored.length) {
        const best = Math.max(...scored.map((x) => x[1]));
        let list = scored.filter((x) => x[1] === best).map((x) => x[0]);
        const inner = list.filter((el) => !list.some((o) => o !== el && el.contains(o)));
        if (inner.length) list = inner;
        return { list, how: "text" };
      }
      const hits = [];
      everyElement((el) => {
        if (!inScope(el) && !(scope && el.contains(scope))) return false;
        if (NEVER[tagOf(el)]) return false;
        const own = norm([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(" "));
        const s = matchText(own, t.text, exact) || (el.children.length === 0 ? matchText(el.textContent, t.text, exact) : 0);
        if (s > 0 && inScope(el)) hits.push([el, s]);
        return true;
      });
      if (!hits.length) return { list: [], how: "text" };
      const best = Math.max(...hits.map((x) => x[1]));
      const list = hits.filter((x) => x[1] === best).map((x) => {
        // a text node inside a clickable ancestor means the ancestor is the target
        for (let n = x[0]; n && n.nodeType === 1; n = parentOf(n)) if (roleInfo(n).interactive) return n;
        return x[0];
      });
      return { list: [...new Set(list)], how: "text" };
    }
    if (t.href !== undefined) return { list: pool.filter((el) => roleInfo(el).role === "link" && String(attr(el, "href") || "").includes(t.href)), how: "href" };
    if (t.title !== undefined) return { list: deepQuery("[title]").filter((el) => matchText(attr(el, "title"), t.title, exact) > 0), how: "title" };
    if (t.alt !== undefined) return { list: deepQuery("[alt]").filter((el) => matchText(attr(el, "alt"), t.alt, exact) > 0), how: "alt" };
    return { list: [], how: "none" };
  }
  function implicitRole(el) {
    const tag = tagOf(el);
    if (/^h[1-6]$/.test(tag)) return "heading";
    return { img: "img", table: "table", ul: "list", ol: "list", li: "listitem", nav: "navigation", main: "main", form: "form", dialog: "dialog", article: "article", tr: "row", td: "cell", th: "columnheader", p: "paragraph" }[tag] || "";
  }

  function describe(el) {
    const info = roleInfo(el);
    return { ref: ref(el), role: info.role || implicitRole(el) || tagOf(el), name: cut(nameOf(el), 120), tag: tagOf(el), inFrame: el.ownerDocument !== document };
  }
  function describeTarget(el) {
    if (!el) return {};
    const name = nameOf(el);
    const peers = interactiveList().filter((node) => nameOf(node) === name);
    const form = el.form || null;
    return {
      id: el.id || "",
      href: tagOf(el) === "a" ? attr(el, "href") || "" : "",
      formAction: form ? attr(form, "action") || "" : "",
      formMethod: form ? (attr(form, "method") || "get").toLowerCase() : "",
      inputType: attr(el, "type") || "",
      inForm: Boolean(form),
      nameIndex: Math.max(0, peers.indexOf(el)),
    };
  }
  function brief(el) {
    let s = tagOf(el);
    if (el.id) s += "#" + el.id;
    const cls = norm(attr(el, "class")).split(" ").filter(Boolean).slice(0, 2).join(".");
    if (cls) s += "." + cls;
    const n = cut(nameOf(el) || plainText(el), 50);
    return n ? s + " " + q(n) : s;
  }

  function resolve(target, options) {
    beginPass();
    return resolveNow(target, options || {});
  }
  function resolveNow(target, options) {
    const t = parseTarget(target);
    if (!t) return { ok: false, code: "no_target", message: "this action needs a target" };
    if (t.ref !== undefined) {
      const meta = {};
      const el = element(t.ref, meta);
      if (!el) {
        return { ok: false, code: "stale_reference", message: `@${t.ref} is no longer on the page (${meta.stale === "ambiguous" ? "several look-alikes exist" : refs.has(Number(t.ref)) ? "element removed" : "unknown ref"}); take a new snapshot` };
      }
      const d = describe(el);
      if (meta.rebound) d.rebound = true;
      return { ok: true, matched: 1, how: "ref", ...d };
    }
    let scope = null;
    if (t.within !== undefined) {
      const w = resolveNow(t.within, {});
      if (!w.ok) return { ok: false, code: "scope_not_found", message: "within: " + w.message };
      scope = element(w.ref);
    }
    let found;
    try {
      found = candidatesFor(t, scope);
    } catch (e) {
      return { ok: false, code: "invalid_target", message: String(e.message || e) };
    }
    let list = found.list.filter((el) => el && el.nodeType === 1 && el.isConnected);
    const total = list.length;
    if (!total) return { ok: false, code: "not_found", message: "no element matches " + JSON.stringify(target), how: found.how };
    const wantHidden = t.visible === false || options.allowHidden;
    const vis = list.filter((el) => visible(el));
    let hiddenOnly = false;
    if (vis.length) list = vis;
    else if (!wantHidden) hiddenOnly = true;
    const enabled = list.filter((el) => !isDisabled(el));
    if (enabled.length && enabled.length < list.length && !hiddenOnly) list = enabled;
    let el;
    let warning;
    if (options.countCandidates) return {
      ok: true, matched: total, count: list.length, hidden: hiddenOnly, enabled: enabled.length > 0, first: brief(list[0]),
      candidate: { ok: true, matched: total, how: found.how, ...describe(list[0]), ...(hiddenOnly && { hidden: true }) },
    };
    if (t.nth !== undefined) {
      const i = Number(t.nth) < 0 ? list.length + Number(t.nth) : Number(t.nth);
      el = list[i];
      if (!el) return { ok: false, code: "not_found", message: `nth=${t.nth} but only ${list.length} match`, matched: list.length };
    } else {
      if (list.length > 1 && (t.strict || options.strict)) {
        return { ok: false, code: "ambiguous_target", message: `${list.length} elements match ${JSON.stringify(target)}`, matched: list.length, candidates: list.slice(0, 6).map(brief) };
      }
      el = list[0];
      if (list.length > 1) warning = `${list.length} elements match; used the first (${brief(el)}). Add nth or a narrower target.`;
    }
    const d = describe(el);
    const out = { ok: true, matched: total, how: found.how, ...d };
    if (warning) out.warning = warning;
    if (hiddenOnly) out.hidden = true;
    return out;
  }

  // ------------------------------------------------------------------ one-pass hint scan
  // Finding overlays, consent boxes, error messages and captcha widgets by long selector lists is slow in a DOM
  // engine without a native selector matcher, so all of them are collected in a single walk over the elements.
  const H_CONSENT = /cookie|consent|gdpr|onetrust|cybot|didomi|qc-cmp|truste|usercentrics|cky-|osano|iubenda|klaro|cmplz|borlabs|privacy-banner/i;
  const H_COVER = /overlay|modal|backdrop|cookie|consent|popup|dialog|lightbox|interstitial|paywall|gdpr/i;
  const H_ERROR = /error|invalid-feedback|danger|failure|errormsg/i;
  const H_CAPTCHA = /captcha|cf-turnstile|challenge-(form|stage|running)|cf-challenge/i;
  const H_CAPTCHA_SRC = /recaptcha|hcaptcha|turnstile|challenges\.cloudflare|arkoselabs|funcaptcha|geetest|captcha-delivery|\/cdn-cgi\/challenge-platform\//i;
  function hints() {
    if (pass.hints) return pass.hints;
    const h = { busy: [], consent: [], cover: [], errorStyle: [], alerts: [], invalid: [], captcha: [], dialogs: [], password: [], flowMarks: [], flowControls: [] };
    everyElement((el) => {
      const tag = tagOf(el);
      if (NEVER[tag]) return false;
      const cls = attr(el, "class") || "";
      const key = cls + " " + (el.id || "");
      const role = attr(el, "role");
      if (tag === "progress" || role === "progressbar" || attr(el, "aria-busy") === "true" ||
          BUSY_CLASS.test(cls) || BUSY_ID.test(el.id)) h.busy.push(el);
      if (key.length > 1) {
        if (H_CONSENT.test(key)) h.consent.push(el);
        if (H_COVER.test(key)) h.cover.push(el);
        if (cls && H_ERROR.test(cls)) h.errorStyle.push(el);
        if (H_CAPTCHA.test(key)) h.captcha.push(el);
      }
      const al = attr(el, "aria-label");
      // Collect bounded candidates on this pass. No extra DOM walk or controller round trip.
      if (pass.workflow) {
        if (h.flowControls.length < 48 && (/^(input|select|textarea|button)$/.test(tag) || role === "button")) h.flowControls.push(el);
        if (h.flowMarks.length < 40 && (/^(h[1-6]|legend|progress)$/.test(tag) || role === "heading" || role === "progressbar" || role === "status" ||
          attr(el, "aria-current") === "step" || el.hasAttribute("data-current-step") || el.hasAttribute("data-step") ||
          /step|stage/i.test(key) || (al && FLOW_LABEL.test(al)) || activeListStep(el, key) ||
          (/^(div|span|p|strong|small|b)$/.test(tag) && el.firstChild && el.firstChild.nodeType === 3 && /step|stage|שלב/i.test(el.firstChild.data.slice(0, 100))))) h.flowMarks.push(el);
      }
      if (al && /cookie|consent/i.test(al)) h.consent.push(el);
      if (role === "alert" || role === "alertdialog" || attr(el, "aria-live") === "assertive") h.alerts.push(el);
      if (attr(el, "aria-invalid") === "true") h.invalid.push(el);
      if (role === "dialog" || role === "alertdialog" || attr(el, "aria-modal") === "true" || (tag === "dialog" && el.hasAttribute("open"))) {
        h.dialogs.push(el);
        h.cover.push(el);
      }
      if (el.hasAttribute("data-sitekey")) h.captcha.push(el);
      if (el.hasAttribute("data-error")) h.errorStyle.push(el);
      if (tag === "iframe" && H_CAPTCHA_SRC.test(attr(el, "src") || "")) h.captcha.push(el);
      if (tag === "input" && lower(attr(el, "type")) === "password") h.password.push(el);
      return true;
    });
    for (const sc of document.scripts) if (H_CAPTCHA_SRC.test(attr(sc, "src") || "")) h.captcha.push(sc);
    pass.hints = h;
    return h;
  }

  // ------------------------------------------------------------------ actionability
  const FULL = /^(100%|100vw|100vh|100dvh|100dvw|100svh|100lvh)$/;
  function coversViewport(el) {
    const pos = css(el, "position");
    if (pos !== "fixed" && pos !== "absolute") return false;
    if (css(el, "pointerEvents") === "none") return false;
    const top = css(el, "top"), bottom = css(el, "bottom"), left = css(el, "left"), right = css(el, "right");
    const zero = (v) => v === "0px" || v === "0" || v === "0%";
    const vert = (zero(top) && zero(bottom)) || ((zero(top) || top === "auto" || top === "") && FULL.test(css(el, "height"))) || FULL.test(css(el, "minHeight"));
    const horiz = (zero(left) && zero(right)) || ((zero(left) || left === "auto" || left === "") && FULL.test(css(el, "width"))) || FULL.test(css(el, "minWidth"));
    if (!(vert && horiz)) return false;
    if (pos === "absolute") {
      // only counts when anchored to the page itself
      for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
        const pp = css(p, "position");
        if (pp && pp !== "static") return false;
      }
    }
    return true;
  }
  function zOf(el) {
    // z-index of the outermost positioned ancestor-or-self (what decides paint order at page level)
    let z = 0;
    let positioned = false;
    for (let n = el; n && n !== document.documentElement; n = parentOf(n)) {
      const pos = css(n, "position");
      if (pos && pos !== "static") {
        positioned = true;
        const v = parseInt(css(n, "zIndex"), 10);
        z = Number.isFinite(v) ? v : 0;
      }
    }
    return { z, positioned };
  }
  function overlays() {
    if (pass.overlays) return pass.overlays;
    const out = [];
    const seen = new Set();
    const consider = (el, modal) => {
      if (seen.has(el) || !visible(el)) return;
      seen.add(el);
      if (modal || coversViewport(el)) out.push({ el, modal: Boolean(modal), ...zOf(el) });
    };
    for (const d of registry.modal) if (d.isConnected && d.hasAttribute("open")) consider(d, true);
    for (const el of hints().cover) consider(el, false);
    const body = document.body;
    if (body) {
      for (const a of body.children) {
        consider(a, false);
        for (const b of a.children) consider(b, false);
      }
    }
    pass.overlays = out;
    return out;
  }
  function order(a, b) {
    return a.compareDocumentPosition(b) & 4 ? -1 : 1; // -1: a before b
  }
  // ------------------------------------------------------------------ covers, without layout
  // The light engine has no geometry, so it cannot see where a positioned element ends up. What it can do:
  //   - recognise layers that cover everything by their CSS alone (fixed, all four sides pinned)  -> covered
  //   - prove that a positioned element cannot reach the target (other container, behind it,
  //     pointer-events:none, a few pixels in size, a bar the page leaves room for, …)             -> ignored
  //   - everything else                                                                           -> "needs layout"
  // The caller decides what to do with "needs layout": ask a layout engine, or say that the click cannot be verified.
  const pxOf = (v) => {
    const m = /^(-?\d+(?:\.\d+)?)px$/.exec(v || "");
    return m ? Number(m[1]) : null;
  };
  const isSet = (v) => v !== "" && v !== "auto" && v !== undefined && v !== null;
  const isZero = (v) => v === "0px" || v === "0" || v === "0%";
  function composedContains(outer, inner) {
    for (let n = inner; n; n = parentOf(n)) if (n === outer) return true;
    return false;
  }
  /** Is the translate/scale part of a transform enough to move or shrink the box noticeably? */
  function movedByTransform(el) {
    const tf = css(el, "transform");
    if (!tf || tf === "none") return false;
    // the usual centering pair (left:50% + translateX(-50%)) leaves the box in the middle of its container
    const c = /^translate(X|Y)?\(\s*(-50%)\s*(?:,\s*(-50%)\s*)?\)$/.exec(tf.trim());
    if (c) {
      const xCentred = css(el, "left") === "50%";
      const yCentred = css(el, "top") === "50%";
      if (c[1] === "X" ? xCentred : c[1] === "Y" ? yCentred : c[3] ? xCentred && yCentred : xCentred) return false;
    }
    if (/scale(?:X|Y|3d)?\(\s*0(?:\.0+)?\s*[,)]/.test(tf)) return true;
    for (const m of tf.matchAll(/translate(?:X|Y|3d)?\(([^)]*)\)/g)) {
      for (const part of m[1].split(",")) {
        const v = part.trim();
        const n = parseFloat(v);
        if (Number.isFinite(n) && Math.abs(n) >= (/%$/.test(v) ? 1 : 8)) return true;
      }
    }
    const mx = /matrix\(([^)]*)\)/.exec(tf);
    if (mx) {
      const p = mx[1].split(",").map((x) => parseFloat(x));
      if (Math.abs(p[4] || 0) >= 8 || Math.abs(p[5] || 0) >= 8) return true;
    }
    return /rotate|skew|matrix3d|perspective/.test(tf);
  }
  function positionedLayers() {
    if (pass.layers) return pass.layers;
    const out = [];
    everyElement((el) => {
      if (NEVER[tagOf(el)]) return false;
      if (!shown(el)) return false; // nothing inside a display:none subtree can cover anything
      const pos = css(el, "position");
      if (pos === "fixed" || pos === "absolute") out.push({ el, pos });
      else if (pos === "relative") {
        const moved = ["top", "bottom", "left", "right"].some((side) => {
          const v = pxOf(css(el, side));
          return v !== null && Math.abs(v) >= 8;
        });
        if (moved || movedByTransform(el)) out.push({ el, pos: "shifted" });
      } else if (pos !== "sticky" && movedByTransform(el)) out.push({ el, pos: "shifted" });
      return true;
    });
    pass.layers = out;
    return out;
  }
  /** Where a node is painted relative to a common ancestor: the z-index of the outermost stacking element on the way down. */
  function levelBelow(ancestor, node) {
    const chain = [];
    for (let n = node; n && n !== ancestor; n = parentOf(n)) chain.push(n);
    let positioned = false;
    for (let i = chain.length - 1; i >= 0; i--) {
      const n = chain[i];
      const pos = css(n, "position");
      const isPos = pos && pos !== "static";
      const lifted = isPos || movedByTransform(n) || (parseFloat(css(n, "opacity")) < 1 && css(n, "opacity") !== "");
      if (!lifted) continue;
      positioned = true;
      const z = parseInt(css(n, "zIndex"), 10);
      if (Number.isFinite(z)) return { z, positioned: true, branch: chain[chain.length - 1] };
    }
    return { z: 0, positioned, branch: chain.length ? chain[chain.length - 1] : node };
  }
  function commonAncestor(a, b) {
    const seen = new Set();
    for (let n = a; n; n = parentOf(n)) seen.add(n);
    for (let n = b; n; n = parentOf(n)) if (seen.has(n)) return n;
    return document.documentElement;
  }
  /** true when `layer` is painted above `el` where they overlap */
  function paintsAbove(layer, el) {
    const anc = commonAncestor(layer, el);
    const L = levelBelow(anc, layer);
    const T = levelBelow(anc, el);
    if (L.z < 0 && !(T.positioned && T.z < L.z)) return false; // negative z-index: behind normal content
    if (!T.positioned) return true; // positioned content is painted over content in normal flow
    if (L.z !== T.z) return L.z > T.z;
    return order(T.branch, L.branch) === -1; // same level: the later one in the document wins
  }
  const sideBySide = (el) => {
    const d = styleOf(el).display;
    if (d === "grid" || d === "inline-grid" || d === "table-row") return true;
    return (d === "flex" || d === "inline-flex") && !/^column/.test(css(el, "flexDirection"));
  };
  const vpad = (n) => (pxOf(css(n, "paddingTop")) || 0) + (pxOf(css(n, "paddingBottom")) || 0);
  const vmargin = (n) => Math.max(0, pxOf(css(n, "marginTop")) || 0) + Math.max(0, pxOf(css(n, "marginBottom")) || 0);
  const REPLACED = /^(img|input|button|select|textarea|video|canvas|svg|hr|iframe)$/;
  /** Height an in-flow element takes AT LEAST (px): declared heights, padding and margins, 18px per row of text or control. */
  function blockSize(n, depth) {
    if (n.nodeType !== 1 || NEVER[tagOf(n)] || !shown(n)) return 0;
    const pos = css(n, "position");
    if (pos === "fixed" || pos === "absolute") return 0;
    const h = Math.max(pxOf(css(n, "height")) || 0, pxOf(css(n, "minHeight")) || 0);
    if (h) return h + vmargin(n);
    const beside = sideBySide(n);
    let inner = 0;
    let own = false;
    for (const c of kids(n)) {
      if (c.nodeType === 3) {
        if (c.data.trim()) own = true;
      } else if (c.nodeType === 1 && (depth || 0) < 4) {
        const v = blockSize(c, (depth || 0) + 1);
        inner = beside ? Math.max(inner, v) : inner + v;
      }
    }
    if (!inner && !own && !REPLACED.test(tagOf(n))) return 0;
    return Math.max(inner, own || REPLACED.test(tagOf(n)) ? 18 : 0) + vpad(n) + vmargin(n);
  }
  /**
   * Height a box can have AT MOST (px), or Infinity when nothing bounds it: declared height, else rows of content at a
   * generous line height, plus padding. Used only to rule a layer out, so it errs on the tall side.
   */
  function heightAtMost(n, depth) {
    if (n.nodeType !== 1 || NEVER[tagOf(n)] || !shown(n)) return 0;
    const d = depth || 0;
    const declared = pxOf(css(n, "height"));
    if (declared !== null) return declared;
    const cap = pxOf(css(n, "maxHeight"));
    const floor = pxOf(css(n, "minHeight")) || 0;
    const fs = pxOf(css(n, "fontSize"));
    const line = Math.max(28, fs ? fs * 1.8 : 0);
    let text = 0;
    let inner = 0;
    const beside = sideBySide(n);
    for (const c of kids(n)) {
      if (c.nodeType === 3) text += c.data.trim().length;
      else if (c.nodeType === 1) {
        if (d >= 5) return cap !== null ? cap : Infinity;
        const t = tagOf(c);
        if (/^(img|video|canvas|iframe|object|embed|svg)$/.test(t) && pxOf(css(c, "height")) === null && !c.hasAttribute("height")) return cap !== null ? cap : Infinity;
        const cp = css(c, "position");
        if (cp === "absolute" || cp === "fixed") continue;
        const inlineBox = INLINE_DISPLAY.test(styleOf(c).display);
        const v = heightAtMost(c, d + 1) + (inlineBox ? 0 : vmargin(c));
        // inline children share a row with the text around them
        if (beside || inlineBox) inner = Math.max(inner, v);
        else inner += v;
      }
    }
    const rows = text ? Math.ceil(text / 24) * line : REPLACED.test(tagOf(n)) ? 28 : 0; // 24 characters a line: narrow columns wrap early
    const h = Math.max(floor, (beside ? Math.max(inner, rows) : inner + rows) + vpad(n) + 4);
    return cap !== null ? Math.min(cap, h) : h;
  }
  /** Height a positioned layer can have at most (px). */
  function reachOf(el, f) {
    if (f.H !== null) return f.H + 24;
    const h = heightAtMost(el, 0);
    return Number.isFinite(h) ? h + 24 : 100000;
  }
  function everyChild(el, visit) {
    for (const c of kids(el)) {
      visit(c);
      if (c.nodeType === 1 && !NEVER[tagOf(c)]) everyChild(c, visit);
    }
  }
  /** Least vertical distance between two elements that follow each other in the page (px, biased low; 0 = unknown). */
  function flowBetween(a, b) {
    const anc = commonAncestor(a, b);
    if (!anc || anc === a || anc === b) return 0;
    let ba = a;
    while (parentOf(ba) && parentOf(ba) !== anc) ba = parentOf(ba);
    let bb = b;
    while (parentOf(bb) && parentOf(bb) !== anc) bb = parentOf(bb);
    if (ba === bb || sideBySide(anc)) return 0;
    const aFirst = order(ba, bb) === -1;
    const first = aFirst ? ba : bb;
    const last = aFirst ? bb : ba;
    let px = 0;
    for (let sib = first.nextSibling; sib && sib !== last; sib = sib.nextSibling) px += blockSize(sib, 0);
    return px + flowBeyond(aFirst ? a : b, first, "after").px + flowBeyond(aFirst ? b : a, last, "before").px;
  }
  function inertBy(el) {
    for (let n = el; n && n.nodeType === 1; n = parentOf(n)) if (n.hasAttribute("inert")) return n;
    return null;
  }
  const clipsOverflow = (n) => /hidden|clip/.test(css(n, "overflow") + " " + css(n, "overflowX") + " " + css(n, "overflowY"));
  /** An ancestor that is collapsed to nothing and cuts its content off (a closed accordion made with max-height:0). */
  function collapsedBy(el) {
    const zero = (v) => v === "0px" || v === "0";
    for (let n = parentOf(el); n && n !== document.documentElement; n = parentOf(n)) {
      if (!clipsOverflow(n)) continue;
      if (zero(css(n, "height")) || zero(css(n, "maxHeight")) || zero(css(n, "width")) || zero(css(n, "maxWidth"))) return n;
    }
    return null;
  }
  /**
   * The element sits in content that is moved (transform, large offsets) inside a container that cuts off what sticks
   * out: a slide of a carousel that is not the current one. Whether it is in view is a question for layout.
   */
  function clippedMaybe(el) {
    let moved = null;
    for (let n = el; n && n !== document.body && n !== document.documentElement; n = parentOf(n)) {
      if (moved && clipsOverflow(n)) return { clip: n, moved };
      if (moved) continue;
      if (movedByTransform(n)) moved = n;
      else {
        const pos = css(n, "position");
        if (pos === "absolute" || pos === "relative") {
          for (const side of ["left", "right", "top", "bottom"]) {
            const v = css(n, side);
            const px = pxOf(v);
            if ((px !== null && px <= -40) || (/%$/.test(v) && (parseFloat(v) >= 100 || parseFloat(v) <= -50))) moved = n;
          }
        }
      }
    }
    return null;
  }
  /** A fixed layer pushed fully out of the window with a transform (an off-canvas menu that is closed). */
  function parkedOffscreen(el, f) {
    const m = /translate(X|Y)?\(\s*(-?\d+(?:\.\d+)?)%(?:\s*,\s*(-?\d+(?:\.\d+)?)%?)?\s*\)/.exec(css(el, "transform") || "");
    if (!m) return false;
    const x = m[1] === "Y" ? 0 : Number(m[2]);
    const y = m[1] === "Y" ? Number(m[2]) : m[1] === "X" ? 0 : Number(m[3] || 0);
    if (x <= -100 && isZero(f.left)) return true;
    if (x >= 100 && (isZero(f.right) || (isZero(f.left) && f.fullW))) return true;
    if (y <= -100 && isZero(f.top)) return true;
    if (y >= 100 && (isZero(f.bottom) || (isZero(f.top) && f.fullH))) return true;
    return false;
  }
  /** Rough height of the page content between an element and the start or end of a container (px, biased low). */
  function flowBeyond(el, limit, dir) {
    let px = 0;
    let rows = 0;
    const sizeOf = blockSize;
    for (let n = el; n && n !== limit && n !== document.documentElement; n = parentOf(n)) {
      const parent = parentOf(n);
      if (!parent) break;
      if (sideBySide(parent)) continue; // siblings sit beside the element, not above or below it
      for (let sib = dir === "after" ? n.nextSibling : n.previousSibling; sib; sib = dir === "after" ? sib.nextSibling : sib.previousSibling) {
        const v = sizeOf(sib, 0);
        if (v) {
          px += v;
          rows++;
        }
        if (px > 900) return { px, rows };
      }
      // room the page itself leaves at that end of the container
      const pad = pxOf(css(parent, dir === "after" ? "paddingBottom" : "paddingTop")) || 0;
      px += pad;
    }
    return { px, rows };
  }
  /** Does an ancestor of `el` leave at least `size` px of room on that side (padding or margin)? */
  function roomLeft(el, side, size) {
    const P = "padding" + side;
    const M = "margin" + side;
    for (let n = el; n && n.nodeType === 1; n = parentOf(n)) {
      if ((pxOf(css(n, P)) || 0) >= size - 4 || (pxOf(css(n, M)) || 0) >= size - 4) return true;
    }
    return false;
  }
  /**
   * Width an element has AT LEAST (px), as far as declared sizes prove it; null when they do not. Conservative: a box
   * in a flex or grid row, a float, a table cell or anything sized by an expression counts as unknown.
   */
  function widthAtLeast(el, depth) {
    if (!el || el.nodeType !== 1 || depth > 8) return null;
    const t = tagOf(el);
    if (t === "html") return window.innerWidth || 1024;
    const parent = parentOf(el);
    // width of the box the element is laid out in: the parent's width without its padding
    let innerKnown = false;
    let innerValue = null;
    const parentInner = () => {
      if (innerKnown) return innerValue;
      innerKnown = true;
      if (!parent) return null;
      const pw = widthAtLeast(parent, depth + 1);
      if (pw === null) return null;
      let pad = 0;
      for (const side of ["paddingLeft", "paddingRight"]) {
        const pv = css(parent, side);
        const px = pxOf(pv);
        if (pv && px === null) return null;
        pad += px || 0;
      }
      innerValue = Math.max(0, pw - pad);
      return innerValue;
    };
    const percentOf = (text) => {
      const m = /^([\d.]+)%$/.exec(text || "");
      return m ? Number(m[1]) / 100 : null;
    };
    const w = css(el, "width");
    let v = pxOf(w);
    if (v === null) {
      const pct = percentOf(w);
      const display = styleOf(el).display;
      const inFlow = !/^(?:absolute|fixed)$/.test(css(el, "position")) && /^(?:|none)$/.test(css(el, "float") || "");
      // children of a flex column are stretched to its width; in a flex row, a grid or a table they share it
      const pd = parent ? styleOf(parent).display : "";
      const column = /flex/.test(pd) && /^column/.test(css(parent, "flexDirection") || "") && /^(?:|normal|stretch)$/.test(css(parent, "alignItems") || "") && /^(?:|auto|normal|stretch)$/.test(css(el, "alignSelf") || "");
      const rowChild = /flex|grid|table/.test(pd) && !column;
      const fills = pct !== null ? pct : (!w || w === "auto") && (t === "body" || /^(?:block|flex|grid|list-item|flow-root)$/.test(display)) ? 1 : null;
      if (fills !== null && inFlow && !rowChild) {
        const inner = parentInner();
        let own = 0;
        if (pct === null) {
          for (const side of ["marginLeft", "marginRight"]) {
            const mv = css(el, side);
            if (!mv || mv === "auto") continue;
            const px = pxOf(mv);
            if (px === null) own = null;
            else if (own !== null) own += Math.max(0, px);
          }
        }
        if (inner !== null && own !== null) v = Math.max(0, inner * fills - own);
      } else if (!rowChild && inFlow && (t === "input" || t === "textarea") && (!w || w === "auto") && /^(?:text|search|email|tel|url|password|)$/.test((attr(el, "type") || "").toLowerCase())) {
        const size = Number(attr(el, t === "textarea" ? "cols" : "size"));
        if (!size || size >= 15) v = 120; // the default text field is wider than this in every browser
      }
    }
    const minW = pxOf(css(el, "minWidth"));
    if (v === null) return minW;
    // a cap: in px, or as a share of the box the element is laid out in
    const maxRaw = css(el, "maxWidth");
    if (maxRaw && maxRaw !== "none") {
      let cap = pxOf(maxRaw);
      if (cap === null && percentOf(maxRaw) !== null) {
        const inner = parentInner();
        cap = inner === null ? null : inner * percentOf(maxRaw);
      }
      if (cap === null) return minW; // capped by an expression that cannot be evaluated here
      v = Math.min(v, cap);
    }
    if (minW !== null) v = Math.max(v, minW);
    return v;
  }
  function boxFacts(get) {
    const top = get("top"), bottom = get("bottom"), left = get("left"), right = get("right");
    const w = get("width"), h = get("height");
    const W = pxOf(w), H = pxOf(h);
    const vw = window.innerWidth || 1024, vh = window.innerHeight || 768;
    const fullW = (isZero(left) && isZero(right)) || ((isZero(left) || !isSet(left)) && (FULL.test(w) || (W !== null && W >= vw))) || FULL.test(get("minWidth"));
    const fullH = (isZero(top) && isZero(bottom)) || ((isZero(top) || !isSet(top)) && (FULL.test(h) || (H !== null && H >= vh))) || FULL.test(get("minHeight"));
    // "pinned": the box starts at a corner of its container by declaration (not wherever the flow happens to put it)
    const pinned = (isZero(top) || isZero(bottom)) && (isZero(left) || isZero(right));
    return { top, bottom, left, right, W, H, fullW, fullH, pinned };
  }
  function containingBlock(el, includeSelf) {
    for (let p = includeSelf ? el : parentOf(el); p && p !== document.documentElement; p = parentOf(p)) {
      if (p === document.body) {
        const bp = css(p, "position");
        return bp && bp !== "static" ? p : null;
      }
      const pp = css(p, "position");
      if (pp && pp !== "static") return p;
      // these also make an ancestor the containing block of fixed and absolute children
      const tf = css(p, "transform");
      if (tf && tf !== "none") return p;
      const fl = css(p, "filter");
      if (fl && fl !== "none") return p;
      const ps = css(p, "perspective");
      if (ps && ps !== "none") return p;
      if (/paint|layout|strict|content/.test(css(p, "contain")) || /transform|perspective|filter/.test(css(p, "willChange"))) return p;
    }
    return null;
  }
  /** ::before / ::after boxes that are positioned by a style rule (a "stretched link", a veil drawn with ::after, …). */
  let pseudoRuleCache = { key: "", rules: [], groups: [], unknown: true };
  /** "a, b:not(.c, .d), e" -> ["a", "b:not(.c, .d)", "e"]: commas inside brackets and strings do not separate selectors. */
  function splitSelectorList(text) {
    const out = [];
    let depth = 0;
    let quote = "";
    let from = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "\\") i++;
      else if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
      else if (ch === "," && depth === 0) {
        out.push(text.slice(from, i));
        from = i + 1;
      }
    }
    out.push(text.slice(from));
    return out;
  }
  function pseudoRules() {
    // the rule list only changes when style sheets do: key it by how many sheets and rules there are
    let key = "";
    try {
      for (const sheet of document.styleSheets) {
        let n = -1;
        try {
          n = sheet.cssRules.length;
        } catch (e) {
          n = -1;
        }
        key += n + ",";
      }
    } catch (e) {
      key = "x";
    }
    if (key === pseudoRuleCache.key) return pseudoRuleCache.rules;
    const rules = [];
    const generated = []; // selectors of elements whose ::before / ::after draws something
    let unknown = key === "x"; // some rules could not be read: nothing can be proven about generated content
    const visit = (list, depth) => {
      for (const r of list) {
        if (r.cssRules && !r.selectorText) {
          let applies = true;
          try {
            if (r.media && r.media.mediaText && typeof window.matchMedia === "function") applies = window.matchMedia(r.media.mediaText).matches;
          } catch (e) {
            applies = true;
          }
          if (applies && depth < 4) visit(r.cssRules, depth + 1);
          continue;
        }
        const sel = r.selectorText;
        if (!sel || !r.style || sel.indexOf(":") === -1 || !/::?(?:before|after)\b/i.test(sel)) continue;
        const pos = r.style.position;
        const positioned = pos === "absolute" || pos === "fixed";
        let content = "";
        try {
          content = r.style.getPropertyValue("content") || "";
        } catch (e) {
          content = "?";
        }
        const draws = content !== "" && content !== "none" && content !== "normal";
        if (!positioned && !draws) continue;
        for (const part of splitSelectorList(sel)) {
          const m = /^(.*?)::?(before|after)\s*$/i.exec(part.trim());
          if (!m) continue;
          const base = m[1].trim() || "*";
          if (positioned && rules.length < 300) rules.push({ base, which: m[2].toLowerCase(), style: r.style, pos });
          if (draws) {
            if (generated.length >= 4000) unknown = true;
            else generated.push(base);
          }
        }
      }
    };
    try {
      for (const sheet of document.styleSheets) {
        try {
          visit(sheet.cssRules, 0);
        } catch (e) {
          unknown = true; // unreadable sheet
        }
      }
    } catch (e) {
      unknown = true; // no access to the style sheets
    }
    // tested in groups: one call per 40 selectors instead of one per selector
    const groups = [];
    const probeEl = document.documentElement;
    for (let i = 0; i < generated.length && !unknown; i += 40) {
      const group = generated.slice(i, i + 40);
      try {
        probeEl.matches(group.join(","));
        groups.push(group.join(","));
      } catch (e) {
        for (const one of group) {
          try {
            probeEl.matches(one);
            groups.push(one);
          } catch (e2) {
            unknown = true; // a selector this engine cannot evaluate
          }
        }
      }
    }
    pseudoRuleCache = { key, rules, groups, unknown };
    return rules;
  }
  /** Does a style rule give this element a ::before or ::after that draws something? "true" also when that cannot be known. */
  function generatesContent(el) {
    pseudoRules();
    if (pseudoRuleCache.unknown) return true;
    for (const group of pseudoRuleCache.groups) {
      try {
        if (el.matches(group)) return true;
      } catch (e) {
        return true;
      }
    }
    return false;
  }
  const PLAIN_BOX = /^(?:div|span|section|aside|header|footer|nav|main|article|a|i|b|em|strong|small|label|output)$/;
  const NO_LENGTH = /^(?:|auto|none|normal|0(?:\.0+)?(?:[a-z]+|%)?)$/i;
  const SIDES = ["Top", "Right", "Bottom", "Left"];
  /**
   * Proof that an element draws no box at all: a plain container with no text, no replaced content, no size, padding,
   * border, margin or generated content, at any depth. (An empty holder for toasts or notifications is the usual case.)
   * Anything that cannot be proven counts as "may draw something".
   */
  function rendersNothing(root) {
    const known = pass.nothing.get(root);
    if (known !== undefined) return known;
    let budget = 60;
    const bare = (n, isRoot) => {
      if (--budget < 0) return false;
      const t = tagOf(n);
      if (!(PLAIN_BOX.test(t) || t.indexOf("-") > 0) || shadowOf(n)) return false;
      const disp = styleOf(n).display;
      if (!/^(?:block|inline|contents|flow-root|flex)$/.test(disp)) return false; // an inline-block keeps a line open even when empty
      if (!NO_LENGTH.test(css(n, "height")) || !NO_LENGTH.test(css(n, "minHeight")) || isSet(css(n, "aspectRatio"))) return false;
      if (isRoot && isSet(css(n, "top")) && isSet(css(n, "bottom"))) return false; // stretched between two edges
      for (const side of SIDES) {
        if (!NO_LENGTH.test(css(n, "padding" + side))) return false;
        if (!isRoot && !NO_LENGTH.test(css(n, "margin" + side))) return false;
        const bs = css(n, "border" + side + "Style");
        if (bs && bs !== "none" && bs !== "hidden" && !NO_LENGTH.test(css(n, "border" + side + "Width"))) return false;
      }
      if (generatesContent(n)) return false;
      const keepsSpace = /^(?:pre|pre-wrap|pre-line|break-spaces)$/.test(css(n, "whiteSpace"));
      for (let c = n.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          if (c.data && (keepsSpace || /[^ \t\n\r\f]/.test(c.data))) return false;
        } else if (c.nodeType === 1) {
          if (NEVER[tagOf(c)] || !shown(c)) continue;
          const cp = css(c, "position");
          if (cp === "absolute" || cp === "fixed") continue; // out of the flow: a layer of its own, judged on its own
          if (disp === "flex") return false; // items of a flex container can be sized by the container
          if (!bare(c, false)) return false;
        }
      }
      return true;
    };
    let v = false;
    try {
      v = bare(root, true);
    } catch (e) {
      v = false;
    }
    pass.nothing.set(root, v);
    return v;
  }
  function pseudoLayers() {
    if (pass.pseudo) return pass.pseudo;
    const out = [];
    for (const r of pseudoRules()) {
      let hosts = [];
      try {
        hosts = document.querySelectorAll(r.base); // rules of the document's sheets do not reach into shadow trees
      } catch (e) {
        continue; // a selector this engine cannot evaluate
      }
      for (const host of hosts) if (out.length < 400) out.push({ host, style: r.style, pos: r.pos, which: r.which });
    }
    pass.pseudo = out;
    return out;
  }
  /** One short row of text (a ribbon, a badge, a "×"): a small box even when no size is declared. */
  const shortLabel = (el) => plainText(el).length <= 40 && heightAtMost(el, 0) <= 64;
  const offscreen = (v) => {
    const n = parseFloat(v);
    return Number.isFinite(n) && (/%$/.test(v) ? n <= -100 : n <= -400);
  };

  // Compare explicit CSS coordinates only when boxes share an origin.
  // Give up for unknown sizing, transforms or escaping descendants.
  function separateLayer(el, layer) {
    if (layer.pos !== "absolute" || layer.pseudo || css(layer.node, "transform") !== "none") return false;
    const length = (node, prop) => {
      const v = css(node, prop);
      return v ? pxOf(v) ?? Infinity : 0;
    };
    const transform = n => (css(n, "transform") || "none") !== "none";
    const border = (n, side) => length(n, "border" + side + "Width") + length(n, "padding" + side);
    if (css(el, "position") === "absolute" && !transform(el) && containingBlock(el, false) === layer.block) {
      // Two independently positioned controls may occupy different rows.
      const apart = (side, end, dimension) => {
        const edge = n => length(n, side.toLowerCase()) + length(n, "margin" + side);
        const extent = n => {
          const min = "min" + dimension;
          const size = Math.max(length(n, dimension.toLowerCase()), isSet(css(n, min)) ? length(n, min) : 0);
          const extra = border(n, side) + border(n, end);
          return css(n, "boxSizing") === "border-box" ? Math.max(size, extra) : size + extra;
        };
        const a = edge(el), b = edge(layer.node);
        if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
        return a + extent(el) <= b || b + extent(layer.node) <= a;
      };
      return apart("Top", "Bottom", "Height") || apart("Left", "Right", "Width");
    }
    // A side panel can be entirely beyond a narrow in-flow column.
    // Include the browser's default body margin in the column's outer edge.
    const x = pxOf(layer.f.left);
    if (x === null || x <= 0) return false;
    const parent = layer.block || document.body;
    if (!parent || !composedContains(parent, el) || parent === el || sideBySide(parent) || css(parent, "direction") === "rtl" ||
        (!layer.block && transform(parent))) return false;
    const inset = n => length(n, "marginLeft") + border(n, "Left");
    let column = el;
    let minimum = 0;
    while (parentOf(column) !== parent) {
      if (transform(column) || /^(?:fixed|absolute|sticky)$/.test(css(column, "position")) ||
          (css(column, "position") === "relative" && (isSet(css(column, "left")) || isSet(css(column, "right"))))) return false;
      minimum = Math.max(pxOf(css(column, "width")) || 0, minimum) + inset(column);
      column = parentOf(column);
    }
    const width = pxOf(css(column, "width"));
    if (width === null || width <= 0 || minimum > width || transform(column) || !/^(?:block|flow-root)$/.test(styleOf(column).display) ||
        !/^(?:|static|relative)$/.test(css(column, "position")) || !/^(?:|none)$/.test(css(column, "float")) ||
        isSet(css(column, "left")) || isSet(css(column, "right"))) return false;
    const min = isSet(css(column, "minWidth")) ? length(column, "minWidth") : 0;
    const edge = (layer.block ? length(parent, "paddingLeft") : inset(parent)) + inset(column) +
      Math.max(width, min) + border(column, "Right");
    const margin = length(layer.node, "marginLeft");
    return Number.isFinite(margin) && edge <= x + Math.min(0, margin);
  }

  /**
   * No-layout answer to "does another layer swallow a click on this element?".
   *   { cover, certain: true }    CSS alone shows a layer over the whole window
   *   { cover, certain: false }   very likely covered (a layer fills the element's container or the page)
   *   { maybe: [layers] }         positioned layers that may or may not reach it: needs layout
   *   { maybe: [] }               nothing can be in the way
   * Entries are { el, label }: the element (or the host of a pseudo-element) and how to name it.
   */
  function coverAnalysis(el) {
    const res = { cover: null, certain: false, maybe: [] };
    // top layer: an open modal dialog makes everything outside it inert
    for (const d of registry.modal) {
      if (d.isConnected && d.hasAttribute("open") && visible(d) && !composedContains(d, el)) return { cover: { el: d, label: brief(d) }, certain: true, maybe: [] };
    }
    const maybe = (layer) => {
      if (res.maybe.length < 6) res.maybe.push(layer);
    };
    /**
     * layer: { node (element, or host of the pseudo-element), label, pos, f (box facts), block (containing block or null),
     *          moved (transformed away), small (content is a short label), reach(): height at most, pseudo }
     */
    const classify = (layer) => {
      const f = layer.f;
      const L = layer.node;
      if (f.W === 0 || f.H === 0) return;
      if (f.W !== null && f.H !== null && f.W <= 20 && f.H <= 20) return; // a few pixels: an icon, a visually-hidden helper
      if (offscreen(f.left) || offscreen(f.top) || offscreen(f.right) || offscreen(f.bottom)) return;
      // parked outside its container with an offset at least as large as its own size (an off-canvas panel at left:-300px)
      const out = (edge, size) => pxOf(edge) !== null && size !== null && pxOf(edge) + size <= 0;
      if (out(f.left, f.W) || out(f.right, f.W) || out(f.top, f.H) || out(f.bottom, f.H)) return;
      const block = layer.block;
      const wholeArea = f.fullW && f.fullH;
      if (!wholeArea && separateLayer(el, layer)) return;
      // A layer pinned to one side of the container that also holds the target (the icon button inside a search field,
      // a "show password" toggle, a clear "×"). A click may land at a quarter of the target's width from either side
      // (see hitPoint), so the target stays reachable when the layer reaches less than three quarters across it. The
      // same holds for a low layer pinned to the top or the bottom of a tall target.
      if (layer.pos === "absolute" && block && !layer.moved && !layer.pseudo && composedContains(block, el)) {
        const reach = (a, b, size) => {
          if (size === null) return null;
          const pa = pxOf(a), pb = pxOf(b);
          if (isSet(a) && isSet(b)) return null;
          const off = isSet(a) ? pa : isSet(b) ? pb : null;
          return off === null || off < 0 ? null : off + size;
        };
        const rx = reach(f.left, f.right, f.W);
        if (rx !== null) {
          const tw = widthAtLeast(el, 0);
          if (tw !== null && rx + 8 < tw * 0.75) return;
        }
        const ry = reach(f.top, f.bottom, f.H);
        if (ry !== null) {
          const th = pxOf(css(el, "height"));
          if (th !== null && ry + 4 < th * 0.75) return;
        }
      }
      // size when nothing declares it: a short label is a small box
      const lowBox = f.H !== null ? f.H <= 48 : layer.small;
      const narrowBox = f.W !== null ? f.W <= 220 : layer.small;

      if (layer.pos === "shifted") {
        // moved out of its own place: only matters close to the target
        const anc = commonAncestor(L, el);
        let up = 0;
        for (let n = el; n && n !== anc; n = parentOf(n)) up++;
        let down = 0;
        for (let n = L; n && n !== anc; n = parentOf(n)) down++;
        if (up <= 3 && down <= 2) maybe(layer);
        return;
      }
      if (layer.pos === "fixed" && !block) {
        if (layer.parked) return;
        if (wholeArea) {
          if (layer.moved || layer.pseudo) maybe(layer); // full size but moved by a transform, or drawn by a pseudo-element: layout decides
          else if (!f.pinned) maybe(layer); // full size, but where it starts is left to the flow: layout decides
          else if (!res.cover || !res.certain) Object.assign(res, { cover: layer, certain: true });
          return;
        }
        const widget = lowBox && narrowBox ? true : f.W !== null && f.H !== null && f.W <= 160 && f.H <= 160;
        if (f.fullW || widget) {
          // a bar across the page, or a small widget in a corner: it can hold on to the target only at the page edge it is
          // pinned to, because a click first scrolls its target to the middle of the window
          const edge = isSet(f.bottom) && !isSet(f.top) ? "after" : isSet(f.top) && !isSet(f.bottom) ? "before" : "both";
          const hmax = f.H !== null ? f.H : widget ? 160 : layer.heightMax();
          if (f.fullW && edge !== "both" && Number.isFinite(hmax) && roomLeft(el, edge === "after" ? "Bottom" : "Top", hmax)) return;
          const size = Number.isFinite(hmax) ? hmax : 100000;
          const far = (dir) => flowBeyond(el, null, dir).px >= size + 60;
          if (edge === "after" ? far("after") : edge === "before" ? far("before") : far("after") && far("before")) return;
          return void maybe(layer);
        }
        if (f.fullH) {
          // a panel down one side: harmless when the content is laid out beside it
          const side = isSet(f.right) && !isSet(f.left) ? "Right" : "Left";
          if (f.W !== null && roomLeft(el, side, f.W)) return;
        }
        return void maybe(layer);
      }
      // position:absolute (or fixed inside a transformed container)
      if (block && !composedContains(block, el)) {
        // the layer belongs to another container; it reaches the target only if it hangs out of that container (an open menu)
        const clips = /hidden|clip|auto|scroll/.test(css(block, "overflow") + " " + css(block, "overflowX") + " " + css(block, "overflowY"));
        if (clips || (wholeArea && !layer.moved)) return;
        const pinnedInside = !layer.moved && [f.top, f.bottom, f.left, f.right].every((v) => !isSet(v) || (pxOf(v) !== null && pxOf(v) >= 0 && pxOf(v) <= 48));
        if (lowBox && narrowBox && pinnedInside) return;
        // which way it hangs out: pinned to the container's top it can only reach what comes after the container's top
        // edge; pinned to its bottom, only what comes before the bottom edge
        if (!layer.moved && !sideBySide(commonAncestor(block, el))) {
          const pct = (v) => (/%$/.test(v) ? parseFloat(v) : null);
          const nonNeg = (v) => (pxOf(v) !== null ? pxOf(v) >= 0 : pct(v) !== null ? pct(v) >= 0 : false);
          const targetFirst = order(el, block) === -1;
          const growsDown = isSet(f.top) ? nonNeg(f.top) : !isSet(f.bottom);
          const growsUp = !isSet(f.top) && isSet(f.bottom) && nonNeg(f.bottom);
          if (targetFirst && growsDown) return;
          if (!targetFirst && growsUp) return;
        }
        if (flowBetween(block, el) >= (lowBox ? 56 : layer.reach())) return;
        return void maybe(layer);
      }
      if (wholeArea) {
        if (layer.moved) maybe(layer);
        else if (!res.cover) Object.assign(res, { cover: layer, certain: false });
        return;
      }
      if (!block) {
        // pinned to the page itself at a known distance from the top: it ends somewhere, and content further down is clear
        const t = pxOf(f.top);
        if (t !== null && t >= 0 && !isSet(f.bottom) && !layer.moved && flowBeyond(el, null, "before").px >= t + layer.reach() + 40) return;
        return void maybe(layer);
      }
      // a small label pinned near the top or bottom edge of the container (ribbon, badge, close button):
      // it cannot reach a target that has at least two rows of content between itself and that edge
      if (lowBox && !f.fullH) {
        const t = pxOf(f.top), b = pxOf(f.bottom);
        if (t !== null && t >= 0 && t <= 24 && flowBeyond(el, block, "before").rows >= 2) return;
        if (b !== null && b >= 0 && b <= 24 && flowBeyond(el, block, "after").rows >= 2) return;
      }
      maybe(layer);
    };

    for (const item of positionedLayers()) {
      const L = item.el;
      if (L === el || composedContains(L, el) || composedContains(el, L)) continue;
      if (!visible(L) || css(L, "pointerEvents") === "none" || inertBy(L)) continue;
      if (!paintsAbove(L, el)) continue;
      const f = boxFacts((prop) => css(L, prop));
      if (/rect\(\s*0/.test(css(L, "clip")) || /inset\(\s*(50%|100%)/.test(css(L, "clipPath"))) continue;
      if (rendersNothing(L)) continue; // an empty holder: no box to click on
      classify({
        node: L,
        label: brief(L),
        pos: item.pos,
        f,
        block: item.pos === "shifted" ? null : containingBlock(L, false),
        moved: movedByTransform(L),
        parked: item.pos === "fixed" && parkedOffscreen(L, f),
        small: shortLabel(L),
        reach: () => reachOf(L, f),
        heightMax: () => (f.H !== null ? f.H : heightAtMost(L, 0)),
        pseudo: false,
      });
    }
    for (const p of pseudoLayers()) {
      const host = p.host;
      if (host === el) continue; // the element's own decoration: a click on it is a click on the element
      if (!visible(host) || css(host, "pointerEvents") === "none" || p.style.pointerEvents === "none") continue;
      if (p.style.display === "none" || p.style.content === "none" || p.style.visibility === "hidden") continue;
      const z = parseInt(p.style.zIndex, 10);
      if (Number.isFinite(z) && z < 0) continue; // behind the content
      const inside = composedContains(host, el);
      if (!inside) {
        // painted with its host: compare the host's place in the page with the target's
        const anc = commonAncestor(host, el);
        const T = levelBelow(anc, el);
        const H = levelBelow(anc, host);
        const hz = H.positioned && H.z !== 0 ? H.z : Number.isFinite(z) ? z : 0;
        if (T.positioned && (T.z > hz || (T.z === hz && order(T.branch, H.branch) !== -1))) continue;
      } else {
        // a pseudo-element of an ancestor lies over that ancestor's ordinary content, unless the target is lifted above it
        const T = levelBelow(host, el);
        if (T.positioned && T.z > (Number.isFinite(z) ? z : 0)) continue;
      }
      const get = (prop) => {
        const v = p.style[prop];
        if (v) return v;
        if (/^(top|right|bottom|left)$/.test(prop) && p.style.inset) {
          const parts = String(p.style.inset).trim().split(/\s+/);
          const i = { top: 0, right: 1, bottom: 2, left: 3 }[prop];
          return parts[i] !== undefined ? parts[i] : i === 3 ? (parts[1] !== undefined ? parts[1] : parts[0]) : parts[0];
        }
        return "";
      };
      const f = boxFacts(get);
      const tf = String(p.style.transform || "");
      if (p.pos === "absolute") {
        // drawn inside a small positioned control (the two strokes of a "×" button): it stays within that control
        const hp = css(host, "position");
        const hw = pxOf(css(host, "width")), hh = pxOf(css(host, "height"));
        if (hp && hp !== "static" && hw !== null && hh !== null && hw <= 48 && hh <= 48 && (f.W === null || f.W <= 48) && (f.H === null || f.H <= 48)) continue;
      }
      classify({
        node: host,
        label: `::${p.which} of ${brief(host)}`,
        pos: p.pos,
        f,
        block: p.pos === "fixed" ? containingBlock(host, false) : containingBlock(host, true),
        moved: Boolean(tf) && tf !== "none",
        parked: false,
        small: false,
        reach: () => (f.H !== null ? f.H + 24 : 100000),
        heightMax: () => (f.H !== null ? f.H : Infinity),
        pseudo: true,
      });
    }
    return res;
  }

  /** Offset of an element's own frame inside the top-level viewport (nested same-origin frames). */
  function frameOffset(el) {
    let dx = 0, dy = 0;
    let view = el.ownerDocument.defaultView;
    for (let depth = 0; view && view !== window && depth < 8; depth++) {
      let fe = null;
      try {
        fe = view.frameElement;
      } catch (e) {
        fe = null;
      }
      if (!fe) break;
      const r = fe.getBoundingClientRect();
      dx += r.left + fe.clientLeft;
      dy += r.top + fe.clientTop;
      view = fe.ownerDocument.defaultView;
    }
    return { dx, dy };
  }
  function deepHit(doc, x, y) {
    let top = doc.elementFromPoint(x, y);
    for (let i = 0; top && i < 10; i++) {
      const sr = top.shadowRoot || registry.closedShadow.get(top);
      const inner = sr && typeof sr.elementFromPoint === "function" ? sr.elementFromPoint(x, y) : null;
      if (!inner || inner === top) break;
      top = inner;
    }
    return top;
  }
  // Called on a frame's owner in its parent document. Its content may be
  // opaque here. Inspect only the owner and this document's hit-test result.
  function frameOwner(el, point) {
    beginPass();
    if (!el.isConnected || !visible(el)) return { ok: false, code: "not_visible", message: "the frame is hidden" };
    if (!point) {
      if (!el.clientWidth || !el.clientHeight) return { ok: false, code: "not_visible", message: "the frame has no visible content area" };
      return { ok: true, local: Boolean(el.contentDocument), slot: frameSlot(el), sandbox: el.getAttribute("sandbox") };
    }
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || !el.offsetWidth || !el.offsetHeight) return { ok: false, code: "not_visible", message: "the frame has no visible size" };
    const cs = styleOf(el).raw;
    const x = r.left + (point.x + el.clientLeft + (parseFloat(cs.paddingLeft) || 0)) * r.width / el.offsetWidth;
    const y = r.top + (point.y + el.clientTop + (parseFloat(cs.paddingTop) || 0)) * r.height / el.offsetHeight;
    const hit = deepHit(el.ownerDocument, x, y);
    if (!hit) return { ok: false, code: "not_visible", message: "the frame is outside its parent's viewport" };
    if (hit !== el) return { ok: false, code: "obscured", by: brief(hit), message: "another element covers the frame: " + brief(hit) };
    return { ok: true, x, y };
  }
  function hitPoint(el, scroll = true) {
    // layout engines only
    try {
      if (scroll && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    } catch (e) {
      /* ignore */
    }
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return { ok: false, code: "not_visible", message: "element has no size on screen" };
    const doc = el.ownerDocument;
    const view = doc.defaultView || window;
    const vw = view.innerWidth, vh = view.innerHeight;
    const pts = [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75]].map(([fx, fy]) => [r.left + r.width * fx, r.top + r.height * fy]).filter(([x, y]) => x >= 0 && y >= 0 && x < vw && y < vh);
    if (!pts.length) return { ok: false, code: "not_visible", message: "element is outside the viewport and cannot be scrolled into view" };
    const off = frameOffset(el);
    const root = el.getRootNode();
    let blocker = null;
    for (const [x, y] of pts) {
      const top = deepHit(doc, x, y);
      if (!top) continue;
      const hit = top === el || el.contains(top) || (tagOf(top) === "label" && top.control === el) || (root !== doc && root.host && root.host === top && !(root.host.shadowRoot || registry.closedShadow.get(root.host)));
      if (hit) {
        if (view !== window) {
          // inside a frame: the frame itself must be what the top-level document shows at that point
          let fe = null;
          try {
            fe = view.frameElement;
          } catch (e) {
            fe = null;
          }
          const outer = deepHit(document, x + off.dx, y + off.dy);
          let ok = false;
          for (let f = fe; f; ) {
            if (outer === f) ok = true;
            let v = null;
            try {
              v = f.ownerDocument.defaultView;
              f = v && v !== window ? v.frameElement : null;
            } catch (e) {
              f = null;
            }
          }
          if (!ok && outer) {
            blocker = blocker || outer;
            continue;
          }
        }
        return { ok: true, x: x + off.dx, y: y + off.dy };
      }
      if (top.contains(el) && css(el, "pointerEvents") === "none") continue;
      blocker = blocker || top;
    }
    if (!blocker) return { ok: false, code: "not_visible", message: "nothing is hit at the element's position" };
    if (blocker.contains(el)) {
      // The click lands on a container of the element. Either that container draws a layer over its content with
      // ::before / ::after, or the element is cut off at that position (overflow hidden).
      for (const which of ["::after", "::before"]) {
        try {
          const ps = view.getComputedStyle(blocker, which);
          if (ps && ps.content && ps.content !== "none" && ps.content !== "normal" && /absolute|fixed/.test(ps.position) && ps.pointerEvents !== "none") {
            const by = `${which} of ${brief(blocker)}`;
            return { ok: false, code: "obscured", message: "another element receives the click: " + by, by };
          }
        } catch (e) {
          /* pseudo-element styles not available */
        }
      }
      return { ok: false, code: "not_visible", message: "the element is cut off by a container that hides what sticks out of it (" + brief(blocker) + " is what shows at its position)" };
    }
    return { ok: false, code: "obscured", message: "another element receives the click: " + brief(blocker), by: brief(blocker) };
  }

  function check(refId, action, options) {
    beginPass();
    const opt = options || {};
    pass.workflow = Boolean(opt.probe && opt.probe.workflow);
    const el = element(refId);
    if (!el) return { ok: false, code: "stale_reference", message: "element is no longer attached to the page" };
    const info = roleInfo(el);
    if (!visible(el)) {
      let why = "hidden by CSS (display/visibility)";
      // "certain": the markup itself hides the element, so every engine sees it hidden (a style sheet rule could be read
      // differently by another engine; an inline style, the hidden attribute or a closed <details>/<dialog> cannot)
      let certain = false;
      for (let n = el; n && n.nodeType === 1; n = parentOf(n)) {
        if (tagOf(n) === "dialog" && !n.hasAttribute("open")) (why = "inside a closed dialog"), (certain = true);
        else if (n.parentElement && tagOf(n.parentElement) === "details" && !n.parentElement.hasAttribute("open") && tagOf(n) !== "summary") (why = "inside a collapsed <details>"), (certain = true);
        else if (n.hasAttribute("hidden")) (why = "has the hidden attribute" + (n === el ? "" : " on an ancestor")), (certain = true);
        else if (/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attr(n, "style") || "")) certain = true;
      }
      return { ok: false, code: "not_visible", message: why, certain };
    }
    if (action === "hover" || action === "scroll") return { ok: true };
    if (isDisabled(el)) return { ok: false, code: "disabled", message: "element is disabled" };
    if (opt.noScripts && action === "click" && !opt.skipCover &&
        ((el.hasAttribute("onclick") && tagOf(el) === "button" && (!el.form || el.type === "button") && !el.hasAttribute("popovertarget")) ||
         (tagOf(el) === "a" && /^\s*javascript:/i.test(attr(el, "href") || "")))) {
      return { ok: false, code: "frame_inaccessible", message: "the frame sandbox disables scripts required by this control (allow-scripts is missing)" };
    }
    if (css(el, "pointerEvents") === "none" && (action === "click" || action === "check" || action === "uncheck")) {
      return { ok: false, code: "not_interactive", message: "pointer-events: none — clicks pass through this element" };
    }
    if (action === "type" || action === "fill" || action === "clear") {
      const tag = tagOf(el);
      const editable = (tag === "input" && roleInfo(el).role !== "button" && !/^(checkbox|radio|file|range|color)$/.test(lower(attr(el, "type")))) || tag === "textarea" || el.isContentEditable;
      if (!editable) return { ok: false, code: "not_editable", message: `<${tag}> is not a text field` };
      if (el.readOnly) return { ok: false, code: "read_only", message: "field is read-only" };
    }
    if (action === "select" && tagOf(el) !== "select") return { ok: false, code: "not_a_select", message: `<${tagOf(el)}> is not a native <select>; open it with click and pick the option` };
    if ((action === "check" || action === "uncheck") && !/^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(info.role)) {
      return { ok: false, code: "not_checkable", message: `role ${info.role || tagOf(el)} cannot be checked` };
    }
    if (opt.skipCover) return { ok: true };
    if (HAS_LAYOUT) {
      const hp = hitPoint(el);
      if (!hp.ok && !(hp.code === "not_visible" && (action === "type" || action === "fill" || action === "select"))) return hp;
      return { ok: true, x: hp.x, y: hp.y };
    }
    const shut = collapsedBy(el);
    if (shut) return { ok: false, code: "not_visible", message: "inside a container that is collapsed to zero size and cuts its content off: " + brief(shut), estimated: true };
    const a = coverAnalysis(el);
    if (!a.cover) {
      const cut = clippedMaybe(el);
      if (cut && a.maybe.length < 6) a.maybe.push({ el: cut.clip, label: "content moved inside " + brief(cut.clip) + ", which cuts off what sticks out" });
    }
    if (a.cover) {
      const out = { ok: false, code: "obscured", message: "covered by " + a.cover.label, by: a.cover.label, estimated: true, certain: a.certain };
      if (!a.certain) out.needs_layout = true; // very likely, but only a layout engine can confirm it
      return out;
    }
    if (a.maybe.length) return { ok: true, cover_risk: a.maybe.slice(0, 4).map((x) => x.label) };
    return { ok: true };
  }

  /**
   * true only when a click on this element provably starts nothing: no listener anywhere on its path, no built-in
   * behaviour (link, form control, label, summary, …) and no style rule that reacts to the pointer or to focus by
   * showing or hiding something. Used to tell "certainly dead" from "nothing seemed to happen".
   */
  function cannotReact(refId) {
    const el = element(refId);
    if (!el) return false;
    const POINTER = /^(click|dblclick|auxclick|contextmenu|mouse|pointer|touch|focus|blur|key|select)/;
    const PROPS = ["onclick", "onmousedown", "onmouseup", "onpointerdown", "onpointerup", "onmouseover", "onmouseenter", "onfocus", "onfocusin", "ontouchstart", "ontouchend", "ondblclick"];
    const listens = (target) => {
      const set = registry.listeners.get(target);
      if (set) for (const t of set) if (POINTER.test(t)) return true;
      return false;
    };
    for (let n = el; n && n.nodeType === 1; n = parentOf(n)) {
      const t = tagOf(n);
      if ((t === "a" || t === "area") && n.hasAttribute("href")) return false;
      if (/^(input|select|option|textarea|label|summary|details|video|audio|iframe|embed|object|dialog)$/.test(t)) return false;
      if (t === "button") {
        const type = lower(attr(n, "type")) || "submit";
        if ((type === "submit" || type === "reset") && (n.form || (n.closest && n.closest("form")))) return false;
        if (n.hasAttribute("popovertarget") || n.hasAttribute("commandfor") || n.hasAttribute("formaction")) return false;
      }
      if (n.isContentEditable || n.hasAttribute("popovertarget")) return false;
      for (const a of n.attributes) if (/^(on|hx-|ng-|v-on:|x-on:|@|data-action|data-toggle|data-bs-)/i.test(a.name)) return false;
      for (const k of PROPS) if (typeof n[k] === "function") return false;
      if (listens(n) || frameworkClick(n) || directClick(n)) return false;
      const root = n.getRootNode && n.getRootNode();
      if (root && root !== document && listens(root)) return false;
    }
    if (listens(document) || listens(window) || (document.body && listens(document.body))) return false;
    // style rules that show or hide something on hover, focus or press
    try {
      for (const sheet of document.styleSheets) {
        let rules;
        try {
          rules = sheet.cssRules;
        } catch (e) {
          return false; // cannot read the sheet: no proof
        }
        const scan = (list) => {
          for (const r of list) {
            if (r.cssRules) {
              if (scan(r.cssRules)) return true;
            } else if (r.selectorText && /:(hover|focus|focus-within|focus-visible|active|target)/.test(r.selectorText) && /(display|visibility|opacity|height|transform|content|clip)\s*:/.test(r.style ? r.style.cssText : "")) return true;
          }
          return false;
        };
        if (scan(rules)) return false;
      }
    } catch (e) {
      return false;
    }
    return true;
  }

  /**
   * The page as a layout engine needs it: current DOM (after scripts ran), no scripts, the target marked.
   * Used to ask a real layout engine whether the target is covered, without replaying the scenario.
   */
  function serializeForLayout(refId) {
    const target = element(refId);
    if (!target) return { ok: false, reason: "the element is no longer in the page" };
    if (target.ownerDocument !== document) return { ok: false, reason: "the element is inside a frame" };
    const VOID = { area: 1, base: 1, br: 1, col: 1, embed: 1, hr: 1, img: 1, input: 1, link: 1, meta: 1, param: 1, source: 1, track: 1, wbr: 1 };
    const escT = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const escA = (t) => t.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const LIMIT = 6 * 1024 * 1024;
    const out = [];
    let size = 0;
    let lossy = "";
    const push = (t) => {
      out.push(t);
      size += t.length;
    };
    const ser = (node) => {
      if (size > LIMIT) return;
      if (node.nodeType === 3) return push(escT(node.data));
      if (node.nodeType !== 1) return undefined;
      const tag = tagOf(node);
      if (tag === "script" || tag === "noscript" || tag === "template") return undefined;
      if (tag === "meta" && /^(refresh|content-security-policy)$/.test(lower(attr(node, "http-equiv")))) return undefined;
      if (tag === "link" && !/\bstylesheet\b/.test(lower(attr(node, "rel")))) return undefined;
      let open = "<" + tag;
      for (const a of node.attributes) {
        const n = a.name;
        if (/^on/i.test(n) || n === "autofocus" || n === "srcdoc" || n === "checked" || n === "selected" || n === "value" || n === "data-emet-probe" || n === "data-emet-modal") continue;
        if (/^(iframe|frame|embed|object)$/.test(tag) && (n === "src" || n === "data")) continue;
        if (!/^[a-zA-Z_:@][-a-zA-Z0-9_:.@]*$/.test(n)) continue;
        open += " " + n + '="' + escA(a.value) + '"';
      }
      // live state that style rules can depend on (:checked, selected option)
      if (tag === "input" && /^(checkbox|radio)$/.test(lower(attr(node, "type"))) && node.checked) open += " checked";
      if (tag === "option" && node.selected) open += " selected";
      if (node === target) open += ' data-emet-probe="1"';
      if (tag === "dialog" && registry.modal.has(node) && node.hasAttribute("open")) open += ' data-emet-modal="1"';
      push(open + ">");
      if (VOID[tag]) return undefined;
      if (tag === "style") {
        let text = node.textContent || "";
        // rules added through the style sheet object (CSS-in-JS) are not in the element's text
        try {
          if (node.sheet && node.sheet.cssRules && node.sheet.cssRules.length && (!text.trim() || (registry.cssTouched && registry.cssTouched.has(node.sheet)))) text = [...node.sheet.cssRules].map((r) => r.cssText).join("\n");
        } catch (e) {
          lossy = "a style sheet could not be read";
        }
        push(text.replace(/<\/style/gi, "<\\/style") + "</style>");
        return undefined;
      }
      if (tag === "textarea") return push("</textarea>");
      const root = shadowOf(node);
      if (root) {
        push('<template shadowrootmode="' + (node.shadowRoot ? "open" : "closed") + '">');
        for (const c of root.childNodes) ser(c);
        push("</template>");
      }
      for (const c of node.childNodes) ser(c);
      push("</" + tag + ">");
      return undefined;
    };
    try {
      if (document.adoptedStyleSheets && document.adoptedStyleSheets.length) lossy = "the page uses adopted style sheets";
    } catch (e) {
      /* not supported here */
    }
    const dt = document.doctype;
    push(dt ? "<!DOCTYPE " + dt.name + (dt.publicId ? ' PUBLIC "' + dt.publicId + '"' : "") + (dt.systemId ? (dt.publicId ? "" : " SYSTEM") + ' "' + dt.systemId + '"' : "") + ">" : "");
    if (document.documentElement) ser(document.documentElement);
    if (size > LIMIT) return { ok: false, reason: "the page is too large to hand to the layout engine" };
    if (lossy) return { ok: false, reason: lossy };
    return { ok: true, html: out.join(""), url: window.location.href };
  }

  // The initialization observer is installed in the disposable reader only.
  let readback = null;
  function watchPersistence(installReader) {
    if (!readback) readback = installReader(window, hash);
  }

  function formKey(el) {
    const form = tagOf(el) === "form" ? el : el.form || el.closest?.("form");
    if (!form) return "";
    return attr(form, "id") || attr(form, "name") || "#" + Array.prototype.indexOf.call(document.forms, form);
  }

  // A record hint belongs to this editor. Never treat arbitrary element IDs,
  // hidden tokens, or metadata on an unrelated form as a record identity.
  function recordIdentity(el) {
    let record, ambiguous = false;
    const consider = (key, id) => {
      if (!/^(?:id|[a-zA-Z][a-zA-Z0-9]{0,30}(?:[-_]id|Id|ID))$/.test(key) ||
          /secret|auth|token|password|session|nonce|csrf|tracking|request|test|trace/i.test(key) ||
          !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(id || "")) return;
      const kind = key.slice(0, -2).replace(/[-_]$/, "").toLowerCase();
      if (record && record.id !== id) ambiguous = true;
      if (!record || !record.kind) record = { kind, id };
    };
    const form = el.form || el.closest("form");
    if (form) {
      pass.recordFields ||= new Map();
      if (!pass.recordFields.has(form))
        pass.recordFields.set(form, form.querySelectorAll('input[type="hidden"]'));
      const fields = pass.recordFields.get(form);
      if (fields.length > 32) return;
      for (const f of fields) if (f.form === form) consider(f.name || f.id, f.value);
    }
    for (let node = el, i = 0; node && node !== document.body && i < 6; node = node.parentElement, i++) {
      for (const key of node.getAttributeNames()) {
        if (!key.startsWith("data-") || !key.endsWith("id")) continue;
        if (key === "data-id" && !node.matches("form,fieldset,tr,li,article,[role=row],[role=group]")) continue;
        consider(key.slice(5), attr(node, key));
      }
    }
    if (!ambiguous) return record;
  }

  function postDestination(el) {
    const form = el.form;
    if (!form || lower(attr(form, "method")) !== "post") return;
    const action = attr(form, "action")?.trim();
    if (!action || action.startsWith("#")) return;
    try {
      const url = new window.URL(action, form.ownerDocument.baseURI);
      url.hash = "";
      if (/^https?:$/.test(url.protocol)) return hash("POST " + url.href);
    } catch { /* No comparable form action. */ }
  }

  // A form and the control's own identity distinguish two records with
  // similar labels. Never use a position in the list of page-map refs.
  function persistenceField(el, role, name, form) {
    const tag = tagOf(el);
    const toggle = /^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(role);
    const pressed = attr(el, "aria-pressed");
    if (!toggle && pressed === null && !el.isContentEditable &&
        !/^(textbox|spinbutton|select|combobox|listbox|slider)$/.test(role)) return;
    if (el.type === "password" || el.type === "file" || el.type === "hidden") return;
    const id = attr(el, "id") || "", field = attr(el, "name") || "";
    if (!id && !field && !name) return;
    if (/pass(?:word|code|phrase)|secret|token|cvv|cvc|\bpin\b|\botp\b|security code|card number|cc-number|cc-csc|one-time-code/i
      .test([id, field, name, attr(el, "autocomplete")].join(" "))) return;
    // Compare option values even if several choices share a display label.
    // The public map and action feedback still use human-readable labels.
    const value = toggle ? checkedOf(el) : pressed !== null ? lower(pressed) :
      tag === "select" ? JSON.stringify(Array.from(el.selectedOptions, o => o.value)) : fieldValue(el);
    if (value.length > 4096) return;
    // A table can repeat the same named input in each row. Require
    // the same scoped record on every visit, even if its position moves.
    const record = recordIdentity(el);
    const key = JSON.stringify([form, tag, role, id, field, id ? "" : name, record?.kind, record?.id]);
    return { key, form, name: name || field || id, role, value, record, submitTo: postDestination(el),
      initialized: Boolean(readback?.(el, value)) };
  }

  function persistenceFields() {
    beginPass();
    const out = [];
    for (const el of document.querySelectorAll("input, textarea, select, [contenteditable], [aria-checked], [aria-pressed]")) {
      if (el.type === "hidden" || !visible(el)) continue;
      const field = persistenceField(el, roleInfo(el).role, cut(nameOf(el), 120), formKey(el));
      if (field) out.push(field);
      if (out.length > 256) return []; // don't claim uniqueness on a partial read
    }
    return out;
  }

  // Only sampled for a possible add. Keep this private, separate from the
  // page map (which may truncate rows, collapse duplicates or include input
  // values). A partial snapshot cannot be used as evidence of absence.
  function persistenceCollections(pageText) {
    const selector = "ul,ol,table,[role=list],[role=table],[role=grid]";
    const roots = document.querySelectorAll(selector);
    if (!roots.length) return;
    const partial = { partial: true };
    if (roots.length > 16 || document.querySelector(
      '[rel~=next],[rel~=prev],[aria-current=page],[aria-rowcount],[aria-setsize],[aria-posinset],' +
      '[data-page],[data-page-size],[data-limit],[data-cursor],[data-offset],[aria-busy=true],' +
      '[class*="pagin" i],[id*="pagin" i],[class*="pager" i],[id*="pager" i],[role=search],input[type=search]'
    )) return partial;
    const groups = [];
    let remaining = 128, chars = 16384;
    for (const root of roots) {
      if (!visible(root) || root.closest('nav,[role=navigation],output,[role=status],[role=alert]')) continue;
      if (root.querySelector(selector)) return partial;
      const table = tagOf(root) === "table" || /^(table|grid)$/.test(attr(root, "role"));
      const items = root.querySelectorAll(table ? "tr,[role=row]" : "li,[role=listitem]");
      if ((remaining -= items.length) < 0) return partial;
      const rows = [];
      for (const item of items) {
        if (table && (item.closest("thead,tfoot") || !item.querySelector("td,[role=cell],[role=gridcell]"))) continue;
        if (!visible(item) || item.closest('[aria-hidden=true]')) return partial;
        const text = lower(plainText(item));
        if (!text || text.length > 512 || (chars -= text.length) < 0) return partial;
        rows.push(text);
      }
      const id = root.id || (table ? root.querySelector("tbody")?.id : "");
      const key = JSON.stringify([tagOf(root), attr(root, "role"), id, attr(root, "aria-label"), attr(root, "aria-labelledby")]);
      if (key.length > 256) return partial;
      groups.push({ key, rows: rows.sort() });
    }
    if (!groups.length) return;
    // Paging can be separate from the collection, including an icon-only
    // control or a summary without page links on the first visit.
    const controls = document.querySelectorAll('a,button,[role=button],[role=link],input[type=button],input[type=submit]');
    if (controls.length > 128 || !document.body || (!pageText && document.body.textContent.length > 65536)) return partial;
    for (const el of controls) {
      const hints = [el.id, attr(el, "class"), attr(el, "aria-label"), attr(el, "title"),
        attr(el, "href"), tagOf(el) === "input" ? el.value : el.textContent].join(" ")
        .replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ");
      if (/\b(next|prev(?:ious)?|page|load more|show more|view all|see all|filter|older|newer)\b|[›‹»«]|הבא|הקודם/i.test(hints))
        return partial;
    }
    const text = pageText || plainText(document.body);
    if (/\b(?:page\s*\d+|\d+\s*(?:[-–]\s*\d+\s*)?of\s*\d+|(?:first|last|top)\s+(?:\d+|page)|latest|recent|filtered)\b/i.test(text))
      return partial;
    return { groups, ...readback?.collection() };
  }

  // ------------------------------------------------------------------ state probes (action verification)
  function state(refId) {
    beginPass();
    const el = element(refId);
    if (!el) return { connected: false };
    const tag = tagOf(el);
    const s = { connected: true, visible: visible(el), disabled: isDisabled(el), tag, role: roleInfo(el).role };
    if ((tag === "button" || tag === "input") && el.type === "reset") s.reset = true;
    if (tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable) s.value = fieldValue(el);
    if (tag === "input" && /^(checkbox|radio)$/.test(lower(attr(el, "type")))) s.checked = el.checked;
    else if (attr(el, "aria-checked") !== null) s.checked = lower(attr(el, "aria-checked")) === "true";
    for (const [k, a] of [["expanded", "aria-expanded"], ["pressed", "aria-pressed"], ["selected", "aria-selected"]]) if (attr(el, a) !== null) s[k] = lower(attr(el, a)) === "true";
    if (tag === "details" || tag === "dialog") s.open = el.hasAttribute("open");
    if (tag === "summary" && el.parentElement) s.open = el.parentElement.hasAttribute("open");
    s.text = cut(plainText(el), 200);
    s.name = cut(nameOf(el), 120);
    s.formKey = formKey(el);
    s.field = persistenceField(el, s.role, s.name, s.formKey);
    // A scheduling hint for editors populated by scripts. Only the read-only
    // visit can establish whether the page actually reads this field back.
    if (s.field && (tag === "input" || tag === "textarea")) {
      s.field.nonDefault = s.checked === undefined ? el.value !== el.defaultValue : el.checked !== el.defaultChecked;
    }
    if (tag === "a" && attr(el, "href")) s.linkPath = el.pathname;
    if (el.form && (el.type === "submit" || el.type === "image")) s.formSubmit = true;
    if (el.form && el.type === "submit") {
      s.loginSubmit = hints().password.some((pw) => pw.form === el.form && visible(pw)) ||
        (LOGIN_PATH.test(window.location.pathname) && [...el.form.querySelectorAll(LOGIN_ID)].some(visible));
    }
    // a control that opens or closes a region: what appears after the click is content the user asked to see
    s.disclosure = attr(el, "aria-expanded") !== null || attr(el, "aria-controls") !== null || attr(el, "aria-haspopup") !== null || tag === "summary" || s.role === "tab" || el.hasAttribute("data-toggle") || el.hasAttribute("data-bs-toggle");
    s.cls = hash(attr(el, "class") || "");
    s.focused = el.getRootNode().activeElement === el;
    if (el.validity && el.willValidate) s.valid = el.validity.valid;
    return s;
  }

  function storageDigest() {
    let s = "";
    let tabOnly = false;
    for (const name of ["localStorage", "sessionStorage"]) {
      try {
        const st = window[name];
        if (name === "sessionStorage" && st.length) tabOnly = true;
        const keys = [];
        for (let i = 0; i < st.length; i++) keys.push(st.key(i));
        keys.sort();
        for (const k of keys) s += k + "=" + String(st.getItem(k)).length + ":" + hash(String(st.getItem(k))) + ";";
      } catch (e) {
        /* storage unavailable */
      }
      s += "|";
    }
    let cookie = "";
    try {
      cookie = document.cookie;
    } catch (e) {
      cookie = "";
    }
    return { storage: hash(s) + "." + hash(cookie), tabOnly };
  }

  // A loss in a result table often uses exactly the same CSS as a rejected form. Only discount
  // presentation when the entire value is numeric. ARIA errors, explicit error data and prose still count.
  const TABLE_NUMBER = /^[▲▼↑↓]?[+−–-]?(?:\p{Sc}|USD|EUR|GBP|ILS)?[+−–-]?(?:\p{Nd}+(?:[.,'’٬٫]\p{Nd}+)*|[.,٫]\p{Nd}+)(?:e[+−-]?\p{Nd}+)?(?:[%‰٪]|\p{Sc}|USD|EUR|GBP|ILS|pts?\.?|points?|pp|bps|נקודות|נקודה|נק['׳])?[▲▼↑↓]?$/iu;
  function tableNumber(text) {
    if (!text || text.length > 96) return false;
    const t = text.replace(/^(?:%?\s*change|difference|points?|delta|שינוי|הפרש)\s*:\s*/i, "")
      .replace(/[\s\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
    const i = t.indexOf("(");
    // Accounting notation ($12.50), or an amount followed by a percentage: −12 (−4%).
    return i < 0 ? TABLE_NUMBER.test(t) : t.endsWith(")") && (!i || TABLE_NUMBER.test(t.slice(0, i))) && TABLE_NUMBER.test(t.slice(i + 1, -1));
  }
  const isCell = (el) => /^(td|th)$/.test(tagOf(el)) || /^(cell|gridcell|rowheader|columnheader)$/.test(attr(el, "role"));
  const explicitError = (el) => el.hasAttribute("data-error") || attr(el, "aria-invalid") === "true" ||
    el.hasAttribute("aria-errormessage") || /^(alert|alertdialog)$/.test(attr(el, "role")) || attr(el, "aria-live") === "assertive";
  function numericCell(el, text) {
    for (let n = el; n && n.nodeType === 1; n = parentOf(n)) {
      if (explicitError(n)) return false;
      // The style may be on the amount alone, or even on its minus sign.
      if (isCell(n)) return tableNumber(text ?? plainText(el)) || (el !== n && tableNumber(plainText(n)));
      if (tagOf(n) === "body" || tagOf(n) === "tr") break;
    }
    return false;
  }
  function numericRow(el, red = false) {
    if (tagOf(el) !== "tr" && attr(el, "role") !== "row") return false;
    const key = (attr(el, "class") || "") + " " + (el.id || "");
    if (explicitError(el) || /error|invalid|fail|warn/i.test(key)) return false;
    if (!red && !/danger|negative|red/i.test(key) && hueOf(css(el, "backgroundColor")) !== "red") return false;
    // A colored row may include a leading name followed by the numbers. Restrict this exception to
    // that shape. A status or an explanation in place of a figure is still a potential error.
    let numbers = 0, label = false;
    for (const cell of el.children) {
      if (!visible(cell)) continue;
      if (!isCell(cell) || explicitError(cell)) return false;
      const t = plainText(cell);
      if (!t) continue;
      if (tableNumber(t)) { numbers++; continue; }
      if (label || numbers || t.length > 80 || BAD_SIGN.test(t)) return false;
      const w = failureWords(t);
      if (w.v1.length || w.v2.length || w.neg.length) return false;
      label = true;
    }
    return numbers > 0;
  }

  function errorSignals() {
    const out = [];
    const seen = new Set();
    const push = (el, kind) => {
      if (seen.has(el) || !visible(el)) return;
      seen.add(el);
      const text = cut(plainText(el), 200);
      if (kind === "error-style" && (numericCell(el, text) || numericRow(el))) return;
      if (text) out.push({ kind, text });
    };
    const h = hints();
    for (const el of h.errorStyle) {
      if (el.children.length > 12) continue;
      push(el, "error-style");
    }
    for (const el of h.alerts) push(el, "alert");
    for (const el of h.invalid) {
      if (!visible(el)) continue;
      out.push({ kind: "invalid-field", text: cut(nameOf(el), 80) });
    }
    return out.slice(0, 20);
  }

  // ------------------------------------------------------------------ messages written as plain text
  // A page can report a refusal without any role or error class: "Payment declined.", "This coupon has expired."
  // noticesFor() looks at the lines that are new after an action; the session decides which of them are new and
  // whether they report the outcome of the action (see Session._messageVerdict).
  //   V1: words that say something just went wrong          V2: words as common in rules and help text
  const V1_EN = /\b(?:fail(?:ed|s|ing|ure|ures)?|declined|refused|rejected|denied|expired|aborted|crashed|errors?|could(?:n['’]t| not)|unable to|went wrong|unsuccessful(?:ly)?|not successful|try again|timed out|insufficient|exceeded|too many (?:attempts|requests|tries)|(?:do(?:es)? not|do(?:es)?n['’]t) have (?:permission|access|enough)|no permission|not authori[sz]ed|no longer (?:available|valid|active|accepted|supported|possible|open)|already (?:been )?(?:used|taken|redeemed|registered|claimed|subscribed|booked|reserved|voted|submitted|paid)|already exists?|not enough|lapsed|hit a snag|hiccup|unexpected(?:ly)?|having trouble|ran into (?:a |an )?(?:problem|issue|error)|oops|whoops|uh[- ]oh|did(?: not|n['’]t) go through|try (?:again )?later|too late|deadline[^.!?]{0,30}\bpassed|(?:limit|quota|maximum|cap)(?: (?:has been|was|is))? reached|(?:reached|hit|exceeded|passed|over) (?:the|your|its|a|our) (?:[\w-]+ ){0,3}(?:limit|quota|maximum|cap|allowance)|(?:was|were|has|have|is|are)(?: not|n['’]t)(?: been)? (?:accepted|approved|processed|completed|authori[sz]ed|saved|sent))\b/gi;
  const V1_HE = /נכשל|כישלון|חורג(?:ת|ים)?(?![\u05D0-\u05EA])|הגעת ל(?:מגבלה|מכסה|תקרה)|(?:ה?מכסה|ה?מגבלה) (?:מלאה|נוצלה)|נדח(?:ה|תה|ית|ו)(?![\u05D0-\u05EA])|סורב|סירוב|לא אושר|פגה? ה?תוקפ?|תוקפ[והם]? פג|תוקף[^.!?\n]{0,24}\sפג(?![\u05D0-\u05EA])|שגיא(?:ה|ות)|תקלה|השתבש|לא ניתן (?:היה )?(?:להשלים|לבצע|לעבד|לאשר|לשמור|לשלוח|לחייב|להמשיך|להתחבר|לטעון|לפתוח|למחוק|להוסיף|לעדכן|לשלם|להזמין|לאמת)|לא הצלח|נס[הוי] שוב|לצערנו|אינ[וה] (?:תקף|בתוקף|תקינ?ה?|מורש[הי]ת?)|אינך מורש|לא מורש|לא (?:תקף|בתוקף)|חריגה|חרגת|יותר מדי ניסיונות|נחס(?:ם|מה|מו)|אין אפשרות|אין (?:לך |לכם )?(?:הרשאה|גישה)|אין מספיק|כבר (?:נוצל|מומש|קיים|בשימוש|רשום)/g;
  const V2_EN = /\b(?:cannot|can['’]t|invalid|incorrect|wrong|not (?:allowed|permitted|available|valid|found|eligible|recogni[sz]ed|supported|accepted|possible|open)|ineligible|unrecogni[sz]ed|unsupported|unknown (?:code|user|account|card|e-?mail|coupon|voucher|address)|(?:has|have|is|are|was|were)(?: been| now)? (?:suspended|revoked|locked|disabled|deactivated|closed|ended|cancell?ed|full|over)|no (?:[\w-]+ ){0,2}(?:left|remaining|available|nearby|free|online)|(?:do(?:es)?(?: not|n['’]t)|did(?: not|n['’]t)|will not|won['’]t) (?:exist|work|deliver|ship|accept|support|allow|qualify|apply)|(?:minimum|maximum) (?:order|amount|quantity|purchase|stay|age|is|of)\b|(?:is|are|was|were)(?: not|n['’]t) (?:yet |currently |now |any ?more )?(?:active|activated|open|ready|enabled|verified|confirmed|linked|connected|registered|complete|set up)|(?:is|are) (?:already |currently )?(?:in use|taken|occupied|reserved by|booked by)|too (?:many|much|fast|slow|early|old|young|big|high|low|weak|heavy)|restricted|prohibited|banned|frozen|on hold|offline|unreachable|disconnected|halted|interrupted|terminated|broken|corrupt(?:ed)?|damaged|discontinued|retired|withdrawn|used up|exhausted|depleted|r[au]n out|out of (?:range|bounds|service|order|date|reach|credits?|funds|quota|space|memory|time)|by (?:another|someone else|somebody else|a different)\b|only (?:allowed|possible|valid|permitted|supported|accepted|works?|applies)|closed|ended|suspended|revoked|deactivated|paused|stopped|cancell?ed|reversed|voided|bounced|broke|used all|un[a-z]{2,}(?:able|ible)|inactive|incompatible|inaccessible|illegal|illegible|impossible|(?:maximum|minimum|max\.?|min\.?|limit(?:ed)? to|limit of|at most)\b|(?:enter|provide|choose|select|pick|specify|use|request|try) (?:a |an |your |the )?(?:valid|correct|different|another|new|stronger|shorter|longer|smaller)|(?:^|[.!?]\s+)(?:please )?(?:fix|correct|complete|fill in|review|update|change|contact|upgrade|make sure|ensure|sign in|log in)\b|(?:turned|switched) off|at (?:full )?capacity|fully booked|overbooked|overloaded|(?:under|for) maintenance|rate[- ]limit(?:ed)?|throttled|(?:is|are) (?:all |currently )?busy|busy right now|(?:another|a different|someone else['’]s) (?:account|user|household|person|team|customer|member|device|owner|organi[sz]ation|workspace|reader|passenger|session)|(?:is|are|was) (?:lower|less|smaller|shorter|higher|greater|larger|bigger|longer|more) than|conflicts?|overlaps?|duplicate|mismatch|incomplete|unverified|unpaid|overdue|exceeds?|(?:above|over|below|under) the (?:[\w-]+ ){0,2}(?:limit|minimum|maximum|threshold|capacity)|below (?:the )?minimum|(?:requires?|needs?|have to|has to)\b|only (?:for|to|available|admins?|members?|owners?|registered|verified|premium|logged)\b|(?:members?|admins?|subscribers?|adults?|staff) only|please (?:log ?in|sign ?in|accept|agree|correct|contact|upgrade)|unavailable|(?:is|are) required|must(?: not)?|missing|blocked|forbidden|unauthori[sz]ed|problem|out of stock|sold out|does(?:n['’]t| not) match|too (?:short|long|large|small|few)|please (?:enter|select|choose|fill|provide|check))\b/gi;
  const V2_HE = /לא תקינ?ה?|שגוי|חובה|נדרש|חסר|אסור|לא ניתן|(?:לא|אינ[וה]) זמינ?ה?|(?:לא|אינ[וה]) קיי(?:ם|מת)|אזל|(?:לא|אינ[וךה]) זכאי|לא (?:מזוהה|זוהה|מוכר|נתמך)|אין (?:מקומות|מקום|כרטיסים|תורים|מלאי|יתרה)|אין (?:\S+ ){0,2}(?:פנוי(?:ים|ות|ה)?|זמינ(?:ים|ות|ה)?|במלאי)(?![\u05D0-\u05EA])|(?:לא|אינ[וה]) (?:פעיל(?:ה)?|פתוח(?:ה)?|מאושר(?:ת)?|מאומת(?:ת)?)(?![\u05D0-\u05EA])|תפוס(?:ה|ים)?(?![\u05D0-\u05EA])|מוגבל(?:ת|ים)?(?![\u05D0-\u05EA])|כפול(?:ה)?(?![\u05D0-\u05EA])|כפילות|מאוחר מדי|נסגרה?(?![\u05D0-\u05EA])|מלאה(?![\u05D0-\u05EA])|מלאים|מלאות|ננעלה?(?![\u05D0-\u05EA])|הושע(?:ה|תה)(?![\u05D0-\u05EA])/g;
  // rule-like words that state a rule rather than an outcome ("must", "is required", "cannot"): text that was already in
  // the page and is only being shown is help text when it uses these, and a refusal when it uses the others ("sold out")
  const RULE_WORD = /^(?:cannot|can['’]t|(?:is|are) required|must(?: not)?|missing|problem|too \w+|please [\w ]+|(?:minimum|maximum) \w+|requires?|needs?|have to|has to|only .*|.* only|(?:is|are|was) \w+ than|maximum|minimum|max\.?|min\.?|limit(?:ed)? to|limit of|at most|(?:enter|provide|choose|select|pick|specify|use|request|try) .*|(?:please )?(?:fix|correct|complete|fill in|review|update|change|contact|upgrade|make sure|ensure|sign in|log in)|חובה|נדרש|חסר|אסור|לא ניתן)$/i;
  // States that are the natural result of a control that ends, removes or switches something off ("Sign out everywhere"
  // → "All other sessions were ended"). After such a control they say what was asked for.
  const ENDING_WORD = /^(?:(?:has|have|is|are|was|were)(?: been| now)? (?:suspended|revoked|locked|disabled|deactivated|closed|ended|cancell?ed|over)|(?:is|are|was|were)(?: not|n['’]t) (?:yet |currently |now |any ?more )?(?:active|activated|open|ready|enabled|verified|confirmed|linked|connected|registered|complete|set up)|closed|ended|suspended|revoked|deactivated|paused|stopped|cancell?ed|reversed|voided|(?:turned|switched) off|offline|disconnected|blocked|banned|frozen|restricted|on hold|inactive|נסגרה?|ננעלה?|הושע(?:ה|תה)|בוטל[הו]?|הוקפא[הו]?)$/i;
  // Plain negation ("Printer not connected", "You do not have rights…", "already a member"). The weakest class: it
  // only counts when it is the page's whole, freshly written answer to an action and nothing says the action was done.
  const GENERIC_NEG = /\b(?:not|never|no longer|no more|unable|cannot|can['’]t|isn['’]t|aren['’]t|wasn['’]t|weren['’]t|doesn['’]t|don['’]t|didn['’]t|hasn['’]t|haven['’]t|couldn['’]t|already|only)\b|(?:^|\s)(?:לא|אין|אינ[וךהם]|טרם|כבר|רק)(?=\s)/gi;
  // negation that is no statement about the action: idioms, instructions ("Do not close this window"), reassurance
  const NEG_IDIOM = /\bnot (?:only|just|bad|to worry|a problem|required|needed|necessary)\b|\bwhy not\b|\bwhether or not\b|\bif not\b|\b(?:do not|don['’]t) (?:worry|forget|miss|hesitate)\b|\bnever (?:miss|mind)\b|\bno problem\b|\bcan['’]t wait\b|\balready (?:up[- ]to[- ]date|(?:the )?latest|in sync|have an account)\b|\bonly \d+ (?:[\w-]+ )?(?:left|remaining|available|in stock)\b|(?:^|[.!?:]\s+)(?:please )?(?:do not|don['’]t) \w+|אין צורך|אל דאגה|לא נדרשת? פעולה|לא (?:תחויב[וי]?|יחויב)/gi;
  const APOLOGY = /\b(?:sorry|unfortunately)\b[^.!?]{0,80}?(?:\b(?:not|no|unable|cannot|couldn|out of stock|sold out|unavailable)\b|n['’]t\b)/i;
  // "no errors found", "0 rows rejected", "has not expired", "errors: none"
  const NEGATED = /\b(?:error|fail|failure)[- ]?(?:free|safe|proof|tolerant)\b|\b(?:no|zero|0|without|free of|not any|never)\s+(?:[\w-]+\s+){0,2}?(?:errors?|failures?|problems?|issues?|rejected|declined|failed|denied|expired)\b|\b(?:not|never|hasn['’]t|haven['’]t|isn['’]t|aren['’]t|won['’]t|doesn['’]t|don['’]t|didn['’]t)\s+(?:yet\s+)?(?:been\s+)?(?:expired?|fail(?:ed)?|declined?|rejected|denied|blocked)\b|\b(?:errors?|failures?|problems?|issues?)\s*[:=]\s*(?:none|no|0|zero)\b|(?:ללא|אין|בלי|לא נמצאו|לא היו|0)\s+(?:שגיא[\u05D0-\u05EA]*|תקל[\u05D0-\u05EA]*|כשל[\u05D0-\u05EA]*)|(?:לא|טרם)\s+(?:נכשל[\u05D0-\u05EA]*|פגה?(?![\u05D0-\u05EA])|נדח[\u05D0-\u05EA]*)/gi;
  // a clause that only says what would happen: "If a payment is declined…", "אם המשלוח נדחה…"
  const CONDITIONAL = /(?:^|[\s,(])(?:if|when|whenever|in case|unless|should|once(?! (?:every|per|a |an |each))|after|before|while)\b|(?:^|\s)(?:אם|כאשר|במקרה|במידה|כש[\u05D0-\u05EA]+|לכש[\u05D0-\u05EA]+)(?=\s)/i;
  const CONFIRMATION = /\b(?:are you sure|do you (?:really )?want|really (?:delete|remove|cancel|discard))\b|(?:^|\s)האם\s|בטוח(?:ה|ים)?\s+ש|(?:^|\s)לאשר את\s/i;
  const MESSAGE_CUE = /(?:^|[^a-z])(?:toast|snack(?:bar)?|notif(?:y|ication)?s?|flash|messages?|msgs?|feedback|notice|callout|banner|alert|warning|status|result|response|help-?(?:block|text)|form-?text|hint|validation|invalid|errors?|err)(?:[^a-z]|$)/i;
  const INLINE_TAGS = { a: 1, abbr: 1, b: 1, bdi: 1, bdo: 1, cite: 1, code: 1, data: 1, dfn: 1, em: 1, font: 1, i: 1, kbd: 1, label: 1, mark: 1, q: 1, s: 1, samp: 1, small: 1, span: 1, strong: 1, sub: 1, sup: 1, time: 1, u: 1, var: 1 };
  const CONTROL_TAGS = { a: 1, button: 1, select: 1, option: 1, textarea: 1, summary: 1, label: 1, legend: 1 };
  const controlLike = (el) => Boolean(CONTROL_TAGS[tagOf(el)]) || /^(button|link|tab|menuitem|option|switch|checkbox|radio)$/.test(attr(el, "role") || "");

  /** Words in `text` that report a failure, after dropping questions, conditional clauses and negated mentions. */
  /** Split /\\b(?:a|b|c…)\\b/gi into several regexes of `size` alternatives each. */
  function inParts(re, size) {
    const src = re.source;
    const open = src.indexOf("(?:");
    const close = src.lastIndexOf(")");
    const body = src.slice(open + 3, close);
    const alts = [];
    let depth = 0;
    let cls = false;
    let from = 0;
    for (let i = 0; i < body.length; i++) {
      const ch = body[i];
      if (ch === "\\") i++;
      else if (cls) cls = ch !== "]";
      else if (ch === "[") cls = true;
      else if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "|" && depth === 0) {
        alts.push(body.slice(from, i));
        from = i + 1;
      }
    }
    alts.push(body.slice(from));
    const out = [];
    for (let i = 0; i < alts.length; i += size) out.push(new RegExp(src.slice(0, open + 3) + alts.slice(i, i + size).join("|") + src.slice(close), re.flags));
    return out;
  }
  let v2Parts = null;
  /** All matches of the rule vocabulary, leftmost first, without matches that overlap an earlier one. */
  function ruleMatches(t) {
    if (!v2Parts) v2Parts = inParts(V2_EN, 13);
    const found = [];
    for (const re of v2Parts) for (const m of t.matchAll(re)) found.push(m);
    for (const m of t.matchAll(V2_HE)) found.push(m);
    found.sort((x, y) => x.index - y.index || y[0].length - x[0].length);
    const out = [];
    let end = -1;
    for (const m of found) {
      if (m.index < end) continue;
      out.push(m);
      end = m.index + m[0].length;
    }
    return out;
  }
  // A quantity by itself is data. A smaller available quantity than the one
  // requested, in either order (even across sentences), explains a refusal.
  function shortfall(text) {
    if (!/\d/.test(text)) return "";
    const asked = /(?:\b(?:asked for|requested|selected|wanted|quantity requested)|ביקשת[םן]?|בחרת[םן]?|כמות מבוקשת)\s*[:=]?\s*(\d+)(?!\d|[.,]\d)/i.exec(text);
    if (!asked) return "";
    const available = /(?:\b(?:in stock|left|remaining|available)|נותרו?|נשארו?|במלאי|זמינ(?:ים|ות))\s*[:=]?\s*(?:רק\s+|only\s+)?(\d+)(?!\d|[.,]\d)/i.exec(text) ||
      /(?:^|\s)(\d+)\s+(?:[\w-]+\s+){0,2}(?:in stock|left|remain(?:s|ing)?|available)\b/i.exec(text);
    return available && Number(available[1]) < Number(asked[1]) ? available[0].trim().toLowerCase() : "";
  }

  // These describe conditions on the requested action. Use the weaker class
  // so an answer to a query, a receipt, or an explicit success mark can win.
  const CONDITIONS = [
    // Resource exhaustion, an intervening change or a competing reservation.
    /\b(?:balance|credits?|funds|allowance|stock|seats?|attempts?|spots?|slots?)\s*(?:is|are|of|:|=)?\s*[$£€₪]?(?:zero|0(?:[.,]0+)?)(?![\d.,]\d)\b/i,
    /\b(?:[$£€]?\d+(?:[.,]\d+)? (?:\w+ )?short (?:of|for)|falls? short of|(?:someone|somebody) else (?:has |just |already ){0,2}(?:took|taken|booked|claimed|reserved|purchased|grabbed)|(?:last|remaining|all) (?:seats?|spots?|places?|slots?|tickets?) (?:has |have |are |were |been |just |now |all ){1,4}(?:taken|gone|filled|sold|claimed))\b/i,
    /\b(?:outside (?:of )?(?:our|the|your) (?:service|delivery|coverage|shipping|allowed) (?:area|zone|range)|(?:changed|modified|updated|edited) (?:elsewhere|since you)|(?:belongs|linked|assigned|tied) to (?:another|someone else))\b/i,
    // Windows for taking an action, rate limits and unmet prerequisites.
    /\b(?:opens?|reopens?|closes?|(?:registration|voting|enrol+ment|check-in|applications?|sales) (?:begins?|starts?)) (?:in advance|next \w+|tomorrow|in \d+ (?:minutes?|hours?|days?|weeks?)|(?:on|at|from) (?:\d+|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|\d+ (?:minutes?|hours?|days?|weeks?) (?:in advance|later|prior|from))\b/i,
    /\b(?:once|twice|\d+ times?) (?:every|per|a|an|each) (?:\d+ )?(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?)\b/i,
    /\b(?:wait (?:at least |another )?\d+ (?:seconds?|minutes?|hours?|days?)|(?:come back|try (?:back|in)|return|retry) (?:in |after )?(?:later|tomorrow|\d+)|(?:deadline|window|cutoff|cut-off) (?:has |is |was )?(?:past|passed|over|elapsed)|(?:verify|add|provide|select|choose|complete|attach|enter|remove|finish|enable|confirm|pay) [^.!?]{1,65} first)\b/i,
    /\b(?:turned down|rolled back|reverted|turned away|ran out of|fell through|beyond (?:your|the) (?:limit|deadline)|(?:reserved for|restricted to|available exclusively to) (?:new |paying |paid |existing |verified |premium |registered )?(?:members|subscribers|customers|users|admins|staff|accounts)|(?:plans?|tier|subscription|membership|account) (?:allows?|includes?|supports?) (?:up to|at most)|(?:please )?(?:pick|choose|select|use|enter|provide|supply|try) (?:another|a different))\b/i,
    /\b(?:had to|forced to|have to) (?:reverse|undo|cancel|reject|refuse|roll back|return|decline)\b/i,
    // Hebrew time limits, remaining resources, competing users and prerequisites.
    /(?:כל (?:הכרטיסים|המקומות|התורים|החדרים|המשבצות|היחידות) (?:כבר )?(?:נתפסו|נמכרו|נלקחו|נגמרו|הוזמנו)|(?:נגמרו|תמו|אזלו) (?:הכרטיסים|המקומות|התורים|הנסיונות|הניסיונות)|(?:בחר[וי]?|הזן|הזינו|נסה|נסו|השתמש[וי]?) [^.!?]{1,35} אחר(?:ת|ים|ות)?(?![א-ת]))/,
    /(?:מועד|זמן|תאריך|חלון|תקופת)[^.!?]{0,45} (?:חלף|עבר|הסתיי[םמ]ה?|נגמרה?)|(?:ההרשמה|ההזמנות|ההצבעה|המכירה|המערכת|הגישה) (?:תיפתח|ייפתחו|יתאפשרו|תתאפשר)|(?:יש ל|נא ל)?המתין (?:עוד |לפחות )?\d+|(?:פעם|פעמיים) (?:אחת )?(?:ב|ל|כל )(?:יום|דקה|שעה|שבוע|חודש|שנה)(?![א-ת])/,
    /(?:יתרה|יתרת [א-ת]+|מלאי|מספר (?:המקומות|הכרטיסים|הניסיונות)) (?:היא |הוא |של )?(?:אפס|0)(?![\d.,]\d)|(?:מחוץ ל(?:אזור|טווח|תחום)|(?:שייך|שייכת|משוי[ךכ]ת?|מקושרת?|רשו(?:ם|מה)|צמודה?) ל(?:חשבון|משתמש|לקוח|אדם|מספר) אחר)|(?:מישהו|משתמש|לקוח) אחר (?:כבר )?(?:תפס|הזמין|שמר|ערך|שינה|רכש|בחר)/,
    /(?:יש|נא|עליך|עליכם|צריך|צריך קודם|חייבים) ל(?:צרף|הוסיף|הגיש|אמת|מלא|בחור|הזין|אשר|שלם|ספק|הכניס|העלות|תקן|התחבר|השלים|הירשם|בצע|חדש|עדכן|שנות)(?![א-ת])|(?:הוחזר[הו]? ל(?:תיקון|עריכה|שינויים)|בוטל[הו]?|נפסל[הו]?|הוקפא[הו]?)(?![א-ת])/,
  ];
  // A negated receipt contains words such as "placed" or "saved" but it
  // explicitly says that nothing was committed. Check the whole clause.
  const NO_RESULT = /\b(?:no (?:orders?|changes?|bookings?|reservations?|transfers?|payments?|requests?|messages?|files?|updates?|items?|seats?)|nothing) (?:has |have |was |were |been ){0,2}(?:placed|made|saved|sent|submitted|recorded|processed|confirmed|added|created|reserved|booked|transferred|uploaded|applied|accepted|updated)\b|\b(?:nothing went through|(?:request|transaction|order|payment|transfer) (?:fell through|didn['’]t go through|was rolled back))\b/i;
  const wordCache = new Map();
  function failureWords(text) {
    const key = String(text);
    const known = wordCache.get(key);
    if (known) return known;
    const out = failureWordsOf(key);
    if (wordCache.size > 800) wordCache.clear();
    wordCache.set(key, out);
    return out;
  }
  function failureWordsOf(text) {
    const out = { v1: [], v2: [], neg: [] };
    const shortage = shortfall(text);
    if (shortage && !/^(?:if |when |אם )|\?\s*$/i.test(text)) out.v2.push(shortage);
    for (const sentence of String(text).split(/(?<=[.!?…])\s+|\s[·•|]\s/)) {
      if (/\?\s*$/.test(sentence)) continue;
      let t = sentence.replace(NEGATED, " ");
      const c = CONDITIONAL.exec(t);
      if (c) t = t.slice(0, c.index);
      // A window can end "... hours after the trip". Retain the duration,
      // without classifying a hypothetical outcome in the following clause.
      if (c && /(?:after|before)\b/i.test(c[0]) && /\b(?:opens?|closes?|ends?) \d+ (?:hours?|days?|weeks?)$/i.test(t)) out.v2.push(t.toLowerCase());
      let rest = t;
      const take = (list) => (m) => {
        list.push(m[0].toLowerCase());
        rest = rest.split(m[0]).join(" ");
      };
      for (const re of [V1_EN, V1_HE]) for (const m of t.matchAll(re)) take(out.v1)(m);
      const undone = NO_RESULT.exec(t);
      if (undone) take(out.v1)(undone);
      for (const m of ruleMatches(t)) {
        // A task label can introduce an exercise. Preserve any actual
        // refusal elsewhere in the text, including "a problem occurred".
        if (/^problem$/i.test(m[0]) && /^(?:(?:math|algebra|word|practice) )?problem(?:\s*[:#]|\s+\d|$)/i.test(t)) continue;
        take(out.v2)(m);
      }
      for (const re of CONDITIONS) {
        const m = re.exec(t);
        if (m) take(out.v2)(m);
      }
      if (APOLOGY.test(t)) out.v1.push("sorry");
      for (const m of rest.replace(NEG_IDIOM, " ").matchAll(GENERIC_NEG)) out.neg.push(m[0].trim().toLowerCase());
    }
    return out;
  }
  /** Text of a block without the text of the controls inside it (a "Try again" button is not part of the message). */
  function messageText(el) {
    let out = "";
    const walk = (node) => {
      for (const c of kids(node)) {
        if (c.nodeType === 3) out += c.data;
        else if (c.nodeType === 1) {
          const t = tagOf(c);
          if (NEVER[t] || t === "input" || controlLike(c) || !shown(c)) {
            out += " ";
            continue;
          }
          if (styleOf(c).visibility === "hidden" && !c.firstElementChild) continue;
          out += " ";
          walk(c);
          out += " ";
        }
      }
    };
    walk(el);
    return norm(out);
  }
  /**
   * Calls visit(element, sample) for every element that has a text node of its own matching `re`, or that holds such a
   * phrase across its children. Walks down only where the text below matches: textContent is computed by the engine
   * itself, so whole branches without a match cost one test. Covers shadow trees and same-origin frames.
   */
  function textHits(re, visit) {
    const scan = (node, isElement) => {
      let own = "";
      let below = false;
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          if (c.data.length >= 4 && re.test(c.data)) own = own || c.data;
        } else if (c.nodeType === 1) {
          const t = tagOf(c);
          if (NEVER[t] || t === "textarea" || t === "select") continue;
          const text = c.textContent;
          if (text.length >= 4 && re.test(text)) {
            below = true;
            scan(c, true);
          }
        }
      }
      if (isElement && (own || !below)) visit(node, own || node.textContent);
    };
    const start = (root) => {
      const text = (root && root.textContent) || "";
      if (text.length >= 4 && re.test(text)) scan(root, false);
    };
    if (document.body) start(document.body);
    for (const host of registry.shadowHosts || []) {
      if (!host.isConnected) {
        registry.shadowHosts.delete(host);
        continue;
      }
      const root = shadowOf(host);
      if (root) start(root);
    }
    let frames = [];
    try {
      frames = document.querySelectorAll("iframe,frame");
    } catch (e) {
      frames = [];
    }
    for (const f of frames) {
      try {
        const doc = f.contentDocument;
        if (doc && doc.body && shown(f)) start(doc.body);
      } catch (e) {
        /* a frame of another site */
      }
    }
  }

  // Keep a bounded action-local history. A final snapshot alone cannot distinguish
  // "Draft → Saved → Draft" from an untouched page or a disappearing toast.
  let watchedFields = [];
  function liveField({ el, root }) {
    if (el.isConnected) return el;
    // A framework can replace an editor when applying or undoing a change.
    // Only follow the same keyed field in the same document or shadow tree.
    const next = el.id && root.getElementById(el.id);
    return next?.isConnected && tagOf(next) === tagOf(el) && next.type === el.type && next.name === el.name ? next : null;
  }
  // Only callbacks on pre-action timer chains can supply unrelated ticks.
  // A synchronous edit, a new timer or a nonnumeric reply still counts.
  let ticks = new WeakMap();
  const CLOCK = /^((?:(?:time(?: left| remaining| elapsed)?|elapsed(?: time)?|countdown|timer|remaining(?: time)?)\s*[:=]?\s*)?)(?:\d+:){0,2}\d+(?:[.,]\d+)?(\s*(?:\/\s*\d+(?:[.,]\d+)?\s*)?(?:ms|s|secs?|seconds?)?\s*(?:left|remaining)?)$/i;
  function clockInitialized(r) {
    const data = r.type === "characterData";
    if (!data && (r.type !== "childList" || r.addedNodes.length !== 1)) return null;
    const node = data ? r.target : r.addedNodes[0];
    const el = data ? node.parentElement : r.target;
    if (node.nodeType !== 3 || node.length > 80 || !el || el.nodeType !== 1 || !CLOCK.test(node.data.trim())) return null;
    const key = (el.id + " " + (attr(el, "class") || "")).replace(/([a-z])([A-Z])/g, "$1 $2");
    return attr(el, "role") === "timer" || /(?:^|[^a-z])(?:count[-_ ]?down|timer|clock|stopwatch|time[-_ ]?(?:left|remaining|elapsed))(?:[^a-z]|$)/i.test(key) ? el : null;
  }
  function timerTick(r) {
    const data = r.type === "characterData";
    if (!data && (r.type !== "childList" || r.removedNodes.length !== 1 || r.addedNodes.length !== 1 || r.removedNodes[0].nodeType !== 3)) return null;
    const node = data ? r.target : r.addedNodes[0];
    const previous = data ? r.oldValue : r.removedNodes[0].data;
    if (node.nodeType !== 3 || !previous || previous.length > 80 || node.length > 80) return null;
    const old = CLOCK.exec(previous.trim()), current = CLOCK.exec(node.data.trim());
    if (!old || !current || old[1] !== current[1] || old[2] !== current[2]) return null;
    return data ? node.parentElement : r.target;
  }
  function captureChanges(records, entries, background = false) {
    if (background) {
      records = records.filter(r => {
        const region = timerTick(r);
        if (!region) return true;
        const data = r.type === "characterData";
        const node = data ? r.target : r.addedNodes[0];
        const previous = data ? r.oldValue : r.removedNodes[0].data;
        const prior = ticks.get(region);
        ticks.set(region, { node, current: node.data, previous: prior?.current === previous ? prior.previous : previous });
        return false;
      }).filter(r => !(r.type === "attributes" && r.attributeName === "style" && ticks.has(r.target)));
    }
    if (!records.length || entries.length >= 60) return records.length;
    // Sample alongside the confirmation mutation. Keep field values out of
    // the observation protocol, including any intermediate value.
    for (const f of watchedFields) {
      if (f.changed) continue;
      const el = liveField(f);
      if (el && el.value !== f.initial) f.changed = true;
    }
    const textOf = (node) => {
      if (node.nodeType === 3) return node.data;
      if (node.nodeType !== 1 || NEVER[tagOf(node)]) return "";
      return node.textContent || "";
    };
    for (const r of records) {
      if (entries.length >= 60) break;
      const data = r.type === "characterData";
      const region = data ? r.target.parentElement : r.target;
      if (!region || NEVER[tagOf(region)]) continue;
      if (r.type === "attributes") {
        // A pre-rendered status can be revealed and hidden without any new text.
        if (!/^(hidden|style|class|aria-hidden)$/.test(r.attributeName) ||
            region.firstElementChild || !region.firstChild) continue;
        const text = norm(textOf(region));
        if (!text || text.length > 160 || !region.isConnected) continue;
        beginPass();
        if (visible(region) && attr(region, "aria-hidden") !== "true" &&
            !entries.some(e => e.revealed && e.node === region && e.text === text)) {
          entries.push({ node: region, region, text, revealed: true });
        }
        continue;
      }
      // Only a replacement in the same region is evidence of a return to
      // earlier content. Appending a toast next to existing text isn't one.
      const prior = data ? r.oldValue : r.removedNodes.length === 1 ? textOf(r.removedNodes[0]) : "";
      const previous = prior && prior.length <= 300 ? norm(prior) : "";
      for (const node of data ? [r.target] : r.addedNodes) {
        if (entries.length >= 60) break;
        const text = norm(textOf(node)).slice(0, 200);
        // A blank value is distinct from a toast appended to a container.
        const wasEmpty = node.nodeType === 3 && (data ? r.oldValue === "" :
          !r.removedNodes.length && !r.previousSibling && !r.nextSibling && r.addedNodes.length === 1);
        if (text) entries.push({ node, region, text, previous, data, wasEmpty });
      }
    }
    return records.length;
  }

  function finishChanges(entries) {
    beginPass();
    const fields = watchedFields;
    watchedFields = [];
    const restoredField = fields.some(f => {
      const el = f.changed && liveField(f);
      return el && el.value === f.initial && visible(el);
    });
    const texts = [], gone = [], replacements = [], revealed = [];
    for (const e of entries) {
      const { node, region, text } = e;
      const el = node.nodeType === 1 ? node : node.parentElement;
      const there = node.isConnected && el && visible(el) && attr(el, "aria-hidden") !== "true" &&
        norm(node.textContent).slice(0, 200) === text;
      // Styling an existing control without changing its text isn't a reply.
      if (e.revealed && there) {
        revealed.push(text);
        continue;
      }
      texts.push(text);
      if (there) continue;
      if (!gone.includes(text)) gone.push(text);
      if (!e.revealed && region.nodeType === 1 && region.isConnected && visible(region)) {
        const current = e.data && node.isConnected ? node.data : region.textContent || "";
        if ((current || e.wasEmpty) && current.length <= 300 && norm(current) !== text) {
          const control = !!region.closest('button, a[href], [role="button"], [role="progressbar"]');
          replacements.push({ text, previous: e.previous, current: norm(current), control, busy: busyText(text), wasEmpty: e.wasEmpty });
        }
      }
    }
    let notices = [];
    try {
      notices = noticesIn(entries.filter(e => !e.revealed).map(e => e.node));
    } catch {
      // A detached node can no longer supply a notice.
    }
    return { texts, gone, notices, replacements, revealed, restoredField };
  }

  // ---- "still working" indicators: the outcome of an action has not arrived while one of these is shown
  const BUSY_ID = /^(?:spinner|loader|loading|busy|loading[-_]?(?:spinner|overlay))$/i;
  const BUSY_SELECTOR = '[aria-busy="true"],[role="progressbar"],progress,[class],[id]';
  const BUSY_CLASS = /(?:^|[\s_-])(?:spinner|spinning|spin|loading|loader|busy|progress(?:bar)?|pending|skeleton|shimmer)(?:$|[\s_-])/i;
  const BUSY_START = /^(?:procesando|cargando|guardando|enviando|por favor espere|processing|loading|please wait|working|submitting|sending|saving|verifying|validating|checking|authori[sz]ing|authenticating|contacting|connecting|uploading|placing|paying|booking|updating|calculating|searching|redirecting|generating|preparing|one moment|just a (?:moment|sec(?:ond)?)|hold on|wait(?:ing)?|מעבד|מעבדים|טוען|טוענים|אנא המתן|אנא המתינו|נא להמתין|רק רגע|שולח|שולחים|שומר|שומרים|מאמת|מאמתים|בודק|בודקים|מתחבר|מעלה|מבצע|מבצעים|מעדכן|מחשב|מחפש|בתהליך|ממתין)(?![\w\u05D0-\u05EA])/i;
  const BUSY_WHOLE = /^(?:(?:please wait|one moment|just a (?:moment|sec(?:ond)?)|hold on)(?:,? please)?|procesando|cargando|guardando|enviando|por favor espere|loading|processing|working|submitting|sending|saving|verifying|אנא המתן|אנא המתינו|נא להמתין|רק רגע|טוען|מעבד)[\s.…!]*$/i;
  const BUSY_ANY = /procesando|cargando|guardando|enviando|por favor espere|processing|loading|please wait|working|submitting|sending|saving|verifying|validating|checking|authori[sz]ing|authenticating|contacting|connecting|uploading|placing|paying|booking|updating|calculating|searching|redirecting|generating|preparing|moment|hold on|wait|מעבד|טוענ?|המת[ןי]|להמתין|רגע|שולח|שומר|מאמת|בודק|מתחבר|מעלה|מבצע|מעדכן|מחשב|מחפש|בתהליך|ממתין/i;
  /** A short text that says the page is in the middle of something: "Processing payment…", "Please wait". */
  const busyText = (text) => text.length <= 60 && (BUSY_WHOLE.test(text) || (BUSY_START.test(text) && /(?:…|\.{2,})\s*$/.test(text)));
  /** Labels of visible work in progress. Preserve multiplicity for before/after comparisons. */
  function busy() {
    const out = [];
    const add = label => { if (out.length < 24) out.push(label); };
    // Navigation already walks the composed DOM for other signals.
    // A standalone poll only needs the much smaller candidate list.
    const nodes = pass.hints ? pass.hints.busy : [];
    if (!pass.hints) {
      const scan = root => {
        if (!root) return;
        for (const el of root.querySelectorAll(BUSY_SELECTOR)) nodes.push(el);
        for (const frame of root.querySelectorAll("iframe,frame")) {
          try { if (frame.contentDocument) scan(frame.contentDocument); } catch { /* opaque */ }
        }
      };
      scan(document);
      for (const host of registry.shadowHosts) if (host.isConnected) scan(shadowOf(host));
    }
    for (const el of nodes) {
      const t = tagOf(el);
      const aria = attr(el, "aria-busy") === "true";
      const progress = t === "progress" || attr(el, "role") === "progressbar";
      if (!aria && !progress && !BUSY_CLASS.test(attr(el, "class") || "") && !BUSY_ID.test(el.id)) continue;
      if (!aria && progress) {
        const value = attr(el, "aria-valuenow") ?? attr(el, "value");
        const max = Number(attr(el, "aria-valuemax") || attr(el, "max") || (t === "progress" ? 1 : 100));
        if (value != null && max > 0 && Number(value) >= max) continue;
      }
      if (!visible(el) || css(el, "opacity") === "0") continue;
      if (t === "body" || t === "html") {
        if (aria) add("the page is marked as busy");
      } else add(brief(el));
    }
    textHits(BUSY_ANY, (el) => {
      if (out.length >= 24) return;
      const text = norm(el.textContent || "");
      if (busyText(text.replace(/\u00e2\u20ac\u00a6$/, "…")) && visible(el) && css(el, "opacity") !== "0") add(JSON.stringify(text));
    });
    return out;
  }

  // ---- how the page itself marks a text: as an error (red, an error class, an alert role, ❌) or as a success
  // (green, a success class, ✓). This does not depend on the words of the message.
  // "problem" also names ordinary content (e.g. an algebra exercise).
  // Require a message or an explicit error cue in that case.
  const BAD_TOKEN = /(?:^|[^a-z])(?:errors?|err|danger|invalid|fail(?:ed|ure)?|warn(?:ing)?|critical|fatal|negative|bad|denied|declined|rejected|wrong|red)(?:[^a-z]|$)/i;
  const GOOD_TOKEN = /(?:^|[^a-z])(?:success(?:ful)?|ok|done|positive|valid|confirm(?:ed|ation)?|green|saved|completed?)(?:[^a-z]|$)/i;
  const BAD_SIGN = /^[\s\p{P}]*(?:\u274C|\u2716|\u2717|\u2718|\u26D4|\u{1F6AB}|\u2757|\u203C|\u26A0|\u{1F534}|\u{1F6D1})/u;
  const GOOD_SIGN = /^[\s\p{P}]*(?:\u2713|\u2714|\u2705|\u{1F389}|\u{1F44D}|\u{1F7E2})/u;
  /** "red" / "green" / "" for a computed colour. */
  function hueOf(color) {
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+)(%?))?/.exec(String(color || ""));
    if (!m) return "";
    if (m[4] !== undefined && Number(m[4]) / (m[5] ? 100 : 1) < 0.3) return ""; // (almost) transparent
    const r = Number(m[1]) / 255, g = Number(m[2]) / 255, b = Number(m[3]) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    if (d < 0.08) return ""; // grey, black, white
    const sat = d / (1 - Math.abs(2 * l - 1) || 1);
    if (sat < 0.35 || l < 0.12 || l > 0.97) return "";
    let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
    if (h <= 18 || h >= 340) return "red";
    if (h >= 85 && h <= 165) return "green";
    return "";
  }
  /** How the element that shows `text` is marked: { bad: "red text" | "an error class" | "an alert" | …, good: "…" } */
  function marksOf(el, text) {
    const out = { bad: "", good: "" };
    if (BAD_SIGN.test(text)) out.bad = "an error sign";
    if (GOOD_SIGN.test(text)) out.good = "a success sign";
    const size = text.length;
    const hue = hueOf(css(el, "color"));
    if (hue === "red" && !out.bad) out.bad = "red text";
    if (hue === "green" && !out.good) out.good = "green text";
    // the block of the message and the boxes around it, as long as they hold little else
    for (let n = el, depth = 0; n && n.nodeType === 1 && depth < 4; n = parentOf(n), depth++) {
      const t = tagOf(n);
      if (t === "body" || t === "html") break;
      if (depth > 0 && norm(n.textContent || "").length > size * 2 + 40) break;
      const key = ((attr(n, "class") || "") + " " + (n.id || "")).replace(/([a-z0-9])([A-Z])/g, "$1 $2"); // errorMessage → error Message
      if (numericRow(n, out.bad === "red text")) {
        // The team name can inherit the row's color too.
        if (out.bad === "red text" && hueOf(css(n, "color")) === "red") out.bad = "";
        continue;
      }
      if (!out.bad && BAD_TOKEN.test(key) && !numericCell(n)) out.bad = "an error class";
      if (!out.good && GOOD_TOKEN.test(key)) out.good = "a success class";
      const role = attr(n, "role") || "";
      if (!out.bad && (role === "alert" || role === "alertdialog" || attr(n, "aria-live") === "assertive")) out.bad = "an alert";
      if (depth <= 2) {
        const bg = hueOf(css(n, "backgroundColor"));
        const edge = /^(?:none|hidden|)$/.test(css(n, "borderTopStyle") || "") && /^(?:none|hidden|)$/.test(css(n, "borderLeftStyle") || "") ? "" : hueOf(css(n, "borderLeftColor")) || hueOf(css(n, "borderTopColor"));
        if (!out.bad && (bg === "red" || edge === "red")) out.bad = "a red box";
        if (!out.good && (bg === "green" || edge === "green")) out.good = "a green box";
      }
    }
    if ((out.bad === "red text" || out.bad === "a red box") && numericCell(el)) out.bad = "";
    return out;
  }
  /** For each text (a line that is new on the page): how the element that shows it is marked. */
  function marksFor(texts) {
    return (texts || []).map((raw) => {
      const text = norm(String(raw || ""));
      const el = findText(text);
      return el ? Object.assign({ found: true }, marksOf(el, text)) : { found: false, bad: "", good: "" };
    });
  }

  /** The element that shows a text (a line of the page map), or null. */
  function findText(raw) {
    const words = norm(String(raw || "")).split(" ").filter(Boolean).slice(0, 6);
    if (!words.length) return null;
    let re = null;
    try {
      re = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"));
    } catch (e) {
      return null;
    }
    let el = null;
    textHits(re, (node) => {
      if (!el && visible(node)) el = node;
    });
    return el;
  }
  /** What the block around `el` says and where it stands: the facts the session needs to judge it as a message. */
  function noticeAt(el) {
    // the block this text belongs to, and whether the text sits inside a control (a control's caption is not a message)
    let block = el;
    let inControl = false;
    for (let n = el; n && n.nodeType === 1; n = parentOf(n)) {
      if (controlLike(n)) inControl = true;
      block = n;
      if (!INLINE_TAGS[tagOf(n)]) break;
    }
    if (inControl || !visible(el) || !visible(block)) return null;
    const text = messageText(block);
    if (!text || text.length > 260) return null;
    // "Change: −4%" is a figure, although "Change" can also begin a validation instruction.
    const w = isCell(block) && !explicitError(block) && tableNumber(text) ? { v1: [], v2: [], neg: [] } : failureWords(text);
    const marks = marksOf(el, text);
    if (!w.v1.length && !w.v2.length && !w.neg.length && !marks.bad && !marks.good) return null;
    let cue = false;
    let dialog = false;
    let dialogBox = null;
    for (let n = block, depth = 0; n && n.nodeType === 1 && depth < 6; n = parentOf(n), depth++) {
      const role = attr(n, "role") || "";
      const live = attr(n, "aria-live") || "";
      const nt = tagOf(n);
      if (depth < 4 && (/^(status|log|alert|alertdialog)$/.test(role) || live === "polite" || live === "assertive" || nt === "output" || MESSAGE_CUE.test((attr(n, "class") || "") + " " + (n.id || "")))) cue = true;
      if (!dialog && (nt === "dialog" || role === "dialog" || role === "alertdialog" || attr(n, "aria-modal") === "true")) {
        dialog = true;
        dialogBox = n;
      }
    }
    let items = 0;
    const item = block.closest ? block.closest("li,tr,dd,dt,option,[role=row],[role=listitem]") : null;
    if (item && item.parentElement) for (const sib of item.parentElement.children) if (tagOf(sib) === tagOf(item)) items++;
    return {
      text: cut(text, 220),
      v1: [...new Set(w.v1)].slice(0, 6),
      v2: [...new Set(w.v2)].slice(0, 6),
      states: w.v2.filter((x) => !RULE_WORD.test(x)).length, // "sold out", "invalid", "not available"… (not "must", "cannot")
      endings: w.v2.filter((x) => ENDING_WORD.test(x)).length, // "closed", "were ended", "turned off"
      labelled: /^[^.:!?]{2,60}:\s/.test(text) && [...w.v1, ...w.v2].every((x) => text.toLowerCase().indexOf(x) > text.indexOf(":")), // "Status: closed"
      neg: [...new Set(w.neg)].slice(0, 4), // plain negation: "not", "don't", "already"
      cue: cue || dialog,
      dialog,
      around: dialogBox ? plainText(dialogBox).length : 0, // how much text the dialog holds: a message, or a whole form
      field: Boolean(block.querySelector && block.querySelector("input:not([type=hidden]),select,textarea")),
      items,
      ask: CONFIRMATION.test(plainText(block)),
      heading: /^h[1-6]$/.test(tagOf(block)),
      bad: marks.bad, // how the page marks it: "red text", "an error class", "an alert", "an error sign"
      good: marks.good,
    };
  }
  /**
   * Notices of the text that was written into the page (the nodes a mutation recorder collected): one per block,
   * at most 24. Works on the nodes themselves, so it does not depend on how the page map prints a line.
   */
  function noticesIn(nodes) {
    const out = [];
    const seen = new Set();
    let budget = 150;
    const add = (el) => {
      if (out.length >= 24 || !el || el.nodeType !== 1 || !el.isConnected) return;
      let n = null;
      try {
        n = noticeAt(el);
      } catch (e) {
        n = null;
      }
      if (!n || seen.has(n.text)) return;
      seen.add(n.text);
      out.push(n);
    };
    const visit = (el) => {
      if (budget-- <= 0 || NEVER[tagOf(el)]) return;
      let own = false;
      for (const c of kids(el)) {
        if (c.nodeType === 3) {
          if (!own && /\S/.test(c.data)) own = true;
        } else if (c.nodeType === 1) visit(c);
      }
      if (own) add(el);
    };
    for (const node of nodes || []) {
      if (!node || !node.isConnected) continue;
      if (node.nodeType === 3) add(node.parentElement);
      else if (node.nodeType === 1) visit(node);
    }
    return out;
  }
  /** For each text (a line that is new on the page): the notice of the block that shows it, or null. */
  function noticesFor(lines) {
    return (lines || []).map((raw) => {
      const el = findText(raw);
      return el ? noticeAt(el) : null;
    });
  }
  /** Text that is not in a text node: the value of a read-only field, the label of an image or an icon. */
  function attributeNotices() {
    const list = [];
    let extra = [];
    try {
      extra = document.querySelectorAll('input[readonly],textarea[readonly],input[disabled],textarea[disabled],img[alt],[role="img"][aria-label],[role="status"][aria-label],svg[aria-label]');
    } catch (e) {
      extra = [];
    }
    for (const el of extra) {
      if (list.length >= 40) break;
      const t = tagOf(el);
      let text = "";
      if (t === "input" || t === "textarea") {
        if (t === "input" && !/^(?:text|search|tel|url|email|)$/.test((attr(el, "type") || "").toLowerCase())) continue;
        text = String(el.value || "");
      } else if (t === "img") text = attr(el, "alt") || "";
      else text = attr(el, "aria-label") || "";
      text = norm(text);
      if (text.length < 4 || text.length > 260) continue;
      const w = failureWords(text);
      if (!w.v1.length && !w.v2.length) continue;
      let inControl = false;
      for (let n = parentOf(el), depth = 0; n && n.nodeType === 1 && depth < 4; n = parentOf(n), depth++) if (controlLike(n)) inControl = true;
      if (inControl || !visible(el)) continue; // an icon inside a button is part of the button's caption
      list.push({ text: cut(text, 220), v1: [...new Set(w.v1)].slice(0, 6), v2: [...new Set(w.v2)].slice(0, 6), states: w.v2.filter((x) => !RULE_WORD.test(x)).length, endings: 0, neg: [], attribute: true, cue: false, dialog: false, around: 0, field: false, items: 0, ask: CONFIRMATION.test(text), heading: false });
    }
    return list;
  }

  // Keep step identity independent of typed values, node references and hidden wizard panels.
  // A list of multiple visible step numbers is ambiguous unless the page marks the active one.
  const FLOW_LABEL = /(?:^|[\s:|(\[·—–-])(?:step|stage|שלב)\s*(?:no\.?|מספר)?\s*[:#.-]?\s*(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|ראשון|שני|שלישי)(?![\wא-ת])(?:\s*(?:of|\/|מתוך)\s*(\d{1,3}))?/i;
  const FLOW_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, ראשון: 1, שני: 2, שלישי: 3 };
  // Only an explicit, new receipt in a heading/status can explain a reset for a new entry.
  const FLOW_RECEIPT = /^(?:(?:your )?(?:order|payment|application|registration|request|booking|form|submission) (?:has been |was )?(?:successfully )?(?:placed|submitted|received|confirmed|completed|processed)(?: successfully)?|(?:ההזמנה|הבקשה|ההרשמה|הטופס|התשלום) (?:התקבלה|אושרה|הושלמה|נשלחה|התקבל|אושר|הושלם|נשלח)(?: בהצלחה)?)[.!✓\s]*$/i;
  function activeListStep(el, key) {
    const p = el.parentElement;
    return /(?:^|[\s_-])(?:active|current)(?:$|[\s_-])/i.test(key) && p && /step|stage/i.test((p.id || "") + " " + (attr(p, "class") || ""));
  }
  function workflowSignals() {
    const h = hints();
    const identity = [];
    let step = null, total = null, rank = 0, receipt = "", fields = 0;
    const mark = (priority, value, count) => {
      if (priority < rank || !/^\d{1,3}$/.test(value)) return;
      const n = Number(value);
      const max = /^\d{1,3}$/.test(count) ? Number(count) : null;
      if (max && n > max) return;
      if (rank === priority && step !== n) { step = null; total = null; return; }
      rank = priority;
      step = n;
      total = max;
    };
    const label = (priority, text) => {
      const m = FLOW_LABEL.exec(text);
      if (m) mark(priority, FLOW_WORDS[lower(m[1])] || m[1], m[2]);
    };
    label(1, document.title);
    const urlStep = /(?:^|[/?#&])(?:step|stage)[=_/-]?(\d{1,3})(?=$|[/?#&])/i.exec(window.location.pathname + window.location.search + window.location.hash);
    if (urlStep) mark(2, urlStep[1]);
    for (const el of h.flowMarks) {
      if (!visible(el)) continue;
      const tag = tagOf(el), role = attr(el, "role"), key = (el.id || "") + " " + (attr(el, "class") || "");
      const heading = /^(h[1-6]|legend)$/.test(tag) || role === "heading";
      const active = attr(el, "aria-current") === "step" || (/(?:step|stage)/i.test(key) && /(?:^|[\s_-])(?:active|current)(?:$|[\s_-])/i.test(key)) || activeListStep(el, key);
      const text = heading || role === "status" || active || el.childElementCount <= 2 ? cut(plainText(el), 120) : "";
      if (heading && text) identity.push("h:" + text);
      if ((heading || role === "status") && FLOW_RECEIPT.test(text)) receipt = hash(text);
      label(active ? 8 : heading ? 5 : 4, attr(el, "aria-label") || text);
      mark(8, attr(el, "data-current-step"));
      mark(active ? 8 : 3, attr(el, "data-step"));
      const id = /(?:^|[\s_-])(?:step|stage)[_-]?(\d{1,3})(?=$|[\s_-])/i.exec(key);
      if (id) mark(active ? 8 : 3, id[1]);
      if (active || /step|stage/i.test(key)) {
        const digits = /^(\d{1,3})(?:\s*(?:\/|of|מתוך)\s*(\d{1,3}))?$/i.exec(text);
        if (digits) mark(active ? 8 : 4, digits[1], digits[2]);
      }
      const item = tagOf(el.parentElement) === "li" ? el.parentElement : el;
      if (active && item.parentElement && item.parentElement.childElementCount > 1 && item.parentElement.childElementCount <= 50) {
        const siblings = item.parentElement.children;
        mark(7, Array.prototype.indexOf.call(siblings, item) + 1, siblings.length);
      }
      if (tag === "progress" || role === "progressbar") {
        const max = attr(el, tag === "progress" ? "max" : "aria-valuemax");
        if (Number(max) >= 2 && Number(max) <= 20) mark(3, attr(el, tag === "progress" ? "value" : "aria-valuenow"), max);
      }
    }
    for (const el of h.flowControls) {
      if (!visible(el)) continue;
      const tag = tagOf(el), type = lower(attr(el, "type"));
      if (tag === "button" || attr(el, "role") === "button" || /^(button|submit|reset|image)$/.test(type)) {
        identity.push("b:" + cut(nameOf(el), 80));
      } else {
        fields++;
        identity.push([tag, type, attr(el, "name") || el.id || attr(el, "aria-label") || attr(el, "placeholder") || cut(nameOf(el), 80)].join(":"));
      }
    }
    return { origin: window.location.origin, step, total, receipt, fields, key: identity.length ? hash(identity.join("\n")) : "" };
  }

  function probe(options) {
    watchedFields = [];
    const controls = { editors: 0, fields: options?.watchFields ? watchedFields : null, ticks: options?.watchFields ? null : ticks };
    ticks = new WeakMap();
    const snap = snapshot(Object.assign({ links: "none" }, options, { controls }));
    pass.workflow = Boolean(options && options.workflow);
    // Some applications replace the view or use pushState without loading
    // another document. Avoid another DOM walk on normal actions.
    let service = null;
    if (pass.workflow && (OUTAGE_CUE.test(document.title) || OUTAGE_CUE.test(snap.text.slice(0, 2200)) || /right back|back (?:soon|shortly)|נ(?:שוב|חזור) בקרוב/i.test(snap.text.slice(0, 500)))) {
      const head = document.querySelector("h1");
      service = outageSignals(norm(document.title), head && shown(head) ? plainText(head) : "", document.body ? plainText(document.body) : "");
    }
    const active = document.activeElement;
    let focus = "";
    if (active && active !== document.body && active !== document.documentElement) focus = tagOf(active) + ":" + cut(nameOf(active), 40);
    return {
      url: window.location.href,
      title: document.title,
      lines: snap.text ? snap.text.split("\n") : [],
      collections: options?.collections ? persistenceCollections(snap.text) : undefined,
      interactive: snap.interactive,
      editors: controls.editors,
      openedControl: options?.launcher ? openedControl(options.launcher, true) : undefined,
      ...service,
      loginForm: loginFormVisible(),
      focusName: focus ? cut(nameOf(active), 120) : "",
      focus,
      scroll: HAS_LAYOUT ? [Math.round(window.scrollX), Math.round(window.scrollY)] : [registry.scroll.x, registry.scroll.y],
      ...storageDigest(),
      workflow: pass.workflow ? workflowSignals() : undefined,
      errors: errorSignals(),
      notices: { list: options && options.notices === false ? [] : attributeNotices() },
      modals: overlays().filter((o) => o.modal).length,
      ready: document.readyState,
    };
  }

  // ------------------------------------------------------------------ extraction
  function valueOf(el, how) {
    if (!el) return null;
    const mode = how || "text";
    if (mode === "text") {
      const tag = tagOf(el);
      if (tag === "input" || tag === "textarea" || tag === "select") return fieldValue(el);
      return plainText(el);
    }
    if (mode === "html") return el.outerHTML;
    if (mode === "value") return fieldValue(el);
    if (mode === "href" || mode === "src") {
      const raw = attr(el, mode) || (el.closest && el.closest("a[href]") ? attr(el.closest("a[href]"), "href") : null);
      if (raw === null) return null;
      try {
        return new window.URL(raw, el.ownerDocument.baseURI).href;
      } catch (e) {
        return raw;
      }
    }
    if (mode === "number") {
      const m = /-?\d[\d,.\s]*\d|-?\d/.exec(plainText(el));
      if (!m) return null;
      let s = m[0].replace(/\s/g, "");
      if (/,\d{1,2}$/.test(s) && !/\.\d/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
      else s = s.replace(/,/g, "");
      const n = Number(s);
      return Number.isFinite(n) ? n : null;
    }
    if (mode === "checked") return Boolean(el.checked);
    if (mode[0] === "@") return attr(el, mode.slice(1));
    return attr(el, mode);
  }

  function tableData(table, spec) {
    const rows = [...table.rows].filter((r) => (spec.include_hidden ? true : shown(r)));
    if (!rows.length) return { header: [], rows: [] };
    let header = [];
    let start = 0;
    const first = rows[0];
    if ([...first.cells].some((c) => tagOf(c) === "th") && ![...first.cells].some((c) => tagOf(c) === "td")) {
      header = [...first.cells].map((c) => plainText(c));
      start = 1;
    } else if (table.tHead && table.tHead.rows.length) {
      header = [...table.tHead.rows[table.tHead.rows.length - 1].cells].map((c) => plainText(c));
      start = table.tHead.rows.length;
    }
    const data = [];
    for (const row of rows.slice(start)) {
      if (row.parentElement && tagOf(row.parentElement) === "tfoot" && !spec.include_footer) continue;
      const cells = [...row.cells];
      if (!cells.length) continue;
      data.push(cells.map((c) => (spec.cell === "html" ? c.innerHTML : spec.cell === "href" ? valueOf(c.querySelector("a[href]"), "href") : plainText(c))));
    }
    return { header, rows: data };
  }
  function findTable(sel) {
    const tables = deepQuery("table").filter((t) => isDataTable(t) && shown(t));
    if (sel === true || sel === undefined || sel === null) return tables[0] || null;
    if (typeof sel === "number") return tables[sel - 1] || null;
    if (typeof sel === "object") {
      const r = resolveNow(sel, { allowHidden: true });
      const el = r.ok ? element(r.ref) : null;
      return el ? (tagOf(el) === "table" ? el : el.closest("table") || el.querySelector("table")) : null;
    }
    const s = String(sel);
    try {
      const byCss = deepQuery(s).map((el) => (tagOf(el) === "table" ? el : el.querySelector("table") || el.closest("table"))).filter(Boolean);
      if (byCss.length) return byCss[0];
    } catch (e) {
      /* not a selector: treat as a name */
    }
    const want = lower(s);
    return (
      tables.find((t) => lower(nameOf(t)) === want) ||
      tables.find((t) => lower(nameOf(t)).includes(want)) ||
      tables.find((t) => { const h = precedingHeading(t); return h && lower(h).includes(want); }) ||
      tables.find((t) => tableData(t, {}).header.some((h) => lower(h) === want)) ||
      null
    );
  }
  function precedingHeading(el) {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) {
        if (/^h[1-6]$/.test(tagOf(s))) return plainText(s);
        const h = s.querySelector && s.querySelector("h1,h2,h3,h4,h5,h6");
        if (h) return plainText(h);
      }
    }
    return "";
  }

  function byLabel(label, scope) {
    const want = lower(label).replace(/:$/, "");
    const eq = (s) => lower(s).replace(/:$/, "") === want;
    const root = scope || document.body || document.documentElement;
    for (const dt of root.querySelectorAll("dt")) {
      if (!eq(plainText(dt, true))) continue;
      let dd = dt.nextElementSibling;
      while (dd && tagOf(dd) !== "dd") dd = dd.nextElementSibling;
      if (dd) return { value: plainText(dd, true), via: "dl" };
    }
    for (const cell of root.querySelectorAll("th,td")) {
      if (!eq(plainText(cell, true))) continue;
      const row = cell.parentElement;
      const cells = row ? [...row.cells] : [];
      const i = cells.indexOf(cell);
      if (cells.length >= 2 && i < cells.length - 1 && (tagOf(cell) === "th" || i === 0) && row.parentElement && tagOf(row.parentElement) !== "thead") {
        return { value: plainText(cells[i + 1], true), via: "table-row" };
      }
      const table = cell.closest("table");
      if (table && (tagOf(cell) === "th" || (row && row.rowIndex === 0))) {
        const next = table.rows[row.rowIndex + 1];
        if (next && next.cells[i]) return { value: plainText(next.cells[i], true), via: "table-column" };
      }
    }
    // a field with that label
    const f = candidatesFor({ label }, scope).list[0];
    if (f && eq(nameOf(f))) return { value: fieldValue(f), via: "field" };
    // <b>Label:</b> value   /   <span class=label>Label</span><span>value</span>
    let hit = null;
    const all = root.querySelectorAll("*");
    for (const el of all) {
      if (el.children.length > 0 && el.childNodes.length > 3) continue;
      if (NEVER[tagOf(el)]) continue;
      if (!eq(plainText(el, true))) continue;
      hit = el;
      break;
    }
    if (hit) {
      let sib = hit.nextSibling;
      while (sib && ((sib.nodeType === 3 && !norm(sib.data).replace(/^[:\-–—]\s*/, "")) || sib.nodeType === 8)) sib = sib.nextSibling;
      if (sib) {
        const v = sib.nodeType === 3 ? norm(sib.data).replace(/^[:\-–—]\s*/, "") : plainText(sib, true);
        if (v) return { value: v, via: "adjacent" };
      }
      const p = hit.parentElement;
      if (p) {
        const whole = plainText(p, true);
        const own = plainText(hit, true);
        const idx = whole.indexOf(own);
        const rest = norm(whole.slice(idx + own.length)).replace(/^[:\-–—]\s*/, "");
        if (rest && rest.length < 300) return { value: rest, via: "parent-text" };
      }
    }
    // "Label: value" inside one text block
    const esc = want.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp("(?:^|[\\n>]|\\s)" + esc + "\\s*[:\\-–—]\\s*([^\\n|]{1,200})", "i");
    const text = (root.innerText !== undefined && HAS_LAYOUT ? root.innerText : blockText(root));
    const m = re.exec(text);
    if (m) return { value: norm(m[1]), via: "text-pattern" };
    return null;
  }
  /** Page text with one line per block (used for regex extraction and wait-for-text). */
  function blockText(root) {
    const snap = [];
    const ctx = makeCtx({ mode: "full", links: "none", maxChars: 0, nameMax: 400, valueMax: 400, maxOptions: 50, maxTableRows: 100000, plain: true });
    walk(root || document.body || document.documentElement, ctx);
    for (const l of ctx.lines) snap.push(l.replace(/\{@\d+ [a-z()]+(?:\([a-z-]+\))? "((?:[^"\\]|\\.)*)"[^}]*\}/g, "$1").replace(/^@\d+ [a-z()]+ "((?:[^"\\]|\\.)*)".*$/, "$1").replace(/\[((?:[^\]\\]|\\.)*)\]\(@\d+[^)]*\)/g, "$1"));
    return snap.join("\n");
  }

  function extractOne(spec) {
    if (typeof spec === "string") spec = { css: spec };
    let scope = null;
    if (spec.within !== undefined) {
      const w = typeof spec.within === "object" && spec.within.closest ? spec.within : { anchor: spec.within };
      const anchor = resolveNow(w.anchor !== undefined ? w.anchor : Object.assign({}, w, { closest: undefined }), { allowHidden: true });
      if (!anchor.ok) return { found: false, value: null, error: "within: " + anchor.message };
      scope = element(anchor.ref);
      if (w.closest) scope = scope.closest(w.closest) || scope;
      else if (w.anchor === undefined || typeof w.anchor !== "object" || w.anchor.css === undefined) {
        // text anchors point at a small node: widen to its row / card
        const wide = scope.closest("tr,li,article,[role=row],[role=listitem],[class*=card i],[class*=item i],[class*=product i],[class*=result i],[class*=row i]");
        if (wide) scope = wide;
      }
    }
    if (spec.title) return { found: Boolean(document.title), value: document.title };
    if (spec.url) return { found: true, value: window.location.href };
    if (spec.page_text) {
      const t = blockText(scope);
      return { found: t.length > 0, value: t };
    }
    if (spec.meta !== undefined) {
      const m = document.querySelector(`meta[name=${JSON.stringify(spec.meta)}],meta[property=${JSON.stringify(spec.meta)}],meta[itemprop=${JSON.stringify(spec.meta)}]`);
      return { found: Boolean(m), value: m ? attr(m, "content") : null };
    }
    if (spec.jsonld !== undefined) {
      const out = [];
      for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
        try {
          const data = JSON.parse(s.textContent);
          const items = Array.isArray(data) ? data : data["@graph"] ? data["@graph"] : [data];
          for (const it of items) {
            if (spec.jsonld === true || it["@type"] === spec.jsonld || (Array.isArray(it["@type"]) && it["@type"].includes(spec.jsonld))) out.push(it);
          }
        } catch (e) {
          /* malformed block */
        }
      }
      return { found: out.length > 0, value: spec.all ? out : out[0] || null, count: out.length };
    }
    if (spec.table !== undefined) {
      const table = scope && tagOf(scope) === "table" ? scope : findTable(spec.table);
      if (!table) return { found: false, value: null, error: "table not found" };
      const data = tableData(table, spec);
      let header = data.header;
      let rows = data.rows;
      const colIndex = (name) => {
        if (typeof name === "number") return name;
        const w = lower(name);
        let i = header.findIndex((h) => lower(h) === w);
        if (i === -1) i = header.findIndex((h) => lower(h).includes(w));
        return i;
      };
      if (spec.where) {
        for (const [col, want] of Object.entries(spec.where)) {
          const i = colIndex(col);
          if (i === -1) return { found: false, value: null, error: `column ${col} not found; columns: ${header.join(", ")}` };
          rows = rows.filter((r) => {
            const cell = lower(r[i] || "");
            if (want && typeof want === "object" && want.regex) return new RegExp(want.regex, want.flags || "i").test(r[i] || "");
            if (want && typeof want === "object" && want.equals !== undefined) return cell === lower(want.equals);
            return cell.includes(lower(want));
          });
        }
      }
      let cols = null;
      if (spec.columns) {
        cols = spec.columns.map(colIndex);
        const bad = spec.columns.filter((c, i) => cols[i] === -1);
        if (bad.length) return { found: false, value: null, error: `column(s) not found: ${bad.join(", ")}; columns: ${header.join(", ")}` };
      }
      if (spec.limit) rows = rows.slice(0, spec.limit);
      let value;
      if (spec.format === "rows" || !header.length) {
        value = cols ? rows.map((r) => cols.map((i) => r[i])) : rows;
        if (spec.format === "rows" && header.length) value = { header: cols ? cols.map((i) => header[i]) : header, rows: value };
      } else {
        const keys = cols ? cols.map((i) => header[i]) : header;
        const idx = cols || header.map((_, i) => i);
        value = rows.map((r) => {
          const o = {};
          idx.forEach((i, k) => {
            o[keys[k] || "col" + (i + 1)] = r[i] === undefined ? null : r[i];
          });
          return o;
        });
      }
      if (spec.column !== undefined) {
        const i = colIndex(spec.column);
        if (i === -1) return { found: false, value: null, error: `column ${spec.column} not found; columns: ${header.join(", ")}` };
        value = rows.map((r) => (r[i] === undefined ? null : r[i]));
      }
      if (spec.first) value = value[0] === undefined ? null : value[0];
      // one cell (a row picked with `where`, one `column`, exactly one match) is a value, not a list of one
      else if (spec.column !== undefined && spec.where && rows.length === 1 && !spec.all && spec.first === undefined) value = value[0];
      return { found: rows.length > 0, value, count: rows.length };
    }
    if (spec.label !== undefined) {
      const hit = byLabel(spec.label, scope);
      return hit ? { found: true, value: hit.value, via: hit.via } : { found: false, value: null };
    }
    if (spec.field !== undefined) {
      const r = resolveNow(typeof spec.field === "string" && !/^(@|css=|ref=|xpath=|label=|name=|id=)/.test(spec.field) ? { label: spec.field } : spec.field, { allowHidden: true });
      if (!r.ok) return { found: false, value: null, error: r.message };
      const el = element(r.ref);
      return { found: true, value: spec.attr === "checked" ? Boolean(el.checked) : fieldValue(el) };
    }
    if (spec.links) {
      const root = scope || document;
      const out = [];
      for (const a of root.querySelectorAll("a[href]")) {
        if (!shown(a)) continue;
        out.push({ text: cut(nameOf(a), 200), href: valueOf(a, "href") });
        if (spec.limit && out.length >= spec.limit) break;
      }
      return { found: out.length > 0, value: out, count: out.length };
    }
    if (spec.regex !== undefined && spec.css === undefined && spec.text === undefined && spec.xpath === undefined && spec.ref === undefined) {
      const text = blockText(scope);
      return regexOn(text, spec);
    }
    // element queries
    let list;
    try {
      if (spec.css !== undefined) list = scope ? [...scope.querySelectorAll(spec.css)] : deepQuery(spec.css);
      else if (spec.xpath !== undefined) list = xpathAll(spec.xpath, scope);
      else {
        const t = {};
        for (const k of ["ref", "text", "role", "name", "label", "placeholder", "testid", "id", "exact", "nth"]) if (spec[k] !== undefined) t[k] = spec[k];
        if (!Object.keys(t).length) return { found: false, value: null, error: "unknown extraction query: " + JSON.stringify(spec).slice(0, 120) };
        list = t.ref !== undefined ? [element(t.ref)].filter(Boolean) : candidatesFor(t, scope).list;
      }
    } catch (e) {
      return { found: false, value: null, error: String(e.message || e) };
    }
    if (!spec.include_hidden) {
      const vis = list.filter((el) => visible(el));
      // the element is in the page but not shown: say exactly that (it is not the same as "does not exist")
      if (!vis.length && list.length && !spec.count && !spec.exists) return { found: false, value: null, count: 0, hidden: list.length, reason: "not_visible", error: `${list.length === 1 ? "the element exists but is hidden" : list.length + " matching elements exist but all are hidden"}: no visible content (include_hidden:true reads it anyway)` };
      list = vis;
    }
    if (spec.count) return { found: true, value: list.length, count: list.length };
    if (spec.exists) return { found: true, value: list.length > 0, count: list.length };
    if (!list.length) return { found: false, value: null, count: 0 };
    const pick = (el) => {
      if (spec.fields) {
        const o = {};
        for (const [k, f] of Object.entries(spec.fields)) {
          const fs = typeof f === "string" ? (f === "text" || f[0] === "@" || f === "href" ? { attr: f } : { css: f }) : f;
          const target = fs.css ? el.querySelector(fs.css) : el;
          let v = target ? valueOf(target, fs.attr) : null;
          if (v !== null && fs.regex) v = regexOn(String(v), fs).value;
          o[k] = v;
        }
        return o;
      }
      let v = valueOf(el, spec.attr);
      if (v !== null && spec.regex !== undefined) v = regexOn(String(v), spec).value;
      return v;
    };
    if (spec.all) {
      const vals = list.slice(0, spec.limit || 1000).map(pick).filter((v) => v !== null && v !== "");
      return { found: vals.length > 0, value: vals, count: list.length };
    }
    const el = spec.nth !== undefined && spec.css !== undefined ? list[spec.nth] : list[0];
    if (!el) return { found: false, value: null, count: list.length };
    const value = pick(el);
    return { found: value !== null && value !== "", value, count: list.length };
  }
  function regexOn(text, spec) {
    let re;
    try {
      re = new RegExp(spec.regex, (spec.flags || "i").replace("g", "") + (spec.all ? "g" : ""));
    } catch (e) {
      return { found: false, value: null, error: "invalid regex: " + e.message };
    }
    const g = spec.group === undefined ? null : spec.group;
    const take = (m) => (g !== null ? m[g] : m.length > 1 ? m[1] : m[0]);
    if (spec.all) {
      const vals = [...text.matchAll(re)].map(take).filter((v) => v !== undefined);
      return { found: vals.length > 0, value: vals, count: vals.length };
    }
    const m = re.exec(text);
    return m && take(m) !== undefined ? { found: true, value: norm(take(m)) } : { found: false, value: null };
  }
  function extract(spec) {
    beginPass();
    const out = {};
    if (spec && (spec.css !== undefined || spec.table !== undefined || spec.regex !== undefined || spec.label !== undefined) && typeof spec.css !== "object") {
      try {
        out.value = extractOne(spec);
      } catch (e) {
        out.value = { found: false, value: null, error: String(e.message || e) };
      }
      return out;
    }
    for (const [key, one] of Object.entries(spec || {})) {
      try {
        out[key] = extractOne(one);
      } catch (e) {
        out[key] = { found: false, value: null, error: String(e.message || e) };
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ page-level signals
  const ACCEPT = /^(accept|accept all|accept all cookies|allow|allow all|allow all cookies|agree|i agree|agree and continue|ok|okay|got it|i understand|understood|yes|yes, i agree|continue|consent|alle akzeptieren|akzeptieren|tout accepter|accepter|aceptar|aceptar todo|accetta|accetta tutti|אישור|מאשר|מאשרת|אני מסכים|מסכים|הבנתי|קבל הכל|אשר הכל|אישור הכל)\b/i;
  const REJECT = /(reject|decline|deny|refuse|disagree|do not accept|don't accept|necessary only|only necessary|essential only|only essential|use necessary|strictly necessary|no,? thanks|ablehnen|alle ablehnen|refuser|tout refuser|rechazar|rifiuta|דחה|דחייה|דחיית|סרב|לא מסכים|הכרחיות בלבד|רק הכרחיות|דחה הכל)/i;
  const CONSENT_TEXT = /\b(cookies?|consent|gdpr|privacy preferences|עוגיות|קובצי cookie)\b/i;

  function consent() {
    let box = null;
    const h = hints();
    for (const el of h.consent) {
      if (!visible(el)) continue;
      const text = plainText(el);
      if (text.length < 15 || text.length > 4000) continue;
      if (!CONSENT_TEXT.test(text + " " + (attr(el, "aria-label") || "") + " " + (attr(el, "class") || "") + " " + el.id)) continue;
      // keep the outermost matching box that still looks like a notice (not the whole page)
      if (!box || el.contains(box)) box = el;
      else if (!box.contains(el) && !box) box = el;
    }
    if (!box) {
      for (const o of overlays()) {
        const text = plainText(o.el);
        if (text.length >= 15 && text.length < 3000 && CONSENT_TEXT.test(text)) {
          box = o.el;
          break;
        }
      }
    }
    if (!box) {
      // dialog-like element next to (not inside) a full-page backdrop
      for (const el of h.dialogs) {
        if (!visible(el)) continue;
        const text = plainText(el);
        if (text.length >= 15 && text.length < 3000 && CONSENT_TEXT.test(text)) {
          box = el;
          break;
        }
      }
    }
    if (!box) return { present: false };
    const buttons = [];
    for (const el of interactiveList()) if (box.contains(el) && visible(el) && /^(button|link|clickable)$/.test(roleInfo(el).role)) buttons.push(el);
    let accept = null, reject = null;
    for (const b of buttons) {
      const n = nameOf(b);
      if (!reject && REJECT.test(n)) reject = b;
      else if (!accept && ACCEPT.test(n)) accept = b;
    }
    const cover = overlays().find((o) => o.el === box || o.el.contains(box) || box.contains(o.el) || (o.el.parentElement === box.parentElement && CONSENT_TEXT.test((attr(o.el, "class") || "") + " " + o.el.id))) || overlays().find((o) => !o.el.contains(box) && plainText(o.el).length < 5);
    // how much real content is readable besides the consent box? (measured inside <main> when the page has one)
    let region = document.querySelector("main,[role=main]");
    if (!region || !shown(region)) region = document.body;
    const outside = region ? plainText(region).length - (region.contains(box) ? plainText(box).length : 0) : 0;
    const blocking = Boolean(cover) || registry.modal.has(box) || lower(attr(box, "aria-modal")) === "true" || outside < 80;
    return {
      present: true,
      blocking,
      wall: outside < 80,
      name: cut(norm(attr(box, "aria-label")) || plainText(box), 80),
      accept: accept ? ref(accept) : null,
      reject: reject ? ref(reject) : null,
      acceptName: accept ? cut(nameOf(accept), 60) : null,
      rejectName: reject ? cut(nameOf(reject), 60) : null,
      buttons: buttons.slice(0, 8).map((b) => ({ ref: ref(b), name: cut(nameOf(b), 60) })),
    };
  }

  const BLOCK_PHRASES = /(verify (that )?you are (a )?human|are you a robot|i am not a robot|i'm not a robot|unusual traffic|automated (queries|requests|access)|access (to this page has been )?denied|you have been blocked|request (was )?blocked|checking your browser|just a moment\.\.\.|attention required|pardon our interruption|please enable (javascript and )?cookies|bot detection|security check|ddos protection|please complete the (security check|captcha)|press (and|&) hold|too many requests|rate limit(ed)? exceeded|complete the captcha|prove you(’|')?re (not a robot|human)|אימות שאינך רובוט|הגישה נחסמה|נחסמת)/i;
  const ERROR_TITLE = /^\s*(error\b|oops|uh[- ]?oh|sorry|page not found|not found|404\b|403\b|500\b|502\b|503\b|504\b|forbidden|bad gateway|gateway time-?out|internal server error|something went wrong|an error (has )?occurred|we can(’|')?t find|we couldn(’|')?t find|this page (isn(’|')?t|is not) available|this page (doesn(’|')?t|does not) exist|page (does not|doesn(’|')?t) exist|no longer available|הדף לא נמצא|שגיאה|אירעה שגיאה|משהו השתבש)/i;
  const ERROR_BODY = /(^404(?:[.! ]|$)|\b(?:error|http|status) 404\b|page not found|not found|internal server error|500 error|something went wrong|an (unexpected )?error (has )?occurred|bad gateway|application error|הדף לא נמצא|אירעה שגיאה|משהו השתבש)/i;
  // An HTTP 200 page may replace the requested action with a service outage.
  // A mention in a receipt, a planned window or a troubleshooting page is not an outage.
  const OUTAGE_CUE = /\b(?:maintenance|unavailable|not available|isn['’]t available|offline|(?:temporarily|is) down|outage|temporarily suspended)\b|תחזוקה|(?:אינ[הוםן]|לא) (?:זמינ(?:ה|ים|ות)|זמין)|מושבת/i;
  const BACK_SOON_TITLE = /^(?:we(?:['’]ll| will) be (?:right back|back (?:soon|shortly))|נ(?:שוב|חזור) בקרוב)[!….\s]*$/i;
  const OUTAGE_HELP = /^(?:how|what|why|when|where|troubleshoot\w*|understanding|about|guide|help|faq)\b|\b(?:guide|explained|causes|troubleshoot\w*|tips|history|faq|tutorial|manual|plans?|schedule|resolved)\b|\?|^(?:מדריך|למה|מדוע|מה |איך |כיצד|שאלות|עזרה|היסטורי)|פתרון בעיות/i;
  const OUTAGE_LATER = /\b(?:will (?:be(?! back\b)|undergo|perform)|upcoming|tomorrow|tonight|next (?:week|month)|scheduled for|starts? (?:at|on))\b|מחר|הלילה|בשבוע הבא|תתקיי[םמ]|תהיה|יהיה|מתוכננ[תים]* ל/i;
  const OUTAGE_RETURN = /\b(?:until|(?:be|we['’]re) back|will (?:return|resume|be (?:restored|available)))\b|עד מחר|נשוב|נחזור|יחזור לפעול|תחזור לפעול/i;
  const OUTAGE_PAST = /\b(?:was (?:temporarily )?(?:unavailable|offline)|has ended|back online|all systems operational)\b|הסתיימ[וה]|חזר[הו]? לפעול/i;
  const OUTAGE_RECEIPT = /\b(?:order|payment|request|booking|application|submission)(?: #[\w-]+)? (?:has been |was )?(?:successfully )?(?:received|confirmed|placed|processed|accepted|completed|submitted)\b|(?:ההזמנה|התשלום|הבקשה|הטופס) (?:התקבל|אושר|הושל[םמ]|בוצע|נשלח)/i;
  const OUTAGE_NOW = /\b(?:(?:down|closed|offline) for|under(?:going)?|performing|carrying out|doing) (?:scheduled |routine |planned |site |system ){0,3}maintenance\b|\bmaintenance (?:is )?(?:in progress|underway|ongoing)\b|\b(?:service|site|website|server|system|page|platform|app|checkout|payments?|orders?|order processing|ordering|booking|submissions?|registration|feature|action|operation|function|requests?) (?:(?:is|are) )?(?:(?:temporarily|currently|presently|now) )?(?:unavailable|not available|isn['’]t available|offline|down|suspended)\b/i;
  const OUTAGE_NOW_HE = /(?:האתר|השירות|המערכת|העמוד|הפעולה|השירותים|התשלום|ההזמנות|ההזמנה|הרישום|ההרשמה) (?:(?:כרגע|כעת|זמנית) )?(?:(?:אינ[הוםן]|לא) (?:זמין|זמינ(?:ה|ים|ות))|מושבת|בתחזוקה|בעבודות תחזוקה)|(?:מבצע[יםות]*|מתבצע[ות]*|בעיצומ[הן] של) (?:כעת |כרגע )?(?:עבודות )?תחזוקה/;
  const OUTAGE_WALL = /^(?:(?:(?:site|system|routine|scheduled|planned) )?maintenance(?: mode| break| window)?|unavailable|not available|(?:עבודות |מצב )?תחזוקה|(?:אינ[וה]|לא) זמין(?: כעת| כרגע| זמנית)?)[.!…\s]*$/i;
  const OUTAGE_SHORT = /^(?:(?:sorry|oops|unfortunately)[,!.:\s]+)?(?:we(?:['’]re| are) )?(?:temporarily|currently) (?:unavailable|not available|offline)(?=$|[,.!…:—]| (?:due|while|for|until|right now)\b)/i;
  const OUTAGE_RETRY = /\b(?:(?:try|check|come|visit) (?:us )?(?:again|back) (?:in |later|soon)|back (?:soon|shortly)|right back)\b|נס[הוי] שוב|נ(?:שוב|חזור) (?:בקרוב|בעוד|בהקדם)/i;
  function outageSignals(title, h1, text) {
    if (!OUTAGE_CUE.test(h1) && !OUTAGE_CUE.test(title) && !OUTAGE_CUE.test(text.slice(0, 2200)) && !BACK_SOON_TITLE.test(h1)) return null;
    const main = document.querySelector("main,[role=main]");
    const box = main && visible(main) ? main : document.body;
    const head = box && box.querySelector("h1,[role=heading],h2");
    const heading = head && visible(head) ? plainText(head) : h1;
    const area = box === main && main ? plainText(main) : text;
    const lead = area.slice(0, 600);
    if (OUTAGE_RECEIPT.test(lead)) return null;
    if (OUTAGE_HELP.test(heading || title) || (!heading && OUTAGE_HELP.test(lead))) return { outageInfo: true };
    const current = (s) => OUTAGE_NOW.test(s) || OUTAGE_NOW_HE.test(s) || OUTAGE_WALL.test(s) || OUTAGE_SHORT.test(s);
    // A date can describe when the service returns, even while it is down right now.
    const returnTime = OUTAGE_RETURN.test(lead) && (current(heading) || current(lead));
    if (!returnTime && (OUTAGE_LATER.test(lead) || OUTAGE_PAST.test(lead))) return { outageInfo: true };
    if (current(heading)) return { outage: cut(heading, 140) };
    if (area.length > 1200) return null;
    const retry = OUTAGE_RETRY.test(lead) && OUTAGE_CUE.test(lead);
    // "Come back soon" after signing out isn't a request to retry the action.
    const retryLater = BACK_SOON_TITLE.test(heading) && /\b(?:try again (?:in|later)|updating (?:our|the) (?:systems?|site|servers?)|making (?:some )?(?:updates|improvements)|working on (?:the |our )?(?:site|system))\b|נס[הוי] שוב|משדרגים את/i.test(lead);
    if (current(lead) || retry || retryLater) return { outage: cut(lead, 140) };
    if (!heading && current(title)) return { outage: cut(title, 140) };
    return null;
  }
  const LOGIN_PATH = /(^|[/_.-])(log[-_]?in|sign[-_]?in|auth|authenticate|sso|session\/new)([/_.?-]|$)/i;
  const LOGIN_ID = 'input[type="email"],input[autocomplete="username"],input[autocomplete="one-time-code"]';
  const LOGIN_HEADING = /^(?:(?:please )?(?:log[ -]?in|sign[ -]?in)(?:\b|$)|(?:התחברות|כניסה לחשבון|התחברו)(?:\s|$))/i;

  function loginFormVisible() {
    const password = hints().password.some((el) => visible(el));
    const path = LOGIN_PATH.test(window.location.pathname);
    if (password && path) return true;
    if (!password && !path) return false;
    const heading = LOGIN_HEADING.test(norm(document.title)) ||
      [...document.querySelectorAll('h1,[role="heading"],h2')].slice(0, 8)
        .some((el) => shown(el) && LOGIN_HEADING.test(plainText(el)));
    if (!heading) return false;
    // Some sign-in flows ask for an identifier before showing the password.
    return password || [...document.querySelectorAll(LOGIN_ID)]
      .some((el) => visible(el) && !isDisabled(el) && !el.readOnly);
  }

  // Returning the same URL after a POST still replaces the document. Keep
  // comparable map lines for short responses only, in this same DOM pass.
  function replyLines(body, text) {
    if (!body) return [];
    const main = body.querySelector("main,[role=main]");
    const root = main && visible(main) ? main : body;
    if ((root === body ? text : plainText(root)).length > 900) return [];
    const ctx = makeCtx({ mode: "full", links: "none", maxChars: 1400, nameMax: 160, valueMax: 200, maxOptions: 15, maxTableRows: 10 });
    walk(root, ctx);
    if (ctx.truncated) return [];
    return ctx.lines.filter(l => !/^\s*(?:@\d+ |\[\/?[\w-]+(?: ".*")?\]$|\|)/.test(l));
  }

  function pageSignals(options) {
    beginPass();
    pass.workflow = Boolean(options && options.workflow);
    const body = document.body;
    const text = body ? plainText(body) : "";
    const title = norm(document.title);
    const h1el = document.querySelector("h1");
    const h1 = h1el && shown(h1el) ? plainText(h1el) : "";
    const captcha = [];
    const hh = hints();
    for (const el of hh.captcha) {
      const t = tagOf(el);
      if (t !== "script" && t !== "iframe" && !shown(el)) continue;
      captcha.push(brief(el).slice(0, 60));
      if (captcha.length >= 4) break;
    }
    const blockPhrase = BLOCK_PHRASES.exec(title + "\n" + text.slice(0, 3000));
    const pw = hh.password.filter((el) => visible(el)).length;
    const inter = interactiveList().filter((el) => visible(el));
    const links = inter.filter((el) => roleInfo(el).role === "link").length;
    const errTitle = ERROR_TITLE.test(title) || ERROR_TITLE.test(h1);
    const errBody = text.length < 1500 && ERROR_BODY.exec(text);
    let noscriptNotice = "";
    for (const ns of document.querySelectorAll("noscript")) {
      const t = norm(ns.textContent.replace(/<[^>]+>/g, " "));
      if (/javascript/i.test(t) && /(enable|turn on|requires?|need)/i.test(t)) noscriptNotice = cut(t, 120);
    }
    return {
      title,
      h1,
      replyLines: options && options.reply ? replyLines(body, text) : undefined,
      workflow: pass.workflow ? workflowSignals() : undefined,
      // An initial load can have an unrelated background spinner. Only
      // treat work in progress as the page itself when there is no usable UI.
      busy: options?.checkLoading && !inter.length && text.length < 120 ? busy() : undefined,
      contentAudit: !HAS_LAYOUT ? contentAudit(text) : undefined,
      textLength: text.length,
      words: text ? text.split(" ").length : 0,
      interactive: inter.length,
      links,
      forms: document.forms.length,
      passwordFields: pw,
      loginForm: loginFormVisible(),
      loginPath: LOGIN_PATH.test(window.location.pathname),
      captcha,
      blockPhrase: blockPhrase ? blockPhrase[0] : "",
      errorTitle: errTitle ? cut(ERROR_TITLE.test(title) ? title : h1, 100) : "",
      ...outageSignals(title, h1, text),
      errorBody: errBody ? errBody[0] : "",
      // a short main heading that reports a failed outcome ("Payment declined", "This invitation has expired")
      outcomeHeading: (() => {
        // headings of help texts are not outcomes: "Why was my payment declined?", "Upload failed: common causes"
        const INFO = /^(?:how|why|what|when|where|which|troubleshoot\w*|about|fix\w*|understanding|guide|faq|help)\b|[:?]\s*\S|\b(?:causes|reasons|guide|faq|tips|explained|troubleshooting|codes|messages|list|errors|failures)\s*$/i;
        for (const t of [h1, title]) {
          if (!t || t.length > 90 || CONFIRMATION.test(t)) continue;
          const w = failureWords(t);
          if (!w.v1.length) continue;
          // how much is written around the heading: a result page says one or two sentences, an article more
          let box = null;
          if (h1el && t === h1) box = h1el.closest("main,article,[role=main],section") || h1el.parentElement;
          const around = box ? plainText(box) : text;
          return { text: cut(t, 100), words: [...new Set(w.v1)].slice(0, 4), around: around.length, sentences: around.split(/[.!?…](?:\s|$)/).filter((x) => x.trim().length > 12).length, info: INFO.test(t) };
        }
        return null;
      })(),
      frames: document.querySelectorAll("iframe,frame").length,
      noscriptNotice,
      scripts: document.scripts ? document.scripts.length : 0,
      media: document.querySelectorAll("img,svg,canvas,video,audio,iframe,object,embed,picture").length,
      emptyAppRoot: (() => {
        try {
          for (const root of document.querySelectorAll(APP_ROOTS)) if (!norm(root.textContent) && !root.querySelector("img,svg,canvas,video,input,button")) return true;
        } catch (e) {
          /* selector not supported */
        }
        return false;
      })(),
      consent: consent(),
      modal: overlays().some((o) => o.modal) || hh.dialogs.some((d) => lower(attr(d, "aria-modal")) === "true" && visible(d)),
      errors: errorSignals(),
    };
  }

  const APP_ROOTS = "#root,#app,#__next,#__nuxt,#svelte,#app-root,app-root,#main-app,[data-reactroot],#gatsby-focus-wrapper,#___gatsby,[ng-app],[data-server-rendered],#q-app,#ember-app,.ember-application";
  // Checked only for pages where the light engine refused an actual load.
  // A detached frame or a hidden ad should not explain a missing target.
  function skippedFrame() {
    beginPass();
    let kind = null;
    everyElement(el => {
      if (kind || NEVER[tagOf(el)]) return false;
      if (!/^(iframe|frame)$/.test(tagOf(el)) || !visible(el)) return true;
      if (el.hasAttribute("sandbox")) kind = "sandboxed";
      else if (el.hasAttribute("srcdoc")) kind = "srcdoc";
      else if (!el.contentDocument?.body) kind = "cross-origin";
      return !kind;
    });
    return kind;
  }

  function contentAudit(text) {
    if (text === undefined) {
      beginPass();
      text = document.body ? plainText(document.body) : "";
    }
    const emptyRoots = [];
    try {
      for (const el of document.querySelectorAll(APP_ROOTS)) {
        if (tagOf(el) === "body" || tagOf(el) === "html") continue;
        if (!el.firstElementChild && !norm(el.textContent) && !shadowOf(el)) emptyRoots.push(brief(el));
      }
    } catch (e) {
      /* selector support */
    }
    let jsRequiredNotice = "";
    const m = /(you need to enable javascript|please enable javascript|javascript is (required|disabled|not enabled)|requires javascript|enable javascript to (run|use|view))/i.exec(text);
    if (m && text.length < 600) jsRequiredNotice = m[0];
    const loadingOnly = text.length < 60 && /^(loading|please wait|just a sec|טוען|\.\.\.|…)/i.test(text) ? text : "";
    return { textLength: text.length, scripts: document.scripts.length, emptyRoots, jsRequiredNotice, loadingOnly };
  }

  function validationText(el) {
    const v = el && el.validity;
    if (!v) return "invalid value";
    const type = lower(attr(el, "type"));
    if (v.valueMissing) return type === "checkbox" ? "this box must be checked" : type === "radio" ? "one of these options must be selected" : tagOf(el) === "select" ? "an option must be selected" : "this field is required";
    if (v.typeMismatch) return type === "email" ? "not a valid e-mail address" : type === "url" ? "not a valid URL" : "wrong type of value";
    if (v.patternMismatch) return "value does not match the required format" + (attr(el, "title") ? " (" + cut(norm(attr(el, "title")), 80) + ")" : "");
    if (v.tooShort) return "value is shorter than the minimum length " + attr(el, "minlength");
    if (v.tooLong) return "value is longer than the maximum length " + attr(el, "maxlength");
    if (v.rangeUnderflow) return "value is below the minimum " + attr(el, "min");
    if (v.rangeOverflow) return "value is above the maximum " + attr(el, "max");
    if (v.stepMismatch) return "value is not a permitted step";
    if (v.badInput) return "not a valid value for this field";
    if (v.customError) return norm(el.validationMessage) || "rejected by the page's own validation";
    return "invalid value";
  }

  function metaRefresh() {
    const m = document.querySelector('meta[http-equiv="refresh" i]');
    if (!m) return null;
    const content = attr(m, "content") || "";
    const r = /^\s*(\d+(?:\.\d+)?)\s*(?:[;,]\s*(?:url\s*=\s*)?["']?([^"']+)["']?)?\s*$/i.exec(content);
    if (!r) return null;
    let url = null;
    if (r[2]) {
      try {
        url = new window.URL(r[2].trim(), document.baseURI).href;
      } catch (e) {
        url = null;
      }
    }
    return { seconds: Number(r[1]), url };
  }

  function hasText(text, exact) {
    beginPass();
    const hay = lower(blockText());
    const needle = lower(text);
    return exact ? hay.split("\n").some((l) => l === needle) : hay.includes(needle);
  }
  function sizes() {
    const html = document.documentElement ? document.documentElement.outerHTML : "";
    return { htmlChars: html.length, elements: document.getElementsByTagName("*").length };
  }
  function outerHTML() {
    return document.documentElement ? "<!DOCTYPE html>" + document.documentElement.outerHTML : "";
  }

  // A page can lose as many controls as it gains. Remember the actual visible
  // nodes before the click, and only consider controls related to the launcher.
  const SEARCH_HINT = /search|query|\bq\b|חיפוש|buscar|suche|recherche|بحث|検索|搜索/i;
  let launch = null;
  function launchCandidates(t, before = false) {
    const nodes = new Set();
    if (t.search) {
      for (const el of t.root.querySelectorAll("input,textarea")) {
        // Remember even fields with unrelated labels. Relabeling an existing
        // visible field is not evidence that a new editor opened.
        if (before) { nodes.add(el); continue; }
        const field = editor(el);
        if (field && (field.search || field.name === t.name || (field.suggest && t.root.activeElement === el))) nodes.add(el);
      }
    }
    for (const id of t.regions) {
      const region = t.root.getElementById(id);
      if (!region) continue;
      const selector = "input,textarea,select,button,a[href],[role],[contenteditable]";
      if (region.matches(selector)) nodes.add(region);
      for (const el of region.querySelectorAll(selector)) nodes.add(el);
    }
    return nodes;
  }
  function controlVisible(el) {
    if (!visible(el) || (!HAS_LAYOUT && collapsedBy(el))) return false;
    for (let n = el; n; n = parentOf(n)) {
      if (css(n, "opacity") === "0" || lower(attr(n, "aria-hidden")) === "true") return false;
    }
    return true;
  }
  function beginLaunch(id) {
    launch = null;
    const el = element(id);
    if (!el || !/^(button|link|clickable|tab|menuitem)$/.test(roleInfo(el).role) ||
        (el.form && /^(submit|image|reset)$/.test(el.type))) return false;
    const name = lower(nameOf(el));
    const search = SEARCH_HINT.test(name) || /\bfind\b/i.test(name);
    const regions = norm(attr(el, "aria-controls")).split(" ").filter(Boolean);
    if (!search && !regions.length) return false;
    const t = { id, name, root: el.getRootNode(), search, regions, visible: new WeakSet() };
    for (const node of launchCandidates(t, true)) if (controlVisible(node)) t.visible.add(node);
    launch = t;
    return true;
  }
  function openedControl(id, final = false) {
    const t = launch;
    if (!t || t.id !== id) return null;
    if (final) launch = null;
    else beginPass();
    // Observation must not scroll the page, move focus or send a test key.
    for (const el of launchCandidates(t)) {
      if (t.visible.has(el) || !el.isConnected || !roleInfo(el).interactive || !controlVisible(el) ||
          isDisabled(el) || el.readOnly || lower(attr(el, "aria-readonly")) === "true" ||
          css(el, "pointerEvents") === "none") continue;
      if (HAS_LAYOUT ? !hitPoint(el, false).ok : final && coverAnalysis(el).cover) continue;
      return ref(el);
    }
    return null;
  }

  // Track the actual editor for this one action. A normal ref may still identify a connected, empty
  // placeholder after the site has moved focus to an autocomplete. Keep other refs and actions unchanged.
  let typing = null;
  function typingValue(el) {
    return "value" in el ? String(el.value) : el.textContent;
  }
  function editor(el) {
    if (!el || !(tagOf(el) === "textarea" || (tagOf(el) === "input" && /^(text|search)$/.test(el.type)))) return null;
    if (/password|one-time-code|cc-|username/i.test(attr(el, "autocomplete") || "")) return null;
    const name = lower(nameOf(el));
    const hints = [el.id, el.name, name, attr(el, "placeholder")].join(" ");
    const search = el.type === "search" || attr(el, "role") === "searchbox" ||
      SEARCH_HINT.test(hints) || Boolean(el.closest('search,[role="search"]'));
    const suggest = attr(el, "role") === "combobox" || el.hasAttribute("aria-autocomplete") || /autocomplete|suggest/i.test(hints);
    return { id: el.id, key: el.name, name, search, suggest, form: el.form, parent: el.parentNode };
  }
  function beginTyping(id) {
    beginPass();
    const el = element(id);
    if (!el) return null;
    const root = el.getRootNode();
    const identity = editor(el);
    typing = { id, el, root, identity, replaced: false };
    // An unrelated field already on the screen must not be selected just because the target disappeared.
    if (identity) typing.existing = new WeakSet(root.querySelectorAll("input,textarea"));
    const before = typingValue(el);
    if (root.activeElement !== el && typeof el.focus === "function") el.focus();
    return { before, search: Boolean(identity && (identity.search || identity.suggest)) };
  }
  function typingTarget(id, finish = false) {
    const t = typing;
    if (!t || t.id !== id) return null;
    if (finish) typing = null;
    const el = t.el;
    const active = t.root.activeElement;
    const current = () => {
      const result = { ref: ref(t.el), value: typingValue(t.el), replaced: t.replaced };
      if (finish) result.state = state(result.ref);
      return result;
    };
    // No style walks, selector resolution or layout calls on the usual per-character path.
    if (!finish && active === el && el.isConnected && !el.hidden && el.type !== "hidden" && el.style.display !== "none") return current();

    beginPass();
    const live = el.isConnected && visible(el);
    const old = t.identity;
    const compatible = (other) => {
      if (!old || !other || other === el || !other.isConnected || other.getRootNode() !== t.root) return false;
      const next = editor(other);
      if (!next || isDisabled(other) || other.readOnly || !visible(other)) return false;
      const focused = active === other;
      if (!focused && (live || t.existing.has(other))) return false;
      if (old.form && next.form && old.form !== next.form && old.form.isConnected) return false;
      const same = (old.id && old.id === next.id) || (old.key && old.key === next.key) || (old.name && old.name === next.name);
      const nearby = old.parent === next.parent || (old.form && old.form === next.form);
      if (same && !live && (nearby || (old.id && old.id === next.id) || focused)) return true;
      if (focused && nearby && old.id && old.id === next.id && old.key && old.key === next.key) return true;
      if (live && t.existing.has(other) && !same && !nearby) return false;
      return (old.search || old.suggest) && (next.search || next.suggest) && (focused || nearby);
    };
    let next = compatible(active) ? active : null;
    if (!next && old && !live && (!active || active === el || tagOf(active) === "body")) {
      const matches = [...t.root.querySelectorAll("input,textarea")].filter(compatible);
      if (matches.length === 1) next = matches[0];
    }
    if (!next) {
      // A blur after the last keystroke is legitimate. Verification must still read a live field.
      if (live && (finish || active === el)) return current();
      return null;
    }
    if (!finish) {
      if (next !== active) next.focus();
      if (!next.isConnected || t.root.activeElement !== next) return null;
      next.setSelectionRange(next.value.length, next.value.length);
    }
    t.el = next;
    t.identity = editor(next);
    t.replaced = true;
    const fresh = !t.existing.has(next);
    t.existing.add(next);
    return { ...current(), switched: true, fresh };
  }

  // ------------------------------------------------------------------ in-page input helpers (used by the Chromium engine,
  // where pointer and key events come from the browser's own input pipeline and only the glue runs here)
  const helpers = {
    focus(id) {
      const el = element(id);
      if (!el || typeof el.focus !== "function") return false;
      // A focus handler may immediately blur or remove the field. Capture
      // the browser's own event before the handler runs, even in a shadow tree.
      const root = el.getRootNode();
      let received = false;
      const observe = event => {
        if (event.target === el && event.isTrusted && root.activeElement === el) received = true;
      };
      const listened = registry.listeners.get(root)?.has("focus");
      root.addEventListener("focus", observe, true);
      // This observer is not a page listener for cannotReact().
      if (!listened) registry.listeners.get(root)?.delete("focus");
      try {
        el.focus();
        return received || root.activeElement === el;
      } finally {
        root.removeEventListener("focus", observe, true);
      }
    },
    selectAll(id) {
      const el = element(id);
      if (!el) return false;
      if (typeof el.select === "function") {
        try {
          el.select();
          return true;
        } catch (e) {
          /* not selectable (e.g. type=email in some engines) */
        }
        try {
          el.setSelectionRange(0, String(el.value).length);
          return true;
        } catch (e) {
          return false;
        }
      }
      if (el.isContentEditable) {
        const range = el.ownerDocument.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        return true;
      }
      return false;
    },
    commit(id, before) {
      const el = element(id);
      if (!el || !("value" in el) || String(el.value) === String(before)) return false;
      el.dispatchEvent(new window.Event("change", { bubbles: true }));
      return true;
    },
    selectOptions(id, wanted) {
      const el = element(id);
      if (!el || tagOf(el) !== "select") return { performed: false, error: "not_a_select" };
      const options = [...el.options];
      const find = (w) => {
        if (typeof w === "number") return options[w] || null;
        const t = norm(w);
        return (
          options.find((o) => norm(o.label || o.textContent) === t) || options.find((o) => o.value === String(w)) ||
          options.find((o) => lower(o.label || o.textContent) === lower(t)) || options.find((o) => t !== "" && lower(o.label || o.textContent).includes(lower(t))) || null
        );
      };
      const list = Array.isArray(wanted) ? wanted : [wanted];
      const picked = [];
      const missing = [];
      for (const w of list) {
        const o = find(w);
        if (!o) missing.push(w);
        else if (o.disabled) missing.push(w + " (disabled)");
        else picked.push(o);
      }
      if (missing.length) return { performed: false, error: "option_not_found", missing, available: options.slice(0, 40).map((o) => norm(o.label || o.textContent)) };
      const before = options.filter((o) => o.selected).map((o) => o.value).join("\u0000");
      el.focus();
      if (el.multiple) for (const o of options) o.selected = picked.includes(o);
      else picked[0].selected = true;
      const changed = before !== options.filter((o) => o.selected).map((o) => o.value).join("\u0000");
      if (changed) {
        el.dispatchEvent(new window.Event("input", { bubbles: true, composed: true }));
        el.dispatchEvent(new window.Event("change", { bubbles: true }));
      }
      return { performed: true, changed, selected: options.filter((o) => o.selected).map((o) => norm(o.label || o.textContent)) };
    },
    scrollPage(args) {
      const a = args || {};
      const el = a.ref ? element(a.ref) : null;
      if (el) el.scrollIntoView({ block: "center", behavior: "instant" });
      else if (a.to === "top") window.scrollTo({ top: 0, behavior: "instant" });
      else if (a.to === "bottom") window.scrollTo({ top: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0), behavior: "instant" });
      else window.scrollBy({ left: Number(a.dx) || 0, top: a.dy === undefined ? 600 : Number(a.dy), behavior: "instant" });
      return true;
    },
    requestSubmit(id) {
      const el = element(id);
      if (!el) return { performed: false, error: "stale_reference" };
      const form = tagOf(el) === "form" ? el : el.form || el.closest("form");
      if (!form) return { performed: false, error: "no_form" };
      form.requestSubmit();
      return { performed: true };
    },
    clickFallback(id) {
      const el = element(id);
      if (!el) return false;
      el.click();
      return true;
    },
    point(id) {
      const el = element(id);
      if (!el) return null;
      const hp = hitPoint(el);
      return hp.ok ? { x: hp.x, y: hp.y } : null;
    },
  };

  // Only synchronous reads can share a style/name cache. Start a new
  // pass across every action, timer turn or subsequent caller observation.
  function samePass(read) {
    const hold = beginPass;
    beginPass = () => {};
    try {
      return read();
    } finally {
      beginPass = hold;
    }
  }

  function checkAction(id, action, options) {
    const chk = check(id, action, options);
    if (!chk.ok) return { check: chk };
    return samePass(() => ({
      check: chk, probe: probe(options?.probe), state: state(id), busy: busy(),
      launcher: Boolean(options?.launcher && beginLaunch(id)),
    }));
  }

  return {
    helpers, beginTyping, typingTarget, openedControl, clockInitialized, timerTick, captureChanges, finishChanges,
    persistenceFields, persistenceCollections: () => (beginPass(), persistenceCollections()), watchPersistence,
    observePage(options) {
      const signals = pageSignals();
      return samePass(() => ({
        signals, snap: snapshot(options), title: document.title,
        html: options?.includeHtml ? outerHTML() : undefined,
      }));
    },
    frameOwner,
    frameInit: (base) => {
      if (!refSeq) refSeq = base;
      return { blocked: window.location.protocol === "chrome-error:" };
    },
    frameValidation: (id) => {
      // In a no-script sandbox Chrome may suppress even our invalid-event
      // listener. Read the browser's own validation state without firing events.
      const target = element(id);
      const form = tagOf(target) === "form" ? target : target?.form;
      const field = document.activeElement;
      if (!form || field?.form !== form || !field.matches(":user-invalid")) return null;
      if (target !== form && !/^(submit|image)$/.test(target.type) && target !== field) return null;
      return { name: field.name || field.id, message: validationText(field), label: nameOf(field) };
    },
    helper: (name, ...args) => helpers[name](...args),
    snapshot, resolve, check, state, probe, extract, pageSignals, contentAudit, skippedFrame, metaRefresh, consent: () => (beginPass(), consent()),
    checkAction,
    resolveAction(target, match, action, options) {
      beginPass();
      pass.workflow = Boolean(options.probe?.workflow);
      const resolved = resolveNow(target, match);
      if (!resolved.ok) return { resolved };
      const pre = samePass(() => checkAction(resolved.ref, action, {
        ...options, launcher: options.launcher && !resolved.inFrame,
      }));
      return { resolved, pre };
    },
    probeAction(id, options) {
      const snap = probe(options);
      return samePass(() => ({ probe: snap, state: id == null ? null : state(id) }));
    },
    busy: () => (beginPass(), busy()),
    marksFor: (texts) => (beginPass(), marksFor(texts)),
    noticesFor: (texts) => (beginPass(), noticesFor(texts)),
    cannotReact: (id) => (beginPass(), cannotReact(id)),
    noticesIn: (nodes) => (beginPass(), noticesIn(nodes)),
    classifyTexts: (texts) =>
      (texts || []).map((t) => {
        const w = failureWords(String(t));
        return Object.assign(w, { states: w.v2.filter((x) => !RULE_WORD.test(x)).length, ask: CONFIRMATION.test(String(t)) });
      }),
    serializeForLayout: (id) => (beginPass(), serializeForLayout(id)),
    hasText, sizes, outerHTML, pageText: () => (beginPass(), blockText()),
    describe: (id) => (beginPass(), element(id) ? describe(element(id)) : null),
    cloudTargetInfo(target) {
      beginPass();
      const resolved = resolveNow(target, { strict: true });
      if (!resolved.ok) return resolved;
      return { ok: true, ...describeTarget(element(resolved.ref)), ...resolved };
    },
    cloudPressInfo(target) {
      beginPass();
      let resolved = null;
      if (target !== undefined && target !== null && target !== "") {
        resolved = resolveNow(target, { strict: true });
        if (!resolved.ok) return resolved;
      }
      const el = resolved ? element(resolved.ref) : document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return { ok: true, focused: false };
      const info = { ...describe(el), ...describeTarget(el) };
      const form = el.form || (tagOf(el) === "form" ? el : null);
      let submit = null;
      if (form) {
        const btn = form.querySelector("button:not([type=button]):not([type=reset]), input[type=submit], input[type=image], button[type=submit]");
        if (btn) submit = { ...describe(btn), ...describeTarget(btn) };
      }
      return { ok: true, focused: true, ...info, type: attr(el, "type") || "", submit };
    },
    rawValue: (id) => {
      const el = element(id);
      if (!el) return null;
      const tag = tagOf(el);
      if (tag === "input" || tag === "textarea" || tag === "select") return String(el.value);
      return el.isContentEditable ? el.textContent : null;
    },
    validationMessage: (el) => validationText(el),
    // host-side helpers (light engine only; these return live objects)
    element: (id) => element(id),
    nameOf: (el) => {
      try {
        return nameOf(el);
      } catch (e) {
        return "";
      }
    },
  };
}

module.exports = { install, source: "(" + install.toString() + ")" };
