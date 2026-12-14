import { formatUnits, parseUnits } from "viem";
import type { ArtifactKey } from "@/artifacts/module";
import { isAssetKey, type AssetKey } from "@/config/assets";
import { isObjectiveKey, type ObjectiveKey } from "@/config/objectives";
import {
  allocationToInput,
  readStoredAllocation,
  type AllocationInput,
  type StoredAllocation,
} from "@/lib/allocation";
import { chronosToInput, readStoredChronos, type ChronosInput, type ChronosSettings, type StoredChronos } from "@/lib/chronos";
import { parseCombination } from "@/lib/compatibility";
import { readStoredWorkflow, workflowToInput, type StoredWorkflow, type WorkflowStepInput } from "@/lib/workflow";
import {
  effectiveRiskLimits,
  riskLimitsToInput,
  type RiskLimitsInput,
  type RiskLimitsView,
  type StoredRiskLimits,
} from "@/lib/risk-limits";

/** Capital set aside for one configuration. `amount` is a plain decimal string, e.g. "250.5". */
export type CapitalSetting = { asset: AssetKey; amount: string };

/** A saved financial configuration as the API returns it (dates are ISO strings). */
export type ConfigurationView = {
  id: string;
  name: string;
  /** null when the stored definition has no valid capital (e.g. made by an older version). */
  capital: CapitalSetting | null;
  objective: ObjectiveKey | null;
  /**
   * The artifacts assembled in Quantum Forge, in Genesis Collection order.
   * null when none are stored (made before artifacts were stored) or the stored list is unreadable.
   */
  artifacts: ArtifactKey[] | null;
  /**
   * THE AEGIS limits every transaction of this configuration is checked against:
   * set by the Operator when THE AEGIS is in the configuration, otherwise the defaults.
   */
  riskLimits: RiskLimitsView;
  /**
   * THE PRISM allocation rules: the target percentage per supported asset, adding up to 100%.
   * null when none are set: all capital stays in the capital asset.
   */
  allocation: AllocationInput | null;
  /**
   * THE GAUNTLET workflow: the Operator's swap steps, in order. With allocation rules, the locked
   * "Apply PRISM split" step comes before them (not stored). null when there are no steps.
   */
  workflow: WorkflowStepInput[] | null;
  /**
   * THE CHRONOS schedule and conditions. Only with THE CHRONOS in the configuration;
   * null when none are set.
   */
  chronos: ChronosInput | null;
  /** When the Operator activated it, ISO; null = not active (cannot be authorized or become Due). */
  activatedAt: string | null;
  /** Its newest execution record, or null when it has none. */
  lastExecution: { status: string; at: string } | null;
  createdAt: string;
  updatedAt: string;
};

/** Body of POST /api/configurations and PATCH /api/configurations/[id]. */
export type ConfigurationInput = {
  name: string;
  /** Artifacts to combine; the server refuses a combination that breaks a compatibility rule. */
  artifacts: ArtifactKey[];
  asset: AssetKey;
  amount: string;
  objective: ObjectiveKey;
  /**
   * THE AEGIS limits. Only accepted when THE AEGIS is in `artifacts`; a field left out keeps its default.
   * Without THE AEGIS, leave this out: the default limits apply.
   */
  riskLimits?: Partial<RiskLimitsInput>;
  /**
   * THE PRISM allocation rules: a target percentage for every supported asset, adding up to exactly 100%,
   * none above the exposure limit per asset that applies. Allowed with or without THE PRISM.
   * Leave out (or null) for no rules: all capital stays in the capital asset, and stored rules are removed.
   */
  allocation?: AllocationInput | null;
  /**
   * THE GAUNTLET workflow: swap steps in order, at most 5. Each step may only sell an asset the configuration
   * holds at that point. Leave out, null or [] for no workflow: stored steps are removed.
   */
  workflow?: WorkflowStepInput[] | null;
  /**
   * THE CHRONOS: a schedule and/or up to 2 price conditions. Only accepted with THE CHRONOS in `artifacts`.
   * Leave out (or null) for none: stored settings are removed.
   */
  chronos?: ChronosInput | null;
};

export const MAX_NAME_LENGTH = 60;

export type AmountCheck = { ok: true; units: bigint; amount: string } | { ok: false; error: string };

/**
 * Reads an amount typed by a person ("250", "0.5", "1,000" is refused) for an asset with `decimals`.
 * Returns the amount in the asset's smallest units and a tidy decimal string.
 */
