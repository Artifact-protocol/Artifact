import { formatUnits } from "viem";
import type { ArtifactKey } from "@/artifacts/module";
import { getPercentLimit, type PercentLimitKey } from "@/config/aegis";
import { getArtifact } from "@/config/artifacts";
import { ASSET_KEYS, getAsset, isAssetKey, type AssetKey, type HoldingKey } from "@/config/assets";
import {
  ALLOCATION_IMPOSSIBLE_NOTE,
  ALLOCATION_NO_CHANGE_NOTE,
  ALLOCATION_SHIFT_BPS,
  DEFENSIVE_EXPOSURE_FLOOR_BPS,
  DEFENSIVE_EXPOSURE_STEP_BPS,
  DEFENSIVE_FACTOR,
  DEFENSIVE_NO_CHANGE_NOTE,
  ECHO_REALITIES,
  EXIT_STOP_LOSS_BPS,
  EXIT_TAKE_PROFIT_BPS,
  isEchoRealityKind,
  isEchoRealityStatus,
  NO_PRICE_NOTE,
  NO_RULES_TARGET_ETH_BPS,
  NOTHING_TO_EXIT_NOTE,
  OPTIMIZED_NOTE,
  type EchoRealityKind,
  type EchoRealityStatus,
  type EchoSealState,
} from "@/config/echo";
import { activeNetworkKey, type NetworkKey } from "@/config/networks";
import { ALLOCATION_TOTAL_BPS } from "@/config/prism";
import { REACTOR_UNAVAILABLE_NOTE } from "@/config/reactor";
import { allocationToInput, readStoredAllocation, toStoredAllocation, type AllocationInput, type AllocationTargets } from "@/lib/allocation";
import { checkCompatibility, inGenesisOrder } from "@/lib/compatibility";
import {
  parseAmount,
  parseDefinition,
  readArtifacts,
  readCapitalAndObjective,
  type CapitalSetting,
  type ConfigurationDefinition,
} from "@/lib/configuration";
import { canActivate, inactiveArtifacts } from "@/lib/reactor";
import {
  effectiveRiskLimits,
  formatBps,
  riskLimitsToInput,
  toStoredRiskLimits,
  type RiskLimits,
  type RiskLimitsView,
} from "@/lib/risk-limits";
import { sealState } from "@/lib/echo-seal";
import { optimize, targetsSummary, type MarketSnapshot } from "@/lib/singularity";
import {
  describeStep,
  parseWorkflow,
  readStoredWorkflow,
  startingHoldings,
  toStoredWorkflow,
  workflowFirstStepNumber,
  workflowToInput,
  type WorkflowStep,
  type WorkflowStepInput,
} from "@/lib/workflow";
import type { ObjectiveKey } from "@/config/objectives";

/**
 * Quantum Echo V1: makes the four alternative configurations recorded next to the Original when a
 * configuration is activated. Pure: the caller reads the market and stores the result.
 */

export type ExitOperator = "at-or-above" | "at-or-below";

/** An ETH price in USDG smallest units that triggers the exit, and on which side. */
export type ExitThreshold = { operator: ExitOperator; ethPriceUsdg: string };

/**
 * Alternative Exit's simulation-only rule: sell `percentBps` of `sell` into `buy` (the capital asset) at the first
 * threshold reached. Prices are ETH in USDG smallest units, from the venue pool (slot0, not an oracle).
 */
export type ExitRule = {
  sell: AssetKey;
  buy: AssetKey;
  percentBps: number;
  takeProfitBps: number;
  stopLossBps: number;
  referenceEthPriceUsdg: string;
  takeProfit: ExitThreshold;
  stopLoss: ExitThreshold;
};

/** A reality's configuration: the same JSON shape as a saved configuration, plus the exit rule (Alternative Exit). */
export type EchoDefinition = ConfigurationDefinition & { exitRule?: ExitRule };

export type OptimizerDetails = { scoreBps: number; statesEvaluated: number; seed: number };

export type RealityDetails = {
  /** What differs from the Original, in plain words. */
  changes: string[];
  /** Why the reality is the same as the Original or unavailable; null otherwise. */
  note: string | null;
  optimizer?: OptimizerDetails;
};

