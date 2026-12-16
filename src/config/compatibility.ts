import type { ArtifactKey } from "@/artifacts/module";

/**
 * Compatibility rules between the Genesis artifacts ("Balanced" option).
 * The whitepaper asks Quantum Forge to combine only "compatible" artifacts but does not define
 * the rules, so the project owner chose these. A combination is compatible only if every rule holds.
 *
 * Rule ids are stable: they are returned by the API and may be stored later, so never rename one.
 */
export const COMPATIBILITY_RULE_IDS = [
  "EXECUTION_REQUIRED",
  "REACTOR_NEEDS_AEGIS",
  "CHRONOS_NEEDS_AEGIS",
  "SINGULARITY_NEEDS_TARGET",
] as const;

export type CompatibilityRuleId = (typeof COMPATIBILITY_RULE_IDS)[number];

export type CompatibilityRule = {
  id: CompatibilityRuleId;
  /** The artifact the rule is about; "ANY" = the rule applies to every combination. */
  appliesTo: ArtifactKey | "ANY";
  /** Every one of these must be in the combination too. */
  requiresAllOf?: readonly ArtifactKey[];
  /** At least one of these must be in the combination too. */
  requiresOneOf?: readonly ArtifactKey[];
  /** Why the rule exists, in plain words (shown in the UI). */
  reason: string;
};

export const COMPATIBILITY_RULES: readonly CompatibilityRule[] = [
  {
    id: "EXECUTION_REQUIRED",
    appliesTo: "ANY",
    requiresAllOf: ["GAUNTLET"],
    reason: "THE GAUNTLET turns the Machine into transactions; without it nothing can be executed.",
  },
  {
    id: "REACTOR_NEEDS_AEGIS",
    appliesTo: "REACTOR",
    requiresAllOf: ["AEGIS"],
    reason: "Connecting assets to lending and yield protocols adds protocol risk, so risk limits are required.",
  },
  {
    id: "CHRONOS_NEEDS_AEGIS",
    appliesTo: "CHRONOS",
    requiresAllOf: ["AEGIS"],
    reason: "Scheduled and condition-based actions run while you are away, so risk limits are required.",
  },
  {
    id: "SINGULARITY_NEEDS_TARGET",
    appliesTo: "SINGULARITY",
    requiresOneOf: ["AEGIS", "CHRONOS", "PRISM", "REACTOR"],
    reason: "Optimization needs at least one more artifact whose settings it can evaluate.",
  },
];

/** The most artifacts one combination can hold: each Genesis artifact at most once. */
export const MAX_COMBINATION_SIZE = 6;
