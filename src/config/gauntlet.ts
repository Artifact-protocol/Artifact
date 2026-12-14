/**
 * THE GAUNTLET structured transaction workflows. The ONLY place for their actions and limits.
 *
 * - A workflow is an ordered list of steps inside one configuration. In V1 the only action is a spot swap
 *   between two supported assets (src/config/assets.ts).
 * - Each step swaps a percentage (1–100%, at most 2 decimals) of what the configuration holds of the sold asset
 *   at that point in the workflow. The amount is only known at execution, from the steps before it and the quotes.
 * - At most MAX_WORKFLOW_STEPS steps.
 * - With THE PRISM allocation rules, the workflow always starts with a locked "Apply PRISM split"
 *   step that is not stored and does not count towards the maximum; the Operator's steps follow it.
 * - Every swap is still checked by THE AEGIS at execution (sent only through guardedSend).
 *
 * Stored in FinancialConfiguration.definition.workflow, so never rename a key or an action.
 */

/** The actions a step can take. Only spot swaps in V1. */
export const WORKFLOW_ACTIONS = ["SWAP"] as const;

export type WorkflowAction = (typeof WORKFLOW_ACTIONS)[number];

export function isWorkflowAction(value: unknown): value is WorkflowAction {
  return typeof value === "string" && (WORKFLOW_ACTIONS as readonly string[]).includes(value);
}

/** Labels shown to people. */
export const WORKFLOW_ACTION_LABELS: Record<WorkflowAction, string> = { SWAP: "Swap" };

/** The most steps an Operator can add (the locked PRISM step is not counted). */
export const MAX_WORKFLOW_STEPS = 5;

/** Share of the held sold asset a step swaps, in basis points (1% = 100 bps). */
export const STEP_PERCENT_MIN_BPS = 100;
export const STEP_PERCENT_MAX_BPS = 10_000;

/** The percentage filled in for a new step. */
export const DEFAULT_STEP_PERCENT = "50";

/** Short texts shown in the Forge. They must never promise profit or returns. */
export const WORKFLOW_HELP =
  "Arrange swaps into one ordered workflow. Each step swaps a share of what this Machine holds of an asset at that point. The amounts depend on the earlier steps and on the prices quoted at execution. Every swap is checked against the risk limits (THE AEGIS) and sent only after you sign.";

export const NO_WORKFLOW_NOTE = "No workflow steps.";

export const PRISM_STEP_LABEL = "Apply PRISM split";