export type RealityDraft = {
  position: number;
  kind: EchoRealityKind;
  status: EchoRealityStatus;
  /** null when unavailable. */
  definition: EchoDefinition | null;
  details: RealityDetails;
};

export type EchoInput = {
  /** The configuration's stored definition as it is activated. */
  definition: ConfigurationDefinition;
  /** Artifacts the Operator owns. */
  owned: readonly ArtifactKey[];
  market: MarketSnapshot;
  network?: NetworkKey;
};

export type EchoResult = { ok: true; realities: RealityDraft[] } | { ok: false; error: string };

type Parts = {
  capital: CapitalSetting & { chainId: number };
  units: bigint;
  objective: ObjectiveKey;
  artifacts: ArtifactKey[];
  limits: RiskLimits;
  targets: AllocationTargets | null;
  steps: WorkflowStep[];
  chronos: unknown;
};

const TOTAL = BigInt(ALLOCATION_TOTAL_BPS);

function readParts(definition: ConfigurationDefinition, network: NetworkKey): { ok: true; parts: Parts } | { ok: false; error: string } {
  const { capital, objective } = readCapitalAndObjective(definition);
  const artifacts = readArtifacts(definition);
  if (!capital || !objective || !artifacts) {
    return { ok: false, error: "The Machine needs artifacts, capital and an objective before Quantum Echo can use it." };
  }
  const asset = getAsset(capital.asset, network);
  const amount = parseAmount(capital.amount, asset.decimals, asset.symbol);
  if (!amount.ok) return { ok: false, error: amount.error };
  const chainId = typeof definition.capital?.chainId === "number" ? definition.capital.chainId : 0;
  return {
    ok: true,
    parts: {
      capital: { asset: capital.asset, amount: capital.amount, chainId },
      units: amount.units,
      objective,
      artifacts,
      limits: effectiveRiskLimits(artifacts, definition.riskLimits).limits,
      targets: readStoredAllocation(definition.allocation),
      steps: readStoredWorkflow(definition.workflow) ?? [],
      chronos: definition.chronos,
    },
  };
}

/** Builds a reality's definition from its parts, storing each part the way a saved configuration does. */
function compose(p: Parts, exitRule?: ExitRule): EchoDefinition {
  const artifacts = inGenesisOrder(p.artifacts);
  const definition: EchoDefinition = { version: 1, capital: { ...p.capital }, objective: p.objective, artifacts };
  if (artifacts.includes("AEGIS")) definition.riskLimits = toStoredRiskLimits(p.limits);
  if (p.targets) definition.allocation = toStoredAllocation(p.targets);
  if (p.steps.length > 0) definition.workflow = toStoredWorkflow(p.steps);
  if (artifacts.includes("CHRONOS") && p.chronos !== undefined) definition.chronos = p.chronos as EchoDefinition["chronos"];
  if (exitRule) definition.exitRule = exitRule;
  return definition;
}

/** The vault asset of THE REACTOR steps in a workflow, or null when it has none. */
export function vaultAssetOf(steps: readonly WorkflowStep[]): AssetKey | null {
  for (const step of steps) {
    if (step.action === "DEPOSIT" && isAssetKey(step.sell)) return step.sell;
    if (step.action === "WITHDRAW" && isAssetKey(step.buy)) return step.buy;
  }
  return null;
}

/**
 * Keeps the workflow steps that are still valid with the new starting holdings; returns the 1-based dropped ones.
 * THE REACTOR steps stay valid while `reactorAsset` is set (by default: the original steps' vault asset).
 */
export function fitWorkflow(
  steps: readonly WorkflowStep[],
  capitalAsset: AssetKey,
  targets: AllocationTargets | null,
  reactorAsset: AssetKey | null = vaultAssetOf(steps),
): { steps: WorkflowStep[]; dropped: number[] } {
  const start = startingHoldings(capitalAsset, targets);
  const kept: WorkflowStep[] = [];
  const dropped: number[] = [];
  steps.forEach((step, i) => {
    const check = parseWorkflow(workflowToInput([...kept, step]), start, { reactorAsset });
    if (check.ok) kept.push(step);
    else dropped.push(i + 1);
  });
  return { steps: kept, dropped };
}

/** The number the Original's workflow shows for its GAUNTLET step `n` (1-based): after "Apply PRISM split" when it has a split. */
function shownStep(p: Parts, n: number): number {
  return n - 1 + workflowFirstStepNumber(p.targets !== null);
}

