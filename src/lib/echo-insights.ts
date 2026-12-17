import { ASSET_KEYS, getAsset, type AssetKey } from "@/config/assets";
import { allocationToInput, parseAllocation, type AllocationInput, type AllocationTargets } from "@/lib/allocation";
import type { EchoRealityView, EchoSetView } from "@/lib/echo";
import type { EchoSimulationView } from "@/lib/echo-simulation";
import { parseRiskLimits } from "@/lib/risk-limits";

/**
 * Quantum Echo: "The trader receives insights and potential configuration improvements."
 * Pure: reads the stored final simulation result of one Echo set together with the sealed set (its realities'
 * definitions) and returns the best and worst reality, a potential improvement to capital allocation and potential
 * weaknesses of the Original. Computed on every read, never stored; nothing here predicts prices or sends anything.
 */

export type RankedReality = {
  position: number;
  number: string;
  name: string;
  /** false only for the Original. */
  simulated: boolean;
  /** Change from the starting value at the exit or end of the period, in basis points. */
  exitBps: number;
  exitKind: "exit" | "now" | "end";
  drawdownBps: number;
  costBps: number | null;
  startingValue: string;
  value: string;
};

export type AllocationSuggestion = {
  /** The reality whose capital allocation is suggested. */
  from: { position: number; number: string; name: string };
  /** Its THE PRISM targets, ready for the Forge draft. */
  targets: AllocationInput;
  /** The Original's targets (100% in the capital asset when it has no rules). */
  original: AllocationInput;
  /** How much better that reality's exit/end change was than the Original's, in basis points (may be 0 on a tie). */
  exitAdvantageBps: number;
};

export type Weakness = {
  kind: "drawdown-over-limit";
  /** The Original's simulated drawdown below the starting value, and its THE AEGIS drawdown limit (bps). */
  drawdownBps: number;
  limitBps: number;
  limitSource: "aegis" | "default";
  lowest: { value: string; at: string };
};

export type EchoInsights =
  | { state: "waiting" }
  | {
      state: "ready";
      /** Every simulated reality, best first. */
      ranking: RankedReality[];
      /** null with fewer than two ranked realities. */
      best: RankedReality | null;
      worst: RankedReality | null;
      /** false when the Original has no simulation result, so there is nothing to improve or check. */
      originalRanked: boolean;
      allocation: AllocationSuggestion | null;
      weaknesses: Weakness[];
      /** The configuration was edited after the Echo was recorded. */
      changedSince: boolean;
    };

/** Best first: higher exit/end change, then smaller drawdown, then lower cost (unknown cost last). */
export function compareRealities(a: RankedReality, b: RankedReality): number {
  if (a.exitBps !== b.exitBps) return b.exitBps - a.exitBps;
  if (a.drawdownBps !== b.drawdownBps) return a.drawdownBps - b.drawdownBps;
  const ca = a.costBps ?? Number.POSITIVE_INFINITY;
  const cb = b.costBps ?? Number.POSITIVE_INFINITY;
  if (ca !== cb) return ca < cb ? -1 : 1;
  return 0;
}

/** The simulated realities of a stored final result, best first (ties by reality number). */
export function rankRealities(set: EchoSetView, simulation: EchoSimulationView): RankedReality[] {
  const ranked: RankedReality[] = [];
  for (const reality of set.realities) {
    const sim = simulation.realities.find((r) => r.position === reality.position)?.simulation;
    if (!sim || sim.state !== "ended" || sim.comparison.exit.bps === null) continue;
    ranked.push({
      position: reality.position,
      number: reality.number,
      name: reality.name,
      simulated: reality.simulated,
      exitBps: sim.comparison.exit.bps,
      exitKind: sim.comparison.exit.kind,
      drawdownBps: sim.comparison.drawdownBps,
      costBps: sim.comparison.costs.bps,
      startingValue: sim.startingValue,
      value: sim.value,
    });
  }
  return ranked.sort((a, b) => compareRealities(a, b) || a.position - b.position);
}

/** A reality's THE PRISM targets; without rules the whole capital stays in the capital asset. */
export function effectiveTargets(reality: Pick<EchoRealityView, "allocation" | "capital">): AllocationTargets | null {
  if (reality.allocation) {
    const check = parseAllocation(reality.allocation, 10_000);
    return check.ok ? check.targets : null;
  }
  const capital: AssetKey | undefined = reality.capital?.asset;
  if (!capital) return null;
  return Object.fromEntries(ASSET_KEYS.map((k) => [k, k === capital ? 10_000 : 0])) as AllocationTargets;
}

const sameTargets = (a: AllocationTargets, b: AllocationTargets) => ASSET_KEYS.every((k) => a[k] === b[k]);

/** Readable targets, e.g. "ETH 25% · USDG 75%". */
export function targetsText(input: AllocationInput): string {
  return ASSET_KEYS.map((k) => `${getAsset(k).symbol} ${input[k]}%`).join(" · ");
}

/**
 * Insights for one Echo set. Only once the final simulation result is stored and its hash verified, and only for a
 * set whose seal is verified (after the evaluation period); otherwise "waiting".
 */
export function echoInsights(set: EchoSetView, simulation: EchoSimulationView | undefined): EchoInsights {
  if (set.seal !== "verified" || !simulation || simulation.setId !== set.id || simulation.stored?.state !== "verified") {
    return { state: "waiting" };
  }
  const ranking = rankRealities(set, simulation);
  const two = ranking.length >= 2;
  const originalView = set.realities.find((r) => !r.simulated);
  const original = originalView ? ranking.find((r) => r.position === originalView.position) : undefined;

  let allocation: AllocationSuggestion | null = null;
  const weaknesses: Weakness[] = [];
  if (originalView && original) {
    const limits = originalView.riskLimits ? parseRiskLimits(originalView.riskLimits.values) : null;
    const originalTargets = effectiveTargets(originalView);
    if (limits?.ok && originalTargets) {
      for (const candidate of ranking) {
        if (candidate.position === original.position) break; // only realities ranked above the Original
        if (compareRealities(candidate, original) >= 0) continue; // a full tie is not better
        const view = set.realities.find((r) => r.position === candidate.position);
        const targets = view ? effectiveTargets(view) : null;
        if (!targets || sameTargets(targets, originalTargets)) continue;
        const input = allocationToInput(targets);
        // The suggestion must fit the Original's exposure limit, so it can be saved as it is.
        if (!parseAllocation(input, limits.limits.maxAssetExposureBps).ok) continue;
        allocation = {
          from: { position: candidate.position, number: candidate.number, name: candidate.name },
          targets: input,
          original: allocationToInput(originalTargets),
          exitAdvantageBps: candidate.exitBps - original.exitBps,
        };
        break;
      }
    }
    if (limits?.ok && original.drawdownBps > limits.limits.maxDrawdownBps) {
      const sim = simulation.realities.find((r) => r.position === original.position)?.simulation;
      if (sim && sim.state === "ended") {
        weaknesses.push({
          kind: "drawdown-over-limit",
          drawdownBps: original.drawdownBps,
          limitBps: limits.limits.maxDrawdownBps,
          limitSource: originalView.riskLimits!.source,
          lowest: sim.comparison.lowest,
        });
      }
    }
  }

  return {
    state: "ready",
    ranking,
    best: two ? ranking[0] : null,
    worst: two ? ranking[ranking.length - 1] : null,
    originalRanked: !!original,
    allocation,
    weaknesses,
    changedSince: set.changedSince,
  };
}
