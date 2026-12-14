/**
 * Objectives an Operator can choose for a financial configuration.
 * The optimizer (SINGULARITY / Quantum Core) uses the same keys later. Stored in the database,
 * so never rename a key. Wording must never promise profit or returns.
 */

export const OBJECTIVE_KEYS = ["MAX_OUTCOME_WITHIN_DRAWDOWN", "MIN_TRANSACTION_COST"] as const;

export type ObjectiveKey = (typeof OBJECTIVE_KEYS)[number];

export type Objective = { key: ObjectiveKey; label: string; description: string };

export const OBJECTIVES: readonly Objective[] = [
  {
    key: "MAX_OUTCOME_WITHIN_DRAWDOWN",
    label: "Maximize estimated outcome within a drawdown limit",
    description:
      "Prefer the Machine with the best estimated result while staying inside your drawdown limit. Estimates are not guarantees; results can be negative.",
  },
  {
    key: "MIN_TRANSACTION_COST",
    label: "Minimize transaction costs",
    description: "Prefer the Machine that spends the least on fees and slippage for the same actions.",
  },
];

export function isObjectiveKey(value: unknown): value is ObjectiveKey {
  return typeof value === "string" && (OBJECTIVE_KEYS as readonly string[]).includes(value);
}

export function getObjective(key: ObjectiveKey): Objective {
  const objective = OBJECTIVES.find((o) => o.key === key);
  if (!objective) throw new Error(`Unknown objective: ${key}`);
  return objective;
}