function droppedChanges(p: Parts, dropped: number[], why: string): string[] {
  const original = p.steps;
  return dropped.map((n) => `Left out workflow step ${shownStep(p, n)} (${describeStep(workflowToInput([original[n - 1]])[0])}): ${why}`);
}

/** "ETH 60% · USDG 40%", or "No split: all capital in USDG". */
function splitText(targets: AllocationTargets | null, capitalAsset: AssetKey): string {
  return targets ? targetsSummary(targets) : `No split: all capital in ${capitalAsset}`;
}

/** Moves the part of each target above `maxBps` to the assets that still have room, in asset order. */
export function capTargets(targets: AllocationTargets, maxBps: number): AllocationTargets {
  const result = { ...targets };
  let excess = 0;
  for (const asset of ASSET_KEYS) {
    if (result[asset] > maxBps) {
      excess += result[asset] - maxBps;
      result[asset] = maxBps;
    }
  }
  for (const asset of ASSET_KEYS) {
    if (excess === 0) break;
    const room = Math.max(0, maxBps - result[asset]);
    const moved = Math.min(room, excess);
    result[asset] += moved;
    excess -= moved;
  }
  return result;
}

function original(definition: ConfigurationDefinition): RealityDraft {
  return {
    position: 1,
    kind: "ORIGINAL",
    status: "ready",
    definition: { ...definition, version: 1 },
    details: { changes: [], note: null },
  };
}

function same(position: number, kind: EchoRealityKind, p: Parts, note: string): RealityDraft {
  return { position, kind, status: "same", definition: compose(p), details: { changes: [], note } };
}

function unavailable(position: number, kind: EchoRealityKind, note: string): RealityDraft {
  return { position, kind, status: "unavailable", definition: null, details: { changes: [], note } };
}

const LIMIT_WORDS: Record<PercentLimitKey, string> = {
  maxDrawdownBps: "Maximum drawdown",
  maxSlippageBps: "Slippage limit",
  maxAssetExposureBps: "Exposure limit per asset",
  maxPriceDeviationBps: "Price guard",
};

/** The stricter limits of the Defensive Configuration. */
export function defensiveLimits(limits: RiskLimits): RiskLimits {
  const tighten = (key: PercentLimitKey) =>
    Math.max(getPercentLimit(key).minBps, Math.floor((limits[key] * DEFENSIVE_FACTOR.numerator) / DEFENSIVE_FACTOR.denominator));
  const exposure = limits.maxAssetExposureBps;
  return {
    ...limits,
    maxDrawdownBps: Math.min(limits.maxDrawdownBps, tighten("maxDrawdownBps")),
    maxSlippageBps: Math.min(limits.maxSlippageBps, tighten("maxSlippageBps")),
    maxPriceDeviationBps: Math.min(limits.maxPriceDeviationBps, tighten("maxPriceDeviationBps")),
    maxAssetExposureBps:
      exposure <= DEFENSIVE_EXPOSURE_FLOOR_BPS ? exposure : Math.max(DEFENSIVE_EXPOSURE_FLOOR_BPS, exposure - DEFENSIVE_EXPOSURE_STEP_BPS),
  };
}

function defensive(p: Parts, owned: ReadonlySet<ArtifactKey>): RealityDraft {
  const changes: string[] = [];
  const artifacts = [...p.artifacts];
  if (!artifacts.includes("AEGIS")) {
    if (!owned.has("AEGIS")) return unavailable(2, "DEFENSIVE", `${getArtifact("AEGIS").name} is not in your inventory.`);
    artifacts.push("AEGIS");
    changes.push(`Added ${getArtifact("AEGIS").name} to set the stricter limits.`);
  }
  const limits = defensiveLimits(p.limits);
  for (const key of ["maxDrawdownBps", "maxSlippageBps", "maxAssetExposureBps", "maxPriceDeviationBps"] as const) {
    if (limits[key] !== p.limits[key]) changes.push(`${LIMIT_WORDS[key]}: ${formatBps(p.limits[key])}% → ${formatBps(limits[key])}%`);
  }
  let targets = p.targets;
  if (targets) {
    const capped = capTargets(targets, limits.maxAssetExposureBps);
    if (ASSET_KEYS.some((a) => capped[a] !== targets![a])) {
      changes.push(`Split: ${targetsSummary(targets)} → ${targetsSummary(capped)} (within the new exposure limit)`);
      targets = capped;
    }
  }
  const fitted = fitWorkflow(p.steps, p.capital.asset, targets);
  changes.push(...droppedChanges(p, fitted.dropped, "it sells an asset this Machine no longer holds."));
  const onlyAegisAdded = changes.length === 1 && !p.artifacts.includes("AEGIS");
  if (changes.length === 0 || (onlyAegisAdded && limitsEqual(limits, p.limits))) {
    return same(2, "DEFENSIVE", p, DEFENSIVE_NO_CHANGE_NOTE);
  }
  const definition = compose({ ...p, artifacts, limits, targets, steps: fitted.steps });
  return { position: 2, kind: "DEFENSIVE", status: "ready", definition, details: { changes, note: null } };
}

