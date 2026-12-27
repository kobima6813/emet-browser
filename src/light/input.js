"use strict";
/*
 * Trusted user input for the light engine.
 * Events are created through jsdom's own event constructors with isTrusted=true and dispatched through the normal
 * dispatch path, so activation behaviour (checkbox toggle, label forwarding, link navigation, form submission) is the
 * engine's, not something we imitate.
 */
const path = require("node:path");
const { typeText } = require("../typing");
const { jsdomRoot, eventsHelper, idl } = require("./patches");
const gen = (name) => require(path.join(jsdomRoot, "lib/generated/idl", name + ".js"));
const MouseEvent = gen("MouseEvent");
const PointerEvent = gen("PointerEvent");
const KeyboardEvent = gen("KeyboardEvent");
const InputEvent = gen("InputEvent");
const Event = gen("Event");

const fire = (type, target, iface, attrs) => eventsHelper.fireAnEvent(type, idl.implForWrapper(target) || target, iface, attrs);

const KEY_CODES = {
  Enter: ["Enter", 13], Tab: ["Tab", 9], Escape: ["Escape", 27], Backspace: ["Backspace", 8], Delete: ["Delete", 46],
  ArrowUp: ["ArrowUp", 38], ArrowDown: ["ArrowDown", 40], ArrowLeft: ["ArrowLeft", 37], ArrowRight: ["ArrowRight", 39],
  Home: ["Home", 36], End: ["End", 35], PageUp: ["PageUp", 33], PageDown: ["PageDown", 34], " ": ["Space", 32],
  Shift: ["ShiftLeft", 16], Control: ["ControlLeft", 17], Alt: ["AltLeft", 18], Meta: ["MetaLeft", 91],
};
const KEY_ALIASES = { Space: " ", Spacebar: " ", Esc: "Escape", Return: "Enter", Del: "Delete", Up: "ArrowUp", Down: "ArrowDown", Left: "ArrowLeft", Right: "ArrowRight", Ctrl: "Control", Cmd: "Meta", Command: "Meta", Option: "Alt" };

function keyInfo(key) {
  if (KEY_CODES[key]) return { key, code: KEY_CODES[key][0], keyCode: KEY_CODES[key][1], printable: key === " " };
  if (/^F\d{1,2}$/.test(key)) return { key, code: key, keyCode: 111 + Number(key.slice(1)), printable: false };
  const ch = key;
  let code = "";
  let keyCode = ch.toUpperCase().charCodeAt(0);
  if (/^[a-zA-Z]$/.test(ch)) code = "Key" + ch.toUpperCase();
  else if (/^[0-9]$/.test(ch)) code = "Digit" + ch;
  else keyCode = ch.charCodeAt(0);
  return { key: ch, code, keyCode, printable: [...ch].length === 1 };
}

function isTextInput(window, el) {
  if (!el) return false;
  if (el instanceof window.HTMLTextAreaElement) return true;
  if (el instanceof window.HTMLInputElement) {
    return !/^(checkbox|radio|button|submit|reset|image|file|hidden|range|color)$/i.test(el.type);
  }
  return false;
}
function isEditableHost(el) {
  return Boolean(el && el.isContentEditable);
}
function nativeValueSetter(window, el) {
  const proto = el instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : el instanceof window.HTMLSelectElement ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
  // The prototype setter, not the instance one: frameworks (React) shadow `value` on the node to detect
  // programmatic writes. Real typing does not go through that shadow, and neither do we.
  return Object.getOwnPropertyDescriptor(proto, "value").set;
}
function focusable(window, el) {
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    if (n.hasAttribute("disabled")) continue;
    if (
      n instanceof window.HTMLInputElement || n instanceof window.HTMLSelectElement || n instanceof window.HTMLTextAreaElement ||
      n instanceof window.HTMLButtonElement || (n instanceof window.HTMLAnchorElement && n.hasAttribute("href")) ||
      n.hasAttribute("tabindex") || n.isContentEditable || n.localName === "summary"
    ) return n;
  }
  return null;
}
function moveFocus(window, el) {
  const doc = window.document;
  const target = focusable(window, el);
  const active = doc.activeElement;
  if (target) {
    if (active !== target) target.focus();
  } else if (active && active !== doc.body && typeof active.blur === "function") {
    active.blur();
  }
  return target;
}

function mouseInit(window, extra) {
  return { bubbles: true, cancelable: true, composed: true, view: window, detail: 1, button: 0, buttons: 0, clientX: 1, clientY: 1, screenX: 1, screenY: 1, ...extra };
}
const pointerInit = (window, extra) => mouseInit(window, { pointerId: 1, pointerType: "mouse", isPrimary: true, width: 1, height: 1, ...extra });