export function parseAmount(raw: unknown, decimals: number, symbol: string): AmountCheck {
  if (typeof raw !== "string" || raw.trim() === "") return { ok: false, error: "Enter an amount." };
  const text = raw.trim();
  if (text.length > 40 || !/^\d+(\.\d+)?$/.test(text)) {
    return { ok: false, error: "Enter the amount as a number, for example 250 or 0.5." };
  }
  const fraction = text.split(".")[1] ?? "";
  if (fraction.length > decimals) {
    return { ok: false, error: `${symbol} allows at most ${decimals} digits after the decimal point.` };
  }
  const units = parseUnits(text, decimals);
  if (units <= BigInt(0)) return { ok: false, error: "The amount must be greater than 0." };
  return { ok: true, units, amount: formatUnits(units, decimals) };
}

/** The stored JSON in FinancialConfiguration.definition. Later tasks add their own keys (artifacts, limits, …). */
export type ConfigurationDefinition = {
  version: 1;
  capital?: CapitalSetting & { chainId: number };
  objective?: ObjectiveKey;
  /** Quantum Forge: the combined artifacts, compatible when saved, in Genesis Collection order. */
  artifacts?: ArtifactKey[];
  /** THE AEGIS: stored only while THE AEGIS is in `artifacts`. */
  riskLimits?: StoredRiskLimits;
  /** THE PRISM: stored only when the Operator set allocation rules. */
  allocation?: StoredAllocation;
  /** THE GAUNTLET: stored only when the Operator added steps. */
  workflow?: StoredWorkflow;
  /** THE CHRONOS: stored only while THE CHRONOS is in `artifacts` and the Operator set a schedule or condition. */
  chronos?: StoredChronos;
  [key: string]: unknown;
};

/** Reads a stored definition; anything unreadable becomes an empty definition. */
export function parseDefinition(json: string): ConfigurationDefinition {
  try {
    const value: unknown = JSON.parse(json);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return { ...(value as Record<string, unknown>), version: 1 };
    }
  } catch {
    // fall through
  }
  return { version: 1 };
}

/** Capital and objective of a stored definition, or null for parts that are missing or invalid. */
export function readCapitalAndObjective(definition: ConfigurationDefinition): {
  capital: CapitalSetting | null;
  objective: ObjectiveKey | null;
} {
  const c = definition.capital as Partial<CapitalSetting> | undefined;
  const capital =
    c && isAssetKey(c.asset) && typeof c.amount === "string" ? { asset: c.asset, amount: c.amount } : null;
  const objective = isObjectiveKey(definition.objective) ? definition.objective : null;
  return { capital, objective };
}

/** The artifacts of a stored definition, or null when missing or unreadable. */
export function readArtifacts(definition: ConfigurationDefinition): ArtifactKey[] | null {
  if (definition.artifacts === undefined) return null;
  const parsed = parseCombination(definition.artifacts);
  return parsed.ok ? parsed.artifacts : null;
}

/** The limits that apply to a stored configuration, as the API shows them. */
export function readRiskLimits(definition: ConfigurationDefinition, artifacts: ArtifactKey[] | null): RiskLimitsView {
  const { source, limits } = effectiveRiskLimits(artifacts, definition.riskLimits);
  return { source, values: riskLimitsToInput(limits) };
}

/** The allocation rules of a stored definition (THE PRISM), or null when none are set or they are unreadable. */
export function readAllocation(definition: ConfigurationDefinition): AllocationInput | null {
  const targets = readStoredAllocation(definition.allocation);
  return targets ? allocationToInput(targets) : null;
}

/** The workflow steps of a stored definition (THE GAUNTLET), or null when none are set or they are unreadable. */
export function readWorkflow(definition: ConfigurationDefinition): WorkflowStepInput[] | null {
  const steps = readStoredWorkflow(definition.workflow);
  return steps ? workflowToInput(steps) : null;
}

/**
 * THE CHRONOS settings of a stored definition, or null when none are set, unreadable, or THE CHRONOS is not in
 * the configuration.
 */
export function readChronosSettings(definition: ConfigurationDefinition, artifacts: ArtifactKey[] | null): ChronosSettings | null {
  if (!artifacts?.includes("CHRONOS")) return null;
  return readStoredChronos(definition.chronos);
}

export function readChronos(definition: ConfigurationDefinition, artifacts: ArtifactKey[] | null): ChronosInput | null {
  const settings = readChronosSettings(definition, artifacts);
  return settings ? chronosToInput(settings) : null;
}