function limitsEqual(a: RiskLimits, b: RiskLimits): boolean {
  return (
    a.maxDrawdownBps === b.maxDrawdownBps &&
    a.maxSlippageBps === b.maxSlippageBps &&
    a.maxAssetExposureBps === b.maxAssetExposureBps &&
    a.maxPriceDeviationBps === b.maxPriceDeviationBps &&
    a.maxGasFeeWei === b.maxGasFeeWei
  );
}

/** Every asset the configuration holds besides its capital asset at some point (after the split or a step). */
export function otherHoldings(capitalAsset: AssetKey, targets: AllocationTargets | null, steps: readonly WorkflowStep[]): AssetKey[] {
  const held = new Set<HoldingKey>(startingHoldings(capitalAsset, targets));
  for (const step of steps) held.add(step.buy);
  return ASSET_KEYS.filter((a) => a !== capitalAsset && held.has(a));
}

/**
 * The exit thresholds as ETH prices in USDG smallest units. With USDG capital the held asset is ETH: take profit when
 * ETH rises, stop when it falls. With ETH capital the held asset is USDG, whose price in ETH rises when ETH falls.
 */
export function exitThresholds(
  held: AssetKey,
  referenceEthPriceUsdg: bigint,
  takeProfitBps: number,
  stopLossBps: number,
): { takeProfit: ExitThreshold; stopLoss: ExitThreshold } {
  const ref = referenceEthPriceUsdg;
  if (held === "ETH") {
    return {
      takeProfit: { operator: "at-or-above", ethPriceUsdg: ((ref * (TOTAL + BigInt(takeProfitBps)) + TOTAL - BigInt(1)) / TOTAL).toString() },
      stopLoss: { operator: "at-or-below", ethPriceUsdg: ((ref * (TOTAL - BigInt(stopLossBps))) / TOTAL).toString() },
    };
  }
  const up = TOTAL + BigInt(takeProfitBps);
  const down = TOTAL - BigInt(stopLossBps);
  return {
    takeProfit: { operator: "at-or-below", ethPriceUsdg: ((ref * TOTAL) / up).toString() },
    stopLoss: { operator: "at-or-above", ethPriceUsdg: ((ref * TOTAL + down - BigInt(1)) / down).toString() },
  };
}

