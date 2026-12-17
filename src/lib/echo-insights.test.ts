import { describe, expect, it } from "vitest";
import { DEFAULT_RISK_LIMITS_INPUT } from "./risk-limits";
import type { EchoRealityView, EchoSetView } from "./echo";
import type { EchoSimulationView, RealitySimulationView } from "./echo-simulation";
import { compareRealities, echoInsights, effectiveTargets, rankRealities, targetsText, type RankedReality } from "./echo-insights";

const AT = "2026-12-20T10:00:00.000Z";
const NAMES = ["Original Configuration", "Defensive Reality", "Alternative Exit Reality", "Alternative Allocation Reality", "Optimized Reality"];

function reality(position: number, patch: Partial<EchoRealityView> = {}): EchoRealityView {
  return {
    position,
    kind: (["ORIGINAL", "DEFENSIVE", "ALTERNATIVE_EXIT", "ALTERNATIVE_ALLOCATION", "OPTIMIZED"] as const)[position - 1],
    number: `0${position}`,
    name: NAMES[position - 1],
    description: "",
    simulated: position !== 1,
    status: "ready",
    note: null,
    changes: [],
    artifacts: ["GAUNTLET", "AEGIS", "PRISM"],
    capital: { asset: "USDG", amount: "100" },
    objective: "MAX_OUTCOME_WITHIN_DRAWDOWN",
    riskLimits: { source: "aegis", values: { ...DEFAULT_RISK_LIMITS_INPUT } },
    allocation: { ETH: "50", USDG: "50" },
    workflow: null,
    exitRule: null,
    compatibility: { compatible: true, issues: [], inactive: [] },
    optimizer: null,
    ...patch,
  };
}

function ended(exitBps: number | null, drawdownBps = 0, costBps: number | null = 10): RealitySimulationView {
  return {
    state: "ended",
    entryAt: AT,
    swaps: [],
    planStopped: false,
    exit: null,
    holdings: [],
    networkFeesEth: "0",
    startingValue: "100",
    value: String(100 + (exitBps ?? 0) / 100),
    difference: "0",
    differenceBps: exitBps,
    valuedAt: AT,
    ethPrice: "3000",
    pointsUsed: 10,
    comparison: {
      entry: { value: "99.9", bps: -10 },
      exit: { kind: "end", at: AT, value: String(100 + (exitBps ?? 0) / 100), bps: exitBps },
      lowest: { value: "90", at: AT },
      drawdownBps,
      costs: { poolFee: "0", priceImpact: "0", network: "0", total: "0.1", bps: costBps, swaps: 1 },
      timeline: [],
    },
  };
}

function setOf(realities: EchoRealityView[], patch: Partial<EchoSetView> = {}): EchoSetView {
  return {
    id: "set1",
    configurationId: "cfg1",
    configurationName: "Test",
    createdAt: AT,
    changedSince: false,
    earlierSets: 0,
    evaluation: { startsAt: AT, endsAt: AT },
    seal: "verified",
    snapshotHash: "a".repeat(64),
    ethPrice: "3000",
    realities,
    ...patch,
  };
}

function simOf(sims: (RealitySimulationView | undefined)[], stored: EchoSimulationView["stored"] = { state: "verified", recordedAt: AT, hash: "b".repeat(64) }): EchoSimulationView {
  return {
    setId: "set1",
    configurationId: "cfg1",
    lastPriceAt: AT,
    realities: sims.flatMap((s, i) => (s ? [{ position: i + 1, kind: "X", simulation: s }] : [])),
    stored,
  };
}

const five = (patches: Partial<EchoRealityView>[] = []) => [1, 2, 3, 4, 5].map((p) => reality(p, patches[p - 1] ?? {}));

describe("compareRealities", () => {
  const r = (exitBps: number, drawdownBps: number, costBps: number | null): RankedReality => ({
    position: 1, number: "01", name: "x", simulated: true, exitBps, exitKind: "end", drawdownBps, costBps, startingValue: "1", value: "1",
  });
  it("ranks by exit change, then drawdown, then cost (unknown cost last)", () => {
    expect(compareRealities(r(100, 0, 0), r(50, 0, 0))).toBeLessThan(0);
    expect(compareRealities(r(50, 100, 0), r(50, 200, 0))).toBeLessThan(0);
    expect(compareRealities(r(50, 100, 5), r(50, 100, 9))).toBeLessThan(0);
    expect(compareRealities(r(50, 100, 5), r(50, 100, null))).toBeLessThan(0);
    expect(compareRealities(r(50, 100, 5), r(50, 100, 5))).toBe(0);
  });
});