function hover(window, el) {
  fire("pointerover", el, PointerEvent, pointerInit(window));
  fire("pointerenter", el, PointerEvent, pointerInit(window, { bubbles: false, cancelable: false }));
  fire("mouseover", el, MouseEvent, mouseInit(window));
  fire("mouseenter", el, MouseEvent, mouseInit(window, { bubbles: false, cancelable: false }));
  fire("pointermove", el, PointerEvent, pointerInit(window));
  fire("mousemove", el, MouseEvent, mouseInit(window));
}

function click(window, el, { button = 0, count = 1 } = {}) {
  hover(window, el);
  let clickNotCanceled = true;
  for (let i = 1; i <= count; i++) {
    const down = fire("pointerdown", el, PointerEvent, pointerInit(window, { button, buttons: 1, detail: i }));
    const mdown = down ? fire("mousedown", el, MouseEvent, mouseInit(window, { button, buttons: 1, detail: i })) : true;
    if (mdown && el.isConnected) moveFocus(window, el);
    if (!el.isConnected) return { clickDispatched: false, detached: true };
    fire("pointerup", el, PointerEvent, pointerInit(window, { button, detail: i }));
    fire("mouseup", el, MouseEvent, mouseInit(window, { button, detail: i }));
    if (!el.isConnected) return { clickDispatched: false, detached: true };
    if (button === 0) clickNotCanceled = fire("click", el, PointerEvent, pointerInit(window, { detail: i }));
    else if (button === 2) fire("contextmenu", el, MouseEvent, mouseInit(window, { button: 2 }));
    else fire("auxclick", el, MouseEvent, mouseInit(window, { button }));
  }
  if (count === 2 && el.isConnected) fire("dblclick", el, MouseEvent, mouseInit(window, { detail: 2 }));
  return { clickDispatched: true, defaultPrevented: !clickNotCanceled };
}

function keyEvent(window, type, target, info, mods) {
  return fire(type, target, KeyboardEvent, {
    bubbles: true, cancelable: true, composed: true, view: window,
    key: info.key, code: info.code, keyCode: info.keyCode, which: info.keyCode,
    charCode: type === "keypress" ? info.key.charCodeAt(0) : 0,
    ctrlKey: mods.Control, shiftKey: mods.Shift, altKey: mods.Alt, metaKey: mods.Meta,
  });
}

function insertText(window, el, text, inputType = "insertText") {
  if (isTextInput(window, el)) {
    if (el.readOnly || el.disabled) return false;
    const ok = fire("beforeinput", el, InputEvent, { bubbles: true, cancelable: true, composed: true, inputType, data: text });
    if (!ok) return false;
    const cur = el.value;
    let next = cur + text;
    const max = el.maxLength;
    if (typeof max === "number" && max >= 0 && next.length > max) next = next.slice(0, max);
    if (next === cur) return false;
    nativeValueSetter(window, el).call(el, next);
    fire("input", el, InputEvent, { bubbles: true, cancelable: false, composed: true, inputType, data: text });
    return true;
  }
  if (isEditableHost(el)) {
    const ok = fire("beforeinput", el, InputEvent, { bubbles: true, cancelable: true, composed: true, inputType, data: text });
    if (!ok) return false;
    el.appendChild(window.document.createTextNode(text));
    fire("input", el, InputEvent, { bubbles: true, cancelable: false, composed: true, inputType, data: text });
    return true;
  }
  return false;
}

function deleteBackward(window, el, all) {
  if (isTextInput(window, el)) {
    if (el.readOnly || el.disabled || el.value === "") return false;
    const inputType = "deleteContentBackward";
    if (!fire("beforeinput", el, InputEvent, { bubbles: true, cancelable: true, composed: true, inputType })) return false;
    nativeValueSetter(window, el).call(el, all ? "" : el.value.slice(0, -1));
    fire("input", el, InputEvent, { bubbles: true, cancelable: false, composed: true, inputType });
    return true;
  }
  if (isEditableHost(el)) {
    if (el.textContent === "") return false;
    if (!fire("beforeinput", el, InputEvent, { bubbles: true, cancelable: true, composed: true, inputType: "deleteContentBackward" })) return false;
    el.textContent = all ? "" : el.textContent.slice(0, -1);
    fire("input", el, InputEvent, { bubbles: true, cancelable: false, composed: true, inputType: "deleteContentBackward" });
    return true;
  }
  return false;
}

// Do not dispatch change twice when a committed fill is followed by Enter.
const committed = new WeakMap();
function commitField(el) {
  committed.set(el, el.value);
  fire("change", el, Event, { bubbles: true, cancelable: false });
}

