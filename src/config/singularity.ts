import type { ArtifactKey } from "@/artifacts/module";
import type { ObjectiveKey } from "./objectives";

/**
 * THE SINGULARITY optimizer. The ONLY place for its search space, scenarios, weights and texts.
 *
 * - Quantum-inspired, on ordinary computers: simulated annealing over a QUBO-style penalty energy (one bit per
 *   artifact, one choice of allocation step). It runs on the server as a NEXUS compute job. It does not use a quantum computer
 *   and claims no quantum advantage.
 * - It searches an artifact combination plus THE PRISM allocation targets (ETH / USDG, in steps below). The artifacts
 *   already chosen in the draft are kept; it may only ADD artifacts the Operator owns and can activate. It never
 *   adds THE REACTOR (locked without a yield integration, and never added where it is integrated, because vault
 *   earnings are not modelled); a REACTOR already in the draft is kept. THE GAUNTLET and THE SINGULARITY are always in the result.
 * - Every result must pass the compatibility rules, THE AEGIS exposure limit per asset and the
 *   network fee limit; with the drawdown objective, also the drawdown limit in the falling-price scenario.
 * - There is no price history and no oracle, so nothing is forecast. The objectives are scored with fixed price
 *   scenarios and estimated costs (live fee per gas × fixed gas amounts, plus the worst swap cost THE AEGIS allows).
 *   Scores are estimates, not a guarantee.
 * - The same input and seed always give the same result.
 */

/** Allocation targets are searched in steps of this many basis points (500 = 5%). */
export const ALLOCATION_STEP_BPS = 500;

export type PriceScenarioKey = "DOWN" | "FLAT" | "UP";

export type PriceScenario = { key: PriceScenarioKey; label: string; ethChangeBps: number };

/** Fixed changes in the ETH price (in USDG). Not a forecast: the same scenarios are used for every configuration. */
export const PRICE_SCENARIOS: readonly PriceScenario[] = [
  { key: "DOWN", label: "ETH price −20%", ethChangeBps: -2_000 },
  { key: "FLAT", label: "ETH price unchanged", ethChangeBps: 0 },
  { key: "UP", label: "ETH price +20%", ethChangeBps: 2_000 },
];

/** The scenario used for the drawdown limit (objective MAX_OUTCOME_WITHIN_DRAWDOWN). */
export const STRESS_SCENARIO: PriceScenarioKey = "DOWN";

/** Artifacts that are always in a suggestion: THE GAUNTLET executes, THE SINGULARITY did the evaluation. */
export const ALWAYS_INCLUDED: readonly ArtifactKey[] = ["GAUNTLET", "SINGULARITY"];

/** Artifacts an objective needs. The drawdown limit belongs to THE AEGIS. */
export const OBJECTIVE_NEEDS: Record<ObjectiveKey, readonly ArtifactKey[]> = {
  MAX_OUTCOME_WITHIN_DRAWDOWN: ["AEGIS"],
  MIN_TRANSACTION_COST: [],
};

/** A split that moves capital into another asset needs THE PRISM. */
export const SPLIT_NEEDS: ArtifactKey = "PRISM";

/** Score taken off for each artifact the optimizer adds (more moving parts), in basis points of the capital. */
export const COMPLEXITY_PENALTY_BPS = 1;

/** Energy added for each broken rule, so an infeasible state is always worse than any feasible one. */
export const VIOLATION_PENALTY = 1_000_000;

/** Simulated annealing settings. */
export const ANNEALING = {
  iterations: 3_000,
  startTemperature: 50,
  endTemperature: 0.01,
  /** Used when the caller gives no seed. */
  defaultSeed: 18,
} as const;

/** Texts shown in Quantum Forge. They must never promise profit, returns or quantum advantage. */
export const SINGULARITY_HELP =
  "THE SINGULARITY suggests artifacts to add and a capital split for your objective and limits. It keeps the artifacts you chose. Nothing is saved until you press Save.";

export const METHOD_NOTE =
  "Quantum-inspired: simulated annealing, run on ordinary computers (ARTIFACT's server). It does not use a quantum computer.";

export const ESTIMATE_NOTE =
  "Scores are estimates from fixed price scenarios and estimated costs, not a forecast or a guarantee. Results can be negative.";

export const SCOPE_NOTE =
  "The estimate covers THE PRISM split swap only; THE GAUNTLET workflow steps are not included. Check the workflow after applying.";

export const NEEDS_SINGULARITY_NOTE = "You need THE SINGULARITY in your inventory to use the optimizer.";