describe("echoInsights", () => {
  it("waits until the final simulation result is stored and verified", () => {
    const set = setOf(five());
    const sims = [ended(10), ended(20), ended(30), ended(40), ended(50)];
    expect(echoInsights(set, undefined).state).toBe("waiting");
    expect(echoInsights(set, simOf(sims, null)).state).toBe("waiting");
    expect(echoInsights(set, simOf(sims, { state: "mismatch", recordedAt: AT, hash: "c".repeat(64) })).state).toBe("waiting");
    expect(echoInsights(setOf(five(), { seal: "mismatch" }), simOf(sims)).state).toBe("waiting");
    expect(echoInsights(set, { ...simOf(sims), setId: "other" }).state).toBe("waiting");
    expect(echoInsights(set, simOf(sims)).state).toBe("ready");
  });

  it("names the best and worst reality and ranks only ended simulations", () => {
    const sims = [ended(-100, 500), ended(-100, 300), ended(200), { state: "not-simulated" } as RealitySimulationView, ended(150)];
    const out = echoInsights(setOf(five()), simOf(sims));
    if (out.state !== "ready") throw new Error("not ready");
    expect(out.ranking.map((r) => r.position)).toEqual([3, 5, 2, 1]);
    expect(out.best?.name).toBe("Alternative Exit Reality");
    expect(out.worst?.name).toBe("Original Configuration");
  });

  it("needs two ranked realities for best and worst", () => {
    const out = echoInsights(setOf(five()), simOf([ended(10), { state: "not-simulated" }, undefined, undefined, undefined]));
    if (out.state !== "ready") throw new Error("not ready");
    expect(out.best).toBeNull();
    expect(out.worst).toBeNull();
    expect(out.originalRanked).toBe(true);
  });

  it("suggests the allocation of the highest-ranked reality with different targets above the Original", () => {
    const realities = five([{}, {}, {}, { allocation: { ETH: "25", USDG: "75" } }, { allocation: { ETH: "40", USDG: "60" } }]);
    // 03 Alternative Exit ranks first but has the same targets as the Original, so 05 Optimized is suggested.
    const out = echoInsights(setOf(realities), simOf([ended(0), ended(-50), ended(300), ended(100), ended(200)]));
    if (out.state !== "ready") throw new Error("not ready");
    expect(out.allocation).toEqual({
      from: { position: 5, number: "05", name: "Optimized Reality" },
      targets: { ETH: "40", USDG: "60" },
      original: { ETH: "50", USDG: "50" },
      exitAdvantageBps: 200,
    });
    expect(targetsText(out.allocation!.targets)).toBe("ETH 40% · USDG 60%");
  });

  it("suggests nothing when no different allocation ranked above the Original, or on a full tie", () => {
    const realities = five([{}, {}, {}, { allocation: { ETH: "25", USDG: "75" } }]);
    let out = echoInsights(setOf(realities), simOf([ended(100), ended(50), ended(300), ended(0), ended(0)]));
    expect(out.state === "ready" && out.allocation).toBeNull();
    out = echoInsights(setOf(realities), simOf([ended(100), ended(0), ended(0), ended(100), ended(0)]));
    expect(out.state === "ready" && out.allocation).toBeNull();
  });

  it("skips a suggestion beyond the Original's exposure limit", () => {
    const limits = { ...DEFAULT_RISK_LIMITS_INPUT, maxAssetExposure: "60" };
    const realities = five([
      { riskLimits: { source: "aegis", values: limits } },
      {},
      {},
      { allocation: { ETH: "75", USDG: "25" } },
      { allocation: { ETH: "55", USDG: "45" } },
    ]);
    const out = echoInsights(setOf(realities), simOf([ended(0), ended(0), ended(0), ended(300), ended(100)]));
    if (out.state !== "ready") throw new Error("not ready");
    expect(out.allocation?.from.position).toBe(5);
  });

  it("treats no allocation rules as 100% in the capital asset", () => {
    expect(effectiveTargets({ allocation: null, capital: { asset: "ETH", amount: "1" } })).toEqual({ ETH: 10_000, USDG: 0 });
    const realities = five([{ allocation: null }, {}, {}, {}, { allocation: null }]);
    const out = echoInsights(setOf(realities), simOf([ended(0), ended(-10), ended(-10), ended(50), ended(100)]));
    if (out.state !== "ready") throw new Error("not ready");
    expect(out.allocation?.from.position).toBe(4);
    expect(out.allocation?.original).toEqual({ ETH: "0", USDG: "100" });
  });

  it("detects a simulated drawdown beyond the Original's THE AEGIS drawdown limit", () => {
    const limits = { ...DEFAULT_RISK_LIMITS_INPUT, maxDrawdown: "5" };
    const realities = five([{ riskLimits: { source: "aegis", values: limits } }]);
    let out = echoInsights(setOf(realities), simOf([ended(-200, 800), ended(0), ended(0), ended(0), ended(0)]));
    if (out.state !== "ready") throw new Error("not ready");
    expect(out.weaknesses).toEqual([
      { kind: "drawdown-over-limit", drawdownBps: 800, limitBps: 500, limitSource: "aegis", lowest: { value: "90", at: AT } },
    ]);
    // At the limit is not beyond it.
    out = echoInsights(setOf(realities), simOf([ended(-200, 500), ended(0), ended(0), ended(0), ended(0)]));
    expect(out.state === "ready" && out.weaknesses).toEqual([]);
  });

  it("checks nothing for the Original when it has no simulation result", () => {
    const out = echoInsights(setOf(five()), simOf([{ state: "no-data" }, ended(10, 9000), ended(20), ended(30), ended(40)]));
    if (out.state !== "ready") throw new Error("not ready");
    expect(out.originalRanked).toBe(false);
    expect(out.allocation).toBeNull();
    expect(out.weaknesses).toEqual([]);
  });

  it("passes on whether the configuration was edited after the Echo was recorded", () => {
    const out = echoInsights(setOf(five(), { changedSince: true }), simOf([ended(0), ended(0), ended(0), ended(0), ended(0)]));
    expect(out.state === "ready" && out.changedSince).toBe(true);
  });
});

describe("rankRealities", () => {
  it("leaves out realities whose change cannot be measured", () => {
    expect(rankRealities(setOf(five()), simOf([ended(null), ended(10), undefined, undefined, undefined])).map((r) => r.position)).toEqual([2]);
  });
});
