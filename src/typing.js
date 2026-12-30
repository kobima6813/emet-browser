"use strict";

// The engines supply their own trusted input primitives. Keep one cursor over the requested text even when
// the page swaps editors. Never start the step again, re-press keys, or submit anything to recover focus.
async function typeText(ref, args, input) {
  const start = await input.begin(ref);
  if (!start) return { performed: false, error: "stale_reference" };
  const before = start.before;
  const result = { performed: true, typing: true, search: start.search, before };
  let field = await input.current(ref, start.search);
  if (field && field.switched && field.value && field.value !== before) return { ...result, interrupted: true };
  if (args.clear && field && field.value) {
    await input.erase(field.ref);
    field = await input.current(ref);
  }

  const text = String(args.text);
  const chars = [...text];
  const paste = chars.length > 120 || /[\r\n]/.test(text);
  let prefix = args.clear ? "" : before;
  let first = true;
  let accepted = true;
  for (const key of paste ? [text] : chars) {
    if (!field) return { ...result, interrupted: true };
    // A freshly mounted search box may get focus before it receives the previous box's text. Include
    // only the missing prefix with the *next* keystroke. Never retype into an editor that rejected input.
    let data = key;
    if (field.switched) {
      if (!accepted || !prefix.startsWith(field.value)) return { ...result, interrupted: true };
      data = prefix.slice(field.value.length) + key;
    }
    await input.write(field.ref, key, data, paste);
    prefix += key;
    field = await input.current(ref, first && start.search);
    if (field && !field.switched && field.value !== prefix) accepted = false;
    first = false;
  }
  // A one-character query or paste may have no next key. Deliver its text once to a *new* empty
  // editor only if the original event did not start a write or navigation. Never loop on another swap.
  if (field && field.switched && field.fresh && !field.value && text && accepted && await input.canFinish()) {
    const live = await input.current(ref);
    if (live && live.ref === field.ref && !live.value) {
      await input.write(live.ref, "", prefix, true);
      field = await input.current(ref);
    } else field = live;
  }
  if (field && args.commit !== false && field.value !== before && (!field.replaced || field.value === prefix)) await input.commit(field.ref, before);
  return { ...result, after: field && field.value, lostFocus: !field };
}

module.exports = { typeText };