function typeInPage(page, id, args) {
  const { window, api } = page;
  const writeBefore = page.engine.lastWriteSeq;
  const mods = { Control: false, Shift: false, Alt: false, Meta: false };
  return typeText(id, args, {
    begin: api.beginTyping,
    async current(ref, mounting) {
      if (page.pendingNav || page.disposed) return null;
      // Search widgets can load on focus or on the first keystroke. Allow a short scheduled mount
      // (e.g. requestAnimationFrame) in virtual time. No wait per character or on ordinary forms.
      const due = mounting ? page.scheduler.nextRelevantDue() : null;
      if (mounting && ((due !== null && due - page.scheduler.now() <= 32) || page.netPending())) {
        await page.engine.settle({ budgetMs: 32, timeoutMs: 100 });
      } else if (page.scheduler.timers.size) page.scheduler.runDue(10);
      return page.pendingNav ? null : api.typingTarget(ref);
    },
    async canFinish() {
      if (page.engine.lastWriteSeq !== writeBefore || page.pendingNav) return false;
      const settled = await page.engine.settle({ budgetMs: 32, timeoutMs: 100 });
      return settled.settled && page.engine.lastWriteSeq === writeBefore && !page.pendingNav && page.scheduler.nextRelevantDue() === null;
    },
    erase: (ref) => deleteBackward(window, api.element(ref), true),
    write(ref, key, data, paste) {
      let el = api.element(ref);
      if (paste) return insertText(window, el, data, "insertFromPaste");
      const info = keyInfo(key);
      const down = keyEvent(window, "keydown", el, info, mods);
      // Focus can move within a keydown handler, before the browser inserts the printable character.
      if (down && (!el.isConnected || el.getRootNode().activeElement !== el)) {
        const target = api.typingTarget(id);
        if (!target) return;
        el = api.element(target.ref);
      }
      if (down && keyEvent(window, "keypress", el, info, mods) && el.isConnected && el.getRootNode().activeElement === el) {
        insertText(window, el, data);
      }
      keyEvent(window, "keyup", el.isConnected ? el : window.document.body, info, mods);
    },
    commit(ref) {
      const el = api.element(ref);
      if (isTextInput(window, el)) commitField(el);
    },
  });
}

function implicitSubmit(window, el) {
  const form = el.form;
  if (!form) return false;
  const submitter = [...form.elements].find((c) => !c.disabled && ((c instanceof window.HTMLButtonElement && c.type === "submit") || (c instanceof window.HTMLInputElement && (c.type === "submit" || c.type === "image"))));
  if (submitter) {
    fire("click", submitter, PointerEvent, pointerInit(window, { detail: 0 }));
    return true;
  }
  const fields = [...form.elements].filter((c) => isTextInput(window, c));
  if (fields.length <= 1) {
    form.requestSubmit();
    return true;
  }
  return false;
}

function tabbables(window) {
  const doc = window.document;
  const all = [...doc.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex], [contenteditable=""], [contenteditable="true"]')];
  return all.filter((el) => !el.disabled && el.getAttribute("tabindex") !== "-1" && !(el instanceof window.HTMLInputElement && el.type === "hidden"));
}

