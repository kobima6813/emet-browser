"use strict";

// Track only forward actions. Revisiting a checkout panel through "Edit shipping"
// is intentional, as is a reset that follows a new receipt for the submission.
const BACK = /^(?:(?:go |take me )?(?:back|previous|prev|return|restart|reset|start (?:again|over)|edit|change|cancel|undo|try again|go to step|step \d+)\b|חזור|חזרה|הקודם|אחורה|ערוך|עריכה|שנה|שינוי|בטל|ביטול|איפוס|אפס|התחל מחדש|שלב \d+)|(?:\band|&)\s+(?:add|create|start)\s+(?:another|new)\b/i;
const ADVANCE = /^(?:next|continue|proceed|review|checkout|go to (?:the )?next|move on|advance)\b|^(?:הבא|המשך|המשיכו|לשלב הבא|מעבר לשלב|סקירה|הבא בתור)(?![א-ת])/i;
const COMMIT = /^(?:finish|done|submit|confirm|complete|send|save|pay|place|buy|book|order|purchase|register|apply|create|finali[sz]e|accept|approve)\b|^(?:סיים|סיום|שלח|שליחה|אישור|אשר|תשלום|שלם|בצע|שמור|הרשם|הירשם|השלם|הגש|הגשה)(?![א-ת])/i;

class WorkflowTracker {
  constructor() { this.reset(); }
  reset() { this.trail = []; }

  transition(before, after, control, action) {
    const enter = action.action === "press" && /^Enter$/i.test(action.key);
    const focusedButton = !control && before && /^(?:button|a):/.test(before.focus);
    const space = action.action === "press" && /^(?: |Space)$/i.test(action.key) && (focusedButton || control?.role === "button");
    if (!enter && !space && !["click", "dblclick", "submit"].includes(action.action)) return null;
    const a = before && before.workflow;
    const b = after && after.workflow;
    if (!a || !b || a.origin !== b.origin) {
      this.reset();
      return null;
    }
    // A field's accessible name can be the preceding "Step 3" heading.
    // Pressing Enter in it is a submit, not a click on the progress bar.
    const caption = focusedButton ? before.focusName : control && (control.name || control.text);
    const name = action.action === "submit" || (enter && control && control.role !== "button" && control.role !== "link") ? "" :
      String(caption || "").replace(/^[\s←→‹›«»<>]+/, "");
    if (BACK.test(name) || (control && (control.role === "tab" || control.reset)) || (b.receipt && b.receipt !== a.receipt)) {
      this.reset();
      return null;
    }
    const advance = ADVANCE.test(name);
    const commit = COMMIT.test(name) || enter || action.action === "submit";
    const implicit = control && control.role === "button" && !control.disclosure && (a.fields || b.fields);
    const moved = a.key && b.key && a.key !== b.key;
    const numbered = a.step !== null && b.step !== null && (!a.total || !b.total || a.total === b.total);
    // A drop in an explicit step indicator is sufficient, including when the
    // session started on the last step or a POST navigated to a fresh document.
    if (numbered && b.step < a.step && (advance || commit || implicit)) {
      this.reset();
      return { code: "workflow_regressed", message: "the action returned the form from step " + a.step + " to step " + b.step };
    }
    // Without numbers, require a previous forward transition and the same
    // visible panel. Do not infer a reset from a form merely clearing its values.
    if (moved) {
      const prior = this.trail.find((item) => item.key === b.key);
      if (prior && !(numbered && b.step > a.step) && (commit || ((advance || implicit) && prior.hasFields))) {
        this.reset();
        return { code: "workflow_regressed", message: "the action returned to an earlier form step instead of advancing" };
      }
      if (advance || (numbered && b.step > a.step) || (commit && a.fields)) {
        this.trail.push({ key: a.key, hasFields: a.fields > 0 });
        if (this.trail.length > 16) this.trail.shift();
      } else this.reset();
    }
    return null;
  }
}

module.exports = { WorkflowTracker };
