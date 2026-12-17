import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { YIELD_INTEGRATIONS } from "@/config/reactor";
import type { ArtifactKey } from "@/artifacts/module";
import { ARTIFACT_KEYS } from "@/config/artifacts";
import { parseAllocation } from "./allocation";
import { checkCompatibility } from "./compatibility";
import { DEFAULT_RISK_LIMITS } from "./risk-limits";
import { optimize, searchAll, seededRandom, targetsSummary, type OptimizerInput } from "./singularity";

// These tests describe a network without a yield integration; a test that needs
// THE REACTOR turned on sets YIELD_INTEGRATIONS.testnet itself.
const yieldIntegrationsAtStart = { ...YIELD_INTEGRATIONS };
beforeEach(() => {
  YIELD_INTEGRATIONS.testnet = null;
  YIELD_INTEGRATIONS.mainnet = null;
});
afterEach(() => Object.assign(YIELD_INTEGRATIONS, yieldIntegrationsAtStart));

const GWEI = BigInt(1_000_000_000);
const ONE_ETH = BigInt(10) ** BigInt(18);

function input(patch: Partial<OptimizerInput> = {}): OptimizerInput {
  return {
    objective: "MIN_TRANSACTION_COST",
    capital: { asset: "ETH", units: ONE_ETH },
    owned: ARTIFACT_KEYS,
    keep: [],
    limits: { ...DEFAULT_RISK_LIMITS },
    market: { feePerGasWei: GWEI, ethPriceUsdg: BigInt(2_000_000_000) },
    network: "testnet",
    ...patch,
  };
}

function suggest(patch: Partial<OptimizerInput> = {}) {
  const result = optimize(input(patch));
  if (!result.ok) throw new Error(result.error);
  return result.suggestion;
}