function alternativeExit(p: Parts, market: MarketSnapshot): RealityDraft {
  const others = otherHoldings(p.capital.asset, p.targets, p.steps);
  if (others.length === 0) return same(3, "ALTERNATIVE_EXIT", p, NOTHING_TO_EXIT_NOTE);
  if (market.ethPriceUsdg === null) return unavailable(3, "ALTERNATIVE_EXIT", NO_PRICE_NOTE);
  const held = others[0];
  const changes: string[] = [];
  // A swap back into the capital asset is an exit; THE REACTOR withdrawals are kept.
  const isExit = (s: WorkflowStep) => s.action === "SWAP" && s.buy === p.capital.asset;
  const withoutExits = p.steps.filter((s) => !isExit(s));
  p.steps.forEach((s, i) => {
    if (isExit(s)) {
      changes.push(`Replaced workflow step ${shownStep(p, i + 1)} (${describeStep(workflowToInput([s])[0])}) with the simulated exit rule.`);
    }
  });
  const fitted = fitWorkflow(withoutExits, p.capital.asset, p.targets, vaultAssetOf(p.steps));
  const keptOriginalNumbers = p.steps.map((s, i) => (!isExit(s) ? i + 1 : 0)).filter((n) => n > 0);
  for (const n of fitted.dropped) {
    const originalNumber = keptOriginalNumbers[n - 1];
    changes.push(...droppedChanges(p, [originalNumber], "it depended on a replaced step."));
  }
  const thresholds = exitThresholds(held, market.ethPriceUsdg, EXIT_TAKE_PROFIT_BPS, EXIT_STOP_LOSS_BPS);
  const exitRule: ExitRule = {
    sell: held,
    buy: p.capital.asset,
    percentBps: ALLOCATION_TOTAL_BPS,
    takeProfitBps: EXIT_TAKE_PROFIT_BPS,
    stopLossBps: EXIT_STOP_LOSS_BPS,
    referenceEthPriceUsdg: market.ethPriceUsdg.toString(),
    ...thresholds,
  };
  changes.push(
    `Exit rule (simulation only): sell all ${held} back into ${p.capital.asset} when ${held} is ${formatBps(EXIT_TAKE_PROFIT_BPS)}% above or ${formatBps(EXIT_STOP_LOSS_BPS)}% below its price when this Echo was created.`,
  );
  const definition = compose({ ...p, steps: fitted.steps }, exitRule);
  return { position: 3, kind: "ALTERNATIVE_EXIT", status: "ready", definition, details: { changes, note: null } };
}

/** The ETH target of the Alternative Allocation, or null when no two-asset split fits the exposure limit. */
export function alternativeEthTarget(targets: AllocationTargets | null, maxExposureBps: number): number | null {
  if (maxExposureBps < ALLOCATION_TOTAL_BPS / 2) return null;
  const eth = targets
    ? targets.ETH >= ALLOCATION_TOTAL_BPS / 2
      ? targets.ETH - ALLOCATION_SHIFT_BPS
      : targets.ETH + ALLOCATION_SHIFT_BPS
    : NO_RULES_TARGET_ETH_BPS;
  return Math.min(maxExposureBps, Math.max(ALLOCATION_TOTAL_BPS - maxExposureBps, eth));
}

function alternativeAllocation(p: Parts): RealityDraft {
  const eth = alternativeEthTarget(p.targets, p.limits.maxAssetExposureBps);
  if (eth === null) return unavailable(4, "ALTERNATIVE_ALLOCATION", ALLOCATION_IMPOSSIBLE_NOTE);
  if (p.targets && p.targets.ETH === eth) return same(4, "ALTERNATIVE_ALLOCATION", p, ALLOCATION_NO_CHANGE_NOTE);
  const targets: AllocationTargets = { ETH: eth, USDG: ALLOCATION_TOTAL_BPS - eth };
  const changes = [`Split: ${splitText(p.targets, p.capital.asset)} → ${targetsSummary(targets)}`];
  const fitted = fitWorkflow(p.steps, p.capital.asset, targets);
  changes.push(...droppedChanges(p, fitted.dropped, "it sells an asset this split does not give a share."));
  const definition = compose({ ...p, targets, steps: fitted.steps });
  return { position: 4, kind: "ALTERNATIVE_ALLOCATION", status: "ready", definition, details: { changes, note: null } };
}

function optimized(p: Parts, owned: readonly ArtifactKey[], market: MarketSnapshot, network: NetworkKey): RealityDraft {
  const changes: string[] = [];
  const keep = p.artifacts.filter((key) => canActivate(key, network));
  for (const key of inactiveArtifacts(p.artifacts, network)) {
    changes.push(`Left out ${getArtifact(key).name}: ${REACTOR_UNAVAILABLE_NOTE}`);
  }
  const result = optimize({ objective: p.objective, capital: { asset: p.capital.asset, units: p.units }, owned, keep, limits: p.limits, market, network });
  if (!result.ok) return unavailable(5, "OPTIMIZED", result.error);
  const s = result.suggestion;
  for (const key of s.added) changes.push(`Added ${getArtifact(key).name}.`);
  const sameSplit = p.targets !== null && ASSET_KEYS.every((a) => p.targets![a] === s.targets[a]);
  if (!sameSplit) changes.push(`Split: ${splitText(p.targets, p.capital.asset)} → ${targetsSummary(s.targets)}`);
  const fitted = fitWorkflow(p.steps, p.capital.asset, s.targets, s.artifacts.includes("REACTOR") ? vaultAssetOf(p.steps) : null);
  changes.push(...droppedChanges(p, fitted.dropped, "it sells an asset this split does not give a share, or needs THE REACTOR."));
  const definition = compose({ ...p, artifacts: s.artifacts, targets: s.targets, steps: fitted.steps });
  return {
    position: 5,
    kind: "OPTIMIZED",
    status: "ready",
    definition,
    details: {
      changes,
      note: OPTIMIZED_NOTE,
      optimizer: { scoreBps: s.evaluation.score, statesEvaluated: s.statesEvaluated, seed: s.seed },
    },
  };
}

