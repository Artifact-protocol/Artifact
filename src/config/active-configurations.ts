/**
 * Active financial configurations. The ONLY place for the panel's statuses and texts.
 *
 * A saved configuration is active only after the Operator presses Activate; new configurations start inactive.
 * Only an active configuration can be authorized in Review, and only an active one can become Due with THE CHRONOS.
 * An inactive configuration can still be viewed, reviewed and edited. Activating never signs or sends anything.
 *
 * Texts must never promise profit, yield or a result.
 */

/** The main status of an active configuration, most urgent first. */
export type ActiveStatusKey = "due" | "permission-needed" | "permission-ended" | "waiting" | "ready" | "checking";

export type ActiveStatusText = { label: string; description: string; tone: "amber" | "cyan" | "rose" | "slate" | "emerald" };

export const ACTIVE_STATUS: Record<ActiveStatusKey, ActiveStatusText> = {
  due: {
    label: "Due now",
    description: "THE CHRONOS schedule and conditions are met. Review it, then sign each transaction yourself.",
    tone: "amber",
  },
  "permission-needed": {
    label: "Permission needed",
    description: "Approve THE CHRONOS permission in Quantum Forge so this Machine can become Due.",
    tone: "rose",
  },
  "permission-ended": {
    label: "Permission ended",
    description: "THE CHRONOS permission was revoked, expired, used up or no longer covers the settings. Approve it again in Quantum Forge.",
    tone: "rose",
  },
  waiting: {
    label: "Waiting",
    description: "Waiting for THE CHRONOS schedule or conditions.",
    tone: "cyan",
  },
  ready: {
    label: "Ready to review",
    description: "No schedule. Open Review whenever you want to authorize it; you sign each transaction yourself.",
    tone: "emerald",
  },
  checking: {
    label: "Checking…",
    description: "Reading THE CHRONOS status.",
    tone: "slate",
  },
};

/** Lower = shown first in the panel. */
export const ACTIVE_STATUS_ORDER: readonly ActiveStatusKey[] = [
  "due",
  "permission-needed",
  "permission-ended",
  "waiting",
  "ready",
  "checking",
];

export const ACTIVE_PANEL_TITLE = "Active Machines";
export const ACTIVE_PANEL_HELP =
  "Machines you activated in Quantum Forge. Only active Machines can be authorized or become Due. Nothing runs by itself: you sign every transaction.";
export const ACTIVE_PANEL_EMPTY = "No active Machines. Use Activate on a saved Machine in Quantum Forge.";
export const PARTLY_INACTIVE_LABEL = "Partly inactive";
export const NO_EXECUTION_YET = "No execution yet";
export const NOT_ACTIVE_LABEL = "Not active";
export const AUTHORIZE_NEEDS_ACTIVE = "This Machine is not active. Activate it above before you authorize it.";
export const CHRONOS_NEEDS_ACTIVE = "Machine not active";
export const RUN_NEEDS_ACTIVE = "This Machine is not active. Activate it first.";