describe("THE SINGULARITY optimizer", () => {
  it("minimizes cost: keeps as much in the capital asset as the exposure limit allows", () => {
    const s = suggest();
    expect(s.targets).toEqual({ ETH: 6_000, USDG: 4_000 });
    expect(s.artifacts).toEqual(["GAUNTLET", "PRISM", "SINGULARITY"]);
    // 40% swapped × (2% price guard + 0.5% slippage) = 100 bps, plus 250,000 gas × 1 gwei on 1 ETH = 2.5 bps.
    expect(s.evaluation.swapCostBps).toBe(100);
    expect(s.evaluation.gasCostBps).toBe(2.5);
    expect(s.evaluation.costBps).toBe(102.5);
    expect(s.evaluation.violations).toEqual([]);
  });

  it("maximizes the worst scenario outcome within the drawdown limit and adds THE AEGIS", () => {
    const s = suggest({ objective: "MAX_OUTCOME_WITHIN_DRAWDOWN" });
    expect(s.artifacts).toEqual(["GAUNTLET", "AEGIS", "PRISM", "SINGULARITY"]);
    expect(s.targets).toEqual({ ETH: 4_000, USDG: 6_000 });
    const down = s.evaluation.scenarios.find((x) => x.key === "DOWN")!;
    // −20% on the 40% ETH share = −800 bps, less 60% swapped × 2.5% = 150 bps and 2.5 bps gas.
    expect(down.outcomeBps).toBe(-952.5);
    expect(s.evaluation.score).toBe(-952.5 - 4 * 1);
  });

  it("refuses when no split fits the drawdown limit", () => {
    const result = optimize(input({ objective: "MAX_OUTCOME_WITHIN_DRAWDOWN", limits: { ...DEFAULT_RISK_LIMITS, maxDrawdownBps: 500 } }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/No suggestion fits your limits.*drawdown limit is 5%/);
  });

  it("keeps the draft's artifacts and adds what the compatibility rules need", () => {
    const s = suggest({ keep: ["CHRONOS"] });
    expect(s.artifacts).toContain("CHRONOS");
    expect(s.artifacts).toContain("AEGIS");
    expect(s.added).not.toContain("CHRONOS");
    expect(checkCompatibility(s.artifacts).compatible).toBe(true);
  });

  it("never adds THE REACTOR while it cannot be activated, and refuses to keep it", () => {
    for (const objective of ["MIN_TRANSACTION_COST", "MAX_OUTCOME_WITHIN_DRAWDOWN"] as const) {
      expect(suggest({ objective }).artifacts).not.toContain("REACTOR");
    }
    const kept = optimize(input({ keep: ["REACTOR", "AEGIS"] }));
    expect(kept).toEqual({ ok: false, error: expect.stringContaining("Remove THE REACTOR first") });
  });

  it("only uses owned artifacts and needs THE SINGULARITY", () => {
    const owned: ArtifactKey[] = ["GAUNTLET", "PRISM"];
    expect(optimize(input({ owned }))).toEqual({ ok: false, error: expect.stringContaining("THE SINGULARITY") });
    const s = suggest({ owned: ["GAUNTLET", "PRISM", "SINGULARITY"] });
    expect(s.artifacts.every((key) => ["GAUNTLET", "PRISM", "SINGULARITY"].includes(key))).toBe(true);
    expect(optimize(input({ owned: ["GAUNTLET", "SINGULARITY"], keep: ["AEGIS"] })).ok).toBe(false);
  });

  it("keeps all capital in place when a swap's network fee is above THE AEGIS limit", () => {
    const limits = { ...DEFAULT_RISK_LIMITS, maxAssetExposureBps: 10_000 };
    const s = suggest({ limits, market: { feePerGasWei: GWEI * BigInt(1_000_000), ethPriceUsdg: null } });
    expect(s.targets).toEqual({ ETH: 10_000, USDG: 0 });
    expect(s.evaluation.costBps).toBe(0);
    expect(s.artifacts).toHaveLength(3);
    // Without the exposure room, every split needs a swap that the fee limit blocks.
    expect(optimize(input({ market: { feePerGasWei: GWEI * BigInt(1_000_000), ethPriceUsdg: null } })).ok).toBe(false);
  });

  it("converts the network fee into USDG with the pool price", () => {
    const s = suggest({ capital: { asset: "USDG", units: BigInt(100_000_000) } });
    // (250,000 + 60,000 approval) gas × 1 gwei = 0.00031 ETH × 2,000 = 0.62 USDG on 100 USDG = 62 bps.
    expect(s.evaluation.gasCostBps).toBe(62);
    expect(s.targets).toEqual({ ETH: 4_000, USDG: 6_000 });
    expect(optimize(input({ capital: { asset: "USDG", units: BigInt(1) }, market: { feePerGasWei: GWEI, ethPriceUsdg: null } }))).toEqual({
      ok: false,
      error: "The pool price could not be read. Try again.",
    });
  });

  it("refuses without capital or a network fee", () => {
    expect(optimize(input({ capital: { asset: "ETH", units: BigInt(0) } })).ok).toBe(false);
    expect(optimize(input({ market: { feePerGasWei: null, ethPriceUsdg: null } }))).toEqual({
      ok: false,
      error: "The network fee could not be read. Try again.",
    });
  });

  it("returns combinations and allocations that pass the app's own checks", () => {
    for (const objective of ["MIN_TRANSACTION_COST", "MAX_OUTCOME_WITHIN_DRAWDOWN"] as const) {
      for (const keep of [[], ["PRISM"], ["CHRONOS"], ["AEGIS", "PRISM"]] as ArtifactKey[][]) {
        const s = suggest({ objective, keep });
        expect(checkCompatibility(s.artifacts).compatible).toBe(true);
        expect(parseAllocation(s.allocation, DEFAULT_RISK_LIMITS.maxAssetExposureBps).ok).toBe(true);
        for (const key of keep) expect(s.artifacts).toContain(key);
      }
    }
  });

  it("finds the same best score as a search of every state, for any seed", () => {
    const cases: Partial<OptimizerInput>[] = [
      {},
      { objective: "MAX_OUTCOME_WITHIN_DRAWDOWN" },
      { capital: { asset: "USDG", units: BigInt(5_000_000) } },
      { objective: "MAX_OUTCOME_WITHIN_DRAWDOWN", limits: { ...DEFAULT_RISK_LIMITS, maxAssetExposureBps: 8_000, maxDrawdownBps: 2_000 } },
      { keep: ["CHRONOS"], limits: { ...DEFAULT_RISK_LIMITS, maxAssetExposureBps: 10_000 } },
    ];
    for (const patch of cases) {
      const whole = searchAll(input(patch));
      for (const seed of [1, 7, 42]) {
        const annealed = optimize(input({ ...patch, seed }));
        expect(annealed.ok).toBe(whole.ok);
        if (annealed.ok && whole.ok) expect(annealed.suggestion.evaluation.score).toBe(whole.suggestion.evaluation.score);
      }
    }
  });

  it("is deterministic: the same input and seed give the same suggestion", () => {
    expect(optimize(input({ seed: 5 }))).toEqual(optimize(input({ seed: 5 })));
    const a = seededRandom(9);
    const b = seededRandom(9);
    const first = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(first);
    expect(first.every((n) => n >= 0 && n < 1)).toBe(true);
  });

  it("summarizes targets", () => {
    expect(targetsSummary({ ETH: 4_050, USDG: 5_950 })).toBe("ETH 40.5% · USDG 59.5%");
  });
});