/**
 * Makes the five realities of an Echo set, in table order: the Original (a copy of the activated configuration) and
 * the four alternatives. The same input always gives the same realities.
 */
export function generateRealities(input: EchoInput): EchoResult {
  const network = input.network ?? activeNetworkKey;
  const read = readParts(input.definition, network);
  if (!read.ok) return read;
  const p = read.parts;
  const owned = new Set(input.owned);
  return {
    ok: true,
    realities: [
      original(input.definition),
      defensive(p, owned),
      alternativeExit(p, input.market),
      alternativeAllocation(p),
      optimized(p, input.owned, input.market, network),
    ],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Views (what GET /api/echo returns)
// ---------------------------------------------------------------------------------------------------------------

export type RealityCompatibility = {
  compatible: boolean;
  /** Broken compatibility rules, in plain words. */
  issues: string[];
  /** Artifacts that cannot be activated on this network (THE REACTOR). */
  inactive: ArtifactKey[];
};

export function realityCompatibility(artifacts: readonly ArtifactKey[], network: NetworkKey = activeNetworkKey): RealityCompatibility {
  const result = checkCompatibility(artifacts);
  return { compatible: result.compatible, issues: result.issues.map((i) => i.message), inactive: inactiveArtifacts(result.artifacts, network) };
}

export type ExitRuleView = {
  sell: AssetKey;
  buy: AssetKey;
  takeProfitPercent: string;
  stopLossPercent: string;
  /** ETH prices in USDG, as decimals. */
  referenceEthPrice: string;
  takeProfit: { operator: ExitOperator; ethPrice: string };
  stopLoss: { operator: ExitOperator; ethPrice: string };
};

export type EchoRealityView = {
  position: number;
  kind: EchoRealityKind;
  number: string;
  name: string;
  description: string;
  /** false only for the Original: it is the one that can use real capital. */
  simulated: boolean;
  status: EchoRealityStatus;
  note: string | null;
  changes: string[];
  artifacts: ArtifactKey[] | null;
  capital: CapitalSetting | null;
  objective: ObjectiveKey | null;
  riskLimits: RiskLimitsView | null;
  allocation: AllocationInput | null;
  workflow: WorkflowStepInput[] | null;
  exitRule: ExitRuleView | null;
  compatibility: RealityCompatibility | null;
  optimizer: OptimizerDetails | null;
};

export type EchoRealityRecord = { position: number; kind: string; status: string; definition: string; details: string };

export type EchoSetRecord = {
  id: string;
  operatorId: string;
  configurationId: string;
  configurationName: string;
  /** The configuration's stored definition when the set was made. */
  sourceDefinition: string;
  ethPriceUsdg: string | null;
  feePerGasWei: string | null;
  /** When the set was recorded. */
  createdAt: Date;
  /** The evaluation period and seal; all null for sets recorded before sealing existed. */
  evaluationStartsAt: Date | null;
  evaluationEndsAt: Date | null;
  snapshotHash: string | null;
  snapshotVersion: number | null;
  realities: EchoRealityRecord[];
  /** The configuration's stored definition now; null if it was deleted. */
  currentDefinition: string | null;
  /** How many older sets the configuration has. */
  earlierSets: number;
};

export type EchoSetView = {
  id: string;
  configurationId: string;
  configurationName: string;
  createdAt: string;
  /** true when the configuration was edited after the set was made. */
  changedSince: boolean;
  earlierSets: number;
  /** The evaluation period fixed when the set was recorded; null for unsealed sets. */
  evaluation: { startsAt: string; endsAt: string } | null;
  /** The result of checking the snapshot hash on this read. */
  seal: EchoSealState;
  snapshotHash: string | null;
  /** ETH price in USDG (decimal) read from the venue pool when the set was made; null when it could not be read. */
  ethPrice: string | null;
  realities: EchoRealityView[];
};

/** ETH prices are stored in USDG smallest units. */
function priceText(units: string): string {
  return /^\d{1,40}$/.test(units) ? formatUnits(BigInt(units), getAsset("USDG").decimals) : units;
}

function readExitRule(raw: unknown): ExitRuleView | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Partial<ExitRule>;
  if (!isAssetKey(r.sell) || !isAssetKey(r.buy) || typeof r.referenceEthPriceUsdg !== "string" || !r.takeProfit || !r.stopLoss) return null;
  if (typeof r.takeProfitBps !== "number" || typeof r.stopLossBps !== "number") return null;
  return {
    sell: r.sell,
    buy: r.buy,
    takeProfitPercent: formatBps(r.takeProfitBps),
    stopLossPercent: formatBps(r.stopLossBps),
    referenceEthPrice: priceText(r.referenceEthPriceUsdg),
    takeProfit: { operator: r.takeProfit.operator, ethPrice: priceText(r.takeProfit.ethPriceUsdg) },
    stopLoss: { operator: r.stopLoss.operator, ethPrice: priceText(r.stopLoss.ethPriceUsdg) },
  };
}

function readDetails(json: string): RealityDetails {
  try {
    const value = JSON.parse(json) as Partial<RealityDetails>;
    return {
      changes: Array.isArray(value.changes) ? value.changes.filter((c): c is string => typeof c === "string") : [],
      note: typeof value.note === "string" ? value.note : null,
      optimizer: value.optimizer,
    };
  } catch {
    return { changes: [], note: null };
  }
}

export function toRealityView(row: EchoRealityRecord, network: NetworkKey = activeNetworkKey): EchoRealityView | null {
  if (!isEchoRealityKind(row.kind) || !isEchoRealityStatus(row.status)) return null;
  const text = ECHO_REALITIES[row.kind];
  const details = readDetails(row.details);
  const base = {
    position: row.position,
    kind: row.kind,
    number: text.number,
    name: text.name,
    description: text.description,
    simulated: row.kind !== "ORIGINAL",
    status: row.status,
    note: details.note,
    changes: details.changes,
    optimizer: details.optimizer ?? null,
  };
  if (row.status === "unavailable") {
    return { ...base, artifacts: null, capital: null, objective: null, riskLimits: null, allocation: null, workflow: null, exitRule: null, compatibility: null };
  }
  const definition = parseDefinition(row.definition);
  const artifacts = readArtifacts(definition);
  const { capital, objective } = readCapitalAndObjective(definition);
  const limits = effectiveRiskLimits(artifacts, definition.riskLimits);
  const targets = readStoredAllocation(definition.allocation);
  const steps = readStoredWorkflow(definition.workflow);
  return {
    ...base,
    artifacts,
    capital,
    objective,
    riskLimits: { source: limits.source, values: riskLimitsToInput(limits.limits) },
    allocation: targets ? allocationToInput(targets) : null,
    workflow: steps ? workflowToInput(steps) : null,
    exitRule: readExitRule(definition.exitRule),
    compatibility: artifacts ? realityCompatibility(artifacts, network) : null,
  };
}

export function toEchoSetView(record: EchoSetRecord, network: NetworkKey = activeNetworkKey): EchoSetView {
  return {
    id: record.id,
    configurationId: record.configurationId,
    configurationName: record.configurationName,
    createdAt: record.createdAt.toISOString(),
    changedSince: record.currentDefinition !== null && record.currentDefinition !== record.sourceDefinition,
    earlierSets: record.earlierSets,
    evaluation:
      record.evaluationStartsAt && record.evaluationEndsAt
        ? { startsAt: record.evaluationStartsAt.toISOString(), endsAt: record.evaluationEndsAt.toISOString() }
        : null,
    seal: sealState({ ...record, recordedAt: record.createdAt }),
    snapshotHash: record.snapshotHash,
    ethPrice: record.ethPriceUsdg ? priceText(record.ethPriceUsdg) : null,
    realities: record.realities
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((r) => toRealityView(r, network))
      .filter((r): r is EchoRealityView => r !== null),
  };
}
