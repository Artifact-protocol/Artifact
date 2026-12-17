import type { ArtifactKey } from "@/artifacts/module";
import type { AssetKey } from "./assets";
import type { IntervalUnit } from "./chronos";
import type { ObjectiveKey } from "./objectives";

/**
 * Financial configuration templates. The ONLY place where templates are defined.
 *
 * `name`, `combination` and `useCase` are the "Quantum Forge › Practical Use Cases" table in the ARTIFACT whitepaper, word
 * for word; `artifacts` is exactly the table's combination. Everything else is a neutral starting point chosen for
 * ARTIFACT: it promises no outcome, the capital amount is always left empty, and every value can be changed
 * before Save.
 *
 * The compatibility rules require THE GAUNTLET in every combination; when a template does not list it, loading
 * adds it to the draft with the note TEMPLATE_ADDED_NOTE. A template whose artifacts cannot be activated on the active
 * network (THE REACTOR) is shown but cannot be loaded.
 */
export const TEMPLATE_KEYS = ["ACCUMULATOR", "PROFIT_EXTRACTOR", "ADAPTIVE_PORTFOLIO", "YIELD_MACHINE"] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

export type ConfigurationTemplate = {
  key: TemplateKey;
  /** As in the ARTIFACT whitepaper. */
  name: string;
  /** As in the ARTIFACT whitepaper, e.g. "CHRONOS + PRISM + AEGIS". */
  combination: string;
  /** Exactly the artifacts of `combination`, in the table's order. */
  artifacts: readonly ArtifactKey[];
  /** As in the ARTIFACT whitepaper. */
  useCase: string;
  /** The capital asset the draft starts with; the amount is always empty. */
  capitalAsset: AssetKey;
  objective: ObjectiveKey;
  /** THE PRISM targets in basis points (must total 10 000), or null for no allocation rules. */
  allocationBps: Record<AssetKey, number> | null;
  /**
   * THE GAUNTLET workflow steps (percent of the sold asset's balance, as typed in the Forge). `action` defaults to
   * SWAP; "DEPOSIT" = THE REACTOR deposit of `sell` (`buy` is filled in as the REACTOR position).
   */
  workflow: readonly { action?: "SWAP" | "DEPOSIT"; sell: AssetKey; buy: AssetKey; percent: string }[];
  /** A THE CHRONOS repeating schedule starting at the next whole hour, or null for none. */
  chronos: { every: string; unit: IntervalUnit } | null;
};

export const CONFIGURATION_TEMPLATES: readonly ConfigurationTemplate[] = [
  {
    key: "ACCUMULATOR",
    name: "The Accumulator",
    combination: "CHRONOS + PRISM + AEGIS",
    artifacts: ["CHRONOS", "PRISM", "AEGIS"],
    useCase:
      "Automatically allocate capital toward supported assets according to predefined schedules, allocation rules, and risk restrictions.",
    capitalAsset: "USDG",
    objective: "MIN_TRANSACTION_COST",
    allocationBps: { ETH: 5_000, USDG: 5_000 },
    workflow: [],
    chronos: { every: "7", unit: "DAYS" },
  },
  {
    key: "PROFIT_EXTRACTOR",
    name: "The Profit Extractor",
    combination: "GAUNTLET + AEGIS + PRISM",
    artifacts: ["GAUNTLET", "AEGIS", "PRISM"],
    useCase:
      "Execute predefined profit-taking conditions and allocate a portion of realized proceeds into selected assets.",
    capitalAsset: "ETH",
    objective: "MAX_OUTCOME_WITHIN_DRAWDOWN",
    allocationBps: { ETH: 5_000, USDG: 5_000 },
    workflow: [{ sell: "ETH", buy: "USDG", percent: "50" }],
    chronos: null,
  },
  {
    key: "ADAPTIVE_PORTFOLIO",
    name: "The Adaptive Portfolio",
    combination: "PRISM + SINGULARITY + AEGIS",
    artifacts: ["PRISM", "SINGULARITY", "AEGIS"],
    useCase:
      "Evaluate alternative portfolio allocations while respecting user-defined exposure, transaction costs, and risk constraints.",
    capitalAsset: "USDG",
    objective: "MAX_OUTCOME_WITHIN_DRAWDOWN",
    allocationBps: { ETH: 5_000, USDG: 5_000 },
    workflow: [],
    chronos: null,
  },
  {
    key: "YIELD_MACHINE",
    name: "The Yield Machine",
    combination: "REACTOR + CHRONOS + AEGIS",
    artifacts: ["REACTOR", "CHRONOS", "AEGIS"],
    useCase:
      "Allocate eligible idle assets to supported yield protocols under predefined conditions and risk boundaries, once the required integrations are available.",
    capitalAsset: "USDG",
    objective: "MAX_OUTCOME_WITHIN_DRAWDOWN",
    allocationBps: null,
    // One THE REACTOR deposit of half the Machine's USDG (a starting point; every value can be changed).
    workflow: [{ action: "DEPOSIT", sell: "USDG", buy: "USDG", percent: "50" }],
    chronos: { every: "7", unit: "DAYS" },
  },
];

/** Texts. They must never promise profit, yield or returns. */
export const TEMPLATES_HELP =
  "Start a new Machine from a template. Loading fills the draft below with a starting point you can change; nothing is saved until you press Save.";
export const TEMPLATE_ADDED_NOTE = "Added: required by the compatibility rules";
export const TEMPLATE_STARTING_POINT_NOTE =
  "Starting values only: enter your capital and check every setting. Templates do not predict or promise any result.";