function press(window, registry, combo) {
  const doc = window.document;
  const parts = String(combo).length === 1 ? [String(combo)] : String(combo).split("+").map((p) => (p === "" ? "+" : KEY_ALIASES[p] || p));
  const key = parts.pop();
  const mods = { Control: false, Shift: false, Alt: false, Meta: false };
  for (const m of parts) if (m in mods) mods[m] = true;
  const target = doc.activeElement && doc.activeElement !== doc.documentElement ? doc.activeElement : doc.body;
  const info = keyInfo(key);
  for (const m of Object.keys(mods)) if (mods[m]) keyEvent(window, "keydown", target, keyInfo(m), mods);
  const down = keyEvent(window, "keydown", target, info, mods);
  let acted = "none";
  const plain = !mods.Control && !mods.Alt && !mods.Meta;
  if (down && target.isConnected) {
    const pressOk = info.printable || key === "Enter" ? keyEvent(window, "keypress", target, info, mods) : true;
    if (pressOk && plain) {
      if (key === "Enter") {
        if (target instanceof window.HTMLTextAreaElement || (isEditableHost(target) && !isTextInput(window, target))) {
          insertText(window, target, "\n", "insertLineBreak");
          acted = "newline";
        } else if (isTextInput(window, target)) {
          const v = target.value;
          if (committed.get(target) !== v) commitField(target);
          acted = implicitSubmit(window, target) ? "implicit-submit" : "none";
        } else if (target !== doc.body && (target instanceof window.HTMLButtonElement || target instanceof window.HTMLAnchorElement || target.localName === "summary" || /^(button|link|menuitem|tab|option|checkbox|switch|radio)$/.test(target.getAttribute("role") || "") || (target instanceof window.HTMLInputElement && /^(submit|button|reset|image)$/.test(target.type)))) {
          fire("click", target, PointerEvent, pointerInit(window, { detail: 0 }));
          acted = "click";
        }
      } else if (key === " ") {
        if (isTextInput(window, target) || isEditableHost(target)) {
          insertText(window, target, " ");
          acted = "text";
        } else if (target !== doc.body && (target instanceof window.HTMLButtonElement || target.localName === "summary" || (target instanceof window.HTMLInputElement && /^(checkbox|radio|submit|button|reset)$/.test(target.type)) || /^(button|checkbox|switch|radio|tab|menuitem)$/.test(target.getAttribute("role") || ""))) {
          fire("click", target, PointerEvent, pointerInit(window, { detail: 0 }));
          acted = "click";
        }
      } else if (key === "Backspace" || key === "Delete") {
        if (deleteBackward(window, target, false)) acted = "delete";
      } else if (key === "Tab") {
        const list = tabbables(window);
        if (list.length) {
          const i = list.indexOf(target);
          const next = mods.Shift ? list[(i - 1 + list.length) % list.length] : list[(i + 1) % list.length];
          if (next) {
            next.focus();
            acted = "focus-move";
          }
        }
      } else if (key === "Escape") {
        const modal = registry && registry.modal ? [...registry.modal].filter((d) => d.isConnected && d.hasAttribute("open")).pop() : null;
        if (modal) {
          const proceed = modal.dispatchEvent(new window.Event("cancel", { cancelable: true }));
          if (proceed) modal.close();
          acted = "dialog-cancel";
        }
      } else if (info.printable && (isTextInput(window, target) || isEditableHost(target))) {
        insertText(window, target, key);
        acted = "text";
      }
    }
  }
  const upTarget = target.isConnected ? target : doc.body;
  keyEvent(window, "keyup", upTarget, info, mods);
  for (const m of Object.keys(mods)) if (mods[m]) keyEvent(window, "keyup", upTarget, keyInfo(m), mods);
  return { acted, defaultPrevented: !down };
}

function selectOptions(window, el, wanted) {
  const options = [...el.options];
  const norm = (s) => String(s).replace(/\s+/g, " ").trim();
  const find = (w) => {
    if (typeof w === "number") return options[w] || null;
    const s = norm(w);
    return (
      options.find((o) => norm(o.label || o.textContent) === s) ||
      options.find((o) => o.value === String(w)) ||
      options.find((o) => norm(o.label || o.textContent).toLowerCase() === s.toLowerCase()) ||
      options.find((o) => s !== "" && norm(o.label || o.textContent).toLowerCase().includes(s.toLowerCase())) ||
      null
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
  const before = options.filter((o) => o.selected).map((o) => o.value);
  moveFocus(window, el);
  if (el.multiple) for (const o of options) o.selected = picked.includes(o);
  else picked[0].selected = true;
  const after = options.filter((o) => o.selected).map((o) => o.value);
  const changed = before.join("\u0000") !== after.join("\u0000");
  if (changed) {
    fire("input", el, Event, { bubbles: true, composed: true });
    fire("change", el, Event, { bubbles: true });
  }
  return { performed: true, changed, selected: options.filter((o) => o.selected).map((o) => norm(o.label || o.textContent)) };
}

function perform(window, registry, kind, el, args) {
  switch (kind) {
    case "click":
      return { performed: true, ...click(window, el, { button: args.button === "right" ? 2 : args.button === "middle" ? 1 : 0, count: args.count || 1 }) };
    case "hover":
      hover(window, el);
      return { performed: true };
    case "focus":
      el.focus();
      return { performed: true, focused: window.document.activeElement === el };
    case "blur":
      if (typeof el.blur === "function") el.blur();
      return { performed: true };
    case "clear":
      return { performed: true, changed: deleteBackward(window, el, true) };
    case "select":
      return selectOptions(window, el, args.values);
    case "press":
      if (el && window.document.activeElement !== el && typeof el.focus === "function") el.focus();
      return { performed: true, ...press(window, registry, args.key) };
    case "scroll": {
      if (el) {
        el.scrollIntoView();
        window.scrollTo(0, window.scrollY + 400);
      } else if (args.to === "top") window.scrollTo(0, 0);
      else if (args.to === "bottom") window.scrollTo(0, window.scrollY + 100000);
      else window.scrollBy(Number(args.dx) || 0, args.dy === undefined ? 600 : Number(args.dy));
      return { performed: true };
    }
    case "submit": {
      const form = el instanceof window.HTMLFormElement ? el : el.form || el.closest("form");
      if (!form) return { performed: false, error: "no_form" };
      form.requestSubmit();
      return { performed: true };
    }
    default:
      return { performed: false, error: "unsupported_action", detail: kind };
  }
}

module.exports = { perform, typeInPage };
