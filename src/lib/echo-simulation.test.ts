import { describe, expect, it } from "vitest";
import { SUPPORTED_ASSETS } from "@/config/assets";
import { SWAP_VENUES } from "@/config/execution";
import { APPROVAL_GAS_UNITS, SWAP_GAS_UNITS } from "@/config/review";
import type { ConfigurationDefinition } from "./configuration";
import { exitThresholds, type ExitRule } from "./echo";
import {
  estimateSwap,
  ethPriceAt,
  readStoredExitRule,
  simulateReality,
  thresholdReached,
  toSimulationView,
  type PoolModel,
  type PricePoint,
  type SimulationInput,
} from "./echo-simulation";
import { midAmountOut, venueTokens } from "./execution";
import { DEFAULT_RISK_LIMITS, toStoredRiskLimits } from "./risk-limits";

const venue = SWAP_VENUES.testnet!;
const tokens = venueTokens(venue, SUPPORTED_ASSETS.testnet);
const pool: PoolModel = { tokens, feePips: venue.fee };

const ONE_ETH = BigInt(10) ** BigInt(18);
const Q192 = BigInt(2) ** BigInt(192);
const GWEI = BigInt(1_000_000_000);

function isqrt(n: bigint): bigint {
  if (n < BigInt(2)) return n;
  let x = n;
  let y = (x + BigInt(1)) / BigInt(2);
  while (y < x) {
    x = y;
    y = (x + n / x) / BigInt(2);
  }
  return x;
}

/** sqrtPriceX96 for an ETH price in whole USDG (WETH is token0 of the testnet pool). */
function sqrtFor(usdgPerEth: number): bigint {
  return isqrt((BigInt(Math.round(usdgPerEth * 1_000_000)) * Q192) / ONE_ETH);
}

/** Deep: about 1,000 ETH + 3,000,000 USDG around the price. Tiny: the testnet pool's in-range liquidity (2026-12-13). */
const DEEP = BigInt(10) ** BigInt(17);
const TINY = BigInt(136_930_639_376);

const START = new Date("2026-12-14T10:00:00Z");
const END = new Date("2026-12-21T10:00:00Z");
const window = { startsAt: START, endsAt: END };
const minutes = (n: number) => new Date(START.getTime() + n * 60_000);

const point = (at: Date, usdgPerEth: number, liquidity = DEEP, feePerGasWei: bigint | null = null): PricePoint => ({
  at,
  sqrtPriceX96: sqrtFor(usdgPerEth),
  liquidity,
  feePerGasWei,
});

function definition(patch: Partial<ConfigurationDefinition> = {}): ConfigurationDefinition {
  return {
    version: 1,
    capital: { asset: "USDG", amount: "100", chainId: 46630 },
    objective: "MIN_TRANSACTION_COST",
    artifacts: ["GAUNTLET", "PRISM"],
    allocation: { targetsBps: { ETH: 5_000, USDG: 5_000 } },
    ...patch,
  };
}

function input(patch: Partial<SimulationInput> = {}): SimulationInput {
  return {
    definition: definition(),
    window,
    points: [point(minutes(-2), 3000, DEEP, GWEI / BigInt(100))],
    recordedFeePerGasWei: GWEI / BigInt(100),
    pool,
    now: minutes(30),
    network: "testnet",
    ...patch,
  };
}

function running(patch: Partial<SimulationInput> = {}) {
  const outcome = simulateReality(input(patch));
  if (outcome.state !== "running" && outcome.state !== "ended") throw new Error(`state ${outcome.state}`);
  return outcome;
}

describe("Uniswap V3 swap estimate", () => {
  const sqrt = sqrtFor(3000);

  it("takes the pool fee and gives close to the mid price for a small swap in a deep pool", () => {
    const sell = ONE_ETH / BigInt(100);
    const est = estimateSwap(pool, "ETH", "USDG", sell, sqrt, DEEP);
    const mid = midAmountOut(tokens.ETH, tokens.USDG, sell, sqrt);
    expect(est.poolFee).toBe((sell * BigInt(venue.fee)) / BigInt(1_000_000));
    expect(est.amountOut).toBeLessThan((mid * BigInt(9995)) / BigInt(10_000) + BigInt(1));
    expect(est.amountOut).toBeGreaterThan((mid * BigInt(9994)) / BigInt(10_000));
    expect(est.sqrtPriceAfter).toBeLessThan(sqrt); // selling token0 lowers the price
  });

  it("works in the other direction (USDG in, ETH out) and raises the price", () => {
    const sell = BigInt(30_000_000); // 30 USDG
    const est = estimateSwap(pool, "USDG", "ETH", sell, sqrt, DEEP);
    const mid = midAmountOut(tokens.USDG, tokens.ETH, sell, sqrt);
    expect(est.amountOut).toBeGreaterThan((mid * BigInt(9994)) / BigInt(10_000));
    expect(est.amountOut).toBeLessThan(mid);
    expect(est.sqrtPriceAfter).toBeGreaterThan(sqrt);
  });

  it("gives less per unit as the swap grows (price impact) and nothing without liquidity", () => {
    const small = estimateSwap(pool, "USDG", "ETH", BigInt(1_000_000), sqrt, TINY);
    const large = estimateSwap(pool, "USDG", "ETH", BigInt(50_000_000), sqrt, TINY);
    expect(large.amountOut * BigInt(1)).toBeLessThan(small.amountOut * BigInt(50));
    expect(estimateSwap(pool, "USDG", "ETH", BigInt(1_000_000), sqrt, BigInt(0)).amountOut).toBe(BigInt(0));
    expect(estimateSwap(pool, "USDG", "ETH", BigInt(0), sqrt, DEEP).amountOut).toBe(BigInt(0));
  });

  it("reads the ETH price in USDG from the pool price", () => {
    expect(Number(ethPriceAt(tokens, sqrtFor(3000))) / 1e6).toBeCloseTo(3000, 2);
  });
});

describe("simulated execution of a reality", () => {
  it("waits until the evaluation period begins", () => {
    expect(simulateReality(input({ now: minutes(-1) }))).toEqual({ state: "waiting", startsAt: START });
  });

  it("needs a price point for the period", () => {
    expect(simulateReality(input({ points: [] })).state).toBe("no-data");
    // A point recorded after "now" is not used yet.
    expect(simulateReality(input({ points: [point(minutes(40), 3000)] })).state).toBe("no-data");
  });

  it("needs the fee per gas: from a price point, else the one recorded with the set", () => {
    expect(simulateReality(input({ points: [point(minutes(-2), 3000)], recordedFeePerGasWei: null }))).toEqual({
      state: "unavailable",
      reason: "no-fee",
    });
    expect(running({ points: [point(minutes(-2), 3000)] }).swaps).toHaveLength(1);
  });

  it("simulates THE PRISM split at the pool state when the period begins, with fees, and no transaction", () => {
    const fee = GWEI / BigInt(100);
    const r = running();
    expect(r.entryAt).toEqual(START);
    expect(r.swaps).toHaveLength(1);
    const s = r.swaps[0];
    expect(s).toMatchObject({ source: "prism", sell: "USDG", buy: "ETH", status: "filled", sold: BigInt(50_000_000) });
    expect(Number(s.received) / 1e18).toBeCloseTo(50 / 3000, 4);
    expect(s.poolFee).toBe(BigInt(25_000)); // 0.05% of 50 USDG
    expect(s.networkFeeWei).toBe((SWAP_GAS_UNITS + APPROVAL_GAS_UNITS) * fee); // USDG is a token: approval first
    expect(r.holdings.USDG).toBe(BigInt(50_000_000));
    expect(r.holdings.ETH).toBe(s.received);
    expect(r.startingValue).toBe(BigInt(100_000_000));
    expect(r.value).toBeLessThan(r.startingValue);
    expect(r.state).toBe("running");
  });

  it("uses the newest point before the start; without one, the first point after it", () => {
    const r = running({ points: [point(minutes(-50), 2000), point(minutes(-2), 3000), point(minutes(5), 3300)] });
    expect(Number(r.swaps[0].received) / 1e18).toBeCloseTo(50 / 3000, 4);
    const late = running({ points: [point(minutes(5), 3300, DEEP, GWEI)] });
    expect(late.entryAt).toEqual(minutes(5));
    expect(Number(late.swaps[0].received) / 1e18).toBeCloseTo(50 / 3300, 4);
  });

  it("values the holdings at the newest recorded price, less network fees", () => {
    const up = running({ points: [point(minutes(-2), 3000, DEEP, GWEI / BigInt(100)), point(minutes(20), 3600)] });
    const flat = running();
    expect(up.value).toBeGreaterThan(flat.value);
    expect(up.ethPriceUsdg).toBe(ethPriceAt(tokens, sqrtFor(3600)));
    expect(up.differenceBps).toBeGreaterThan(900); // half the capital in ETH, ETH +20%
    expect(up.pointsUsed).toBe(2);
  });

  it("stops at the end of the evaluation period", () => {
    const r = running({
      now: new Date(END.getTime() + 3_600_000),
      points: [point(minutes(-2), 3000, DEEP, GWEI / BigInt(100)), point(new Date(END.getTime() + 60_000), 9000)],
    });
    expect(r.state).toBe("ended");
    expect(r.pointsUsed).toBe(1);
    expect(r.ethPriceUsdg).toBe(ethPriceAt(tokens, sqrtFor(3000)));
  });

  it("lets THE AEGIS stop a swap the pool's tiny liquidity cannot fill near the pool price; the rest stops too", () => {
    const r = running({
      definition: definition({ workflow: { steps: [{ action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 5_000 }] } }),
      points: [point(minutes(-2), 3000, TINY, GWEI / BigInt(100))],
    });
    expect(r.swaps).toHaveLength(1);
    expect(r.swaps[0].status).toBe("stopped");
    expect(r.swaps[0].violations.join(" ")).toContain("price guard");
    expect(r.swaps[0].sold).toBe(BigInt(0));
    expect(r.swaps[0].networkFeeWei).toBe(BigInt(0));
    expect(r.planStopped).toBe(true);
    expect(r.holdings.USDG).toBe(BigInt(100_000_000));
    expect(r.value).toBe(r.startingValue);
  });

  it("lets later swaps at the same moment see the price moved by earlier simulated swaps", () => {
    const r = running({
      definition: definition({
        artifacts: ["GAUNTLET", "AEGIS", "PRISM"],
        riskLimits: toStoredRiskLimits({ ...DEFAULT_RISK_LIMITS, maxAssetExposureBps: 10_000 }),
        workflow: { steps: [{ action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 10_000 }] },
      }),
    });
    expect(r.swaps.map((s) => s.status)).toEqual(["filled", "filled"]);
    // A round trip pays the fee twice: less than the 50 USDG that went in comes back.
    expect(r.swaps[1].received).toBeLessThan(BigInt(50_000_000));
    expect(r.holdings.ETH).toBe(BigInt(0));
  });

  it("does not hold a THE GAUNTLET swap back into the capital asset to the exposure limit, like real execution", () => {
    const r = running({ definition: definition({ workflow: { steps: [{ action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 10_000 }] } }) });
    expect(r.swaps.map((s) => s.status)).toEqual(["filled", "filled"]);
    expect(r.holdings.ETH).toBe(BigInt(0));
  });

  it("keeps everything in the capital asset when there is nothing to swap", () => {
    const r = running({ definition: definition({ allocation: undefined }) });
    expect(r.swaps).toEqual([]);
    expect(r.value).toBe(BigInt(100_000_000));
    expect(r.networkFeesWei).toBe(BigInt(0));
  });

  it("gives the same result for the same input", () => {
    expect(simulateReality(input())).toEqual(simulateReality(input()));
  });
});

describe("Alternative Exit's rule in the simulation", () => {
  const thresholds = exitThresholds("ETH", BigInt(3_000_000_000), 1_000, 500);
  const rule: ExitRule = {
    sell: "ETH",
    buy: "USDG",
    percentBps: 10_000,
    takeProfitBps: 1_000,
    stopLossBps: 500,
    referenceEthPriceUsdg: "3000000000",
    ...thresholds,
  };
  const exitDefinition = definition({ exitRule: rule } as Partial<ConfigurationDefinition>);
  const start = point(minutes(-2), 3000, DEEP, GWEI / BigInt(100));

  it("sells all ETH back into USDG at the first point that reaches take profit", () => {
    const r = running({ definition: exitDefinition, points: [start, point(minutes(10), 3200), point(minutes(20), 3310), point(minutes(25), 2000)] });
    expect(r.exit).toEqual({ triggered: true, at: minutes(20), side: "take-profit" });
    expect(r.swaps.map((s) => s.source)).toEqual(["prism", "exit"]);
    expect(r.swaps[1]).toMatchObject({ sell: "ETH", buy: "USDG", status: "filled", at: minutes(20) });
    expect(r.holdings.ETH).toBe(BigInt(0));
    expect(r.swaps[1].networkFeeWei).toBe(SWAP_GAS_UNITS * (GWEI / BigInt(100))); // ETH needs no approval
    // Later price falls do not change a configuration that holds only USDG (apart from fees).
    expect(r.ethPriceUsdg).toBe(ethPriceAt(tokens, sqrtFor(2000)));
    expect(r.value).toBeGreaterThan(BigInt(100_000_000));
  });

  it("stops the loss when the price falls 5%", () => {
    const r = running({ definition: exitDefinition, points: [start, point(minutes(10), 2840)] });
    expect(r.exit).toMatchObject({ triggered: true, side: "stop-loss" });
  });

  it("says when the rule is not reached yet", () => {
    const r = running({ definition: exitDefinition, points: [start, point(minutes(10), 3100)] });
    expect(r.exit).toEqual({ triggered: false, at: null, side: null });
    expect(r.holdings.ETH).toBeGreaterThan(BigInt(0));
  });

  it("reads only a well-formed stored rule", () => {
    expect(readStoredExitRule(rule)).toEqual(rule);
    expect(readStoredExitRule(undefined)).toBeNull();
    expect(readStoredExitRule({ ...rule, sell: "BTC" })).toBeNull();
    expect(readStoredExitRule({ ...rule, percentBps: 0 })).toBeNull();
    expect(readStoredExitRule({ ...rule, takeProfit: { operator: "above", ethPriceUsdg: "1" } })).toBeNull();
    expect(readStoredExitRule({ ...rule, stopLoss: { operator: "at-or-below", ethPriceUsdg: "-5" } })).toBeNull();
    expect(thresholdReached(thresholds.takeProfit, BigInt(3_300_000_000))).toBe(true);
    expect(thresholdReached(thresholds.stopLoss, BigInt(2_900_000_000))).toBe(false);
  });
});

describe("simulation view", () => {
  it("shows amounts as decimals of each asset and the value in USDG", () => {
    const view = toSimulationView(simulateReality(input()), "testnet");
    if (view.state !== "running") throw new Error(view.state);
    expect(view.startingValue).toBe("100");
    expect(view.swaps[0]).toMatchObject({ sold: "50", poolFee: "0.025", status: "filled" });
    expect(view.holdings.map((h) => h.asset)).toEqual(["ETH", "USDG"]);
    expect(view.difference.startsWith("-")).toBe(true);
    expect(view.differenceBps).toBeLessThan(0);
  });

  it("keeps the waiting and no-data states", () => {
    expect(toSimulationView(simulateReality(input({ now: minutes(-1) })))).toEqual({ state: "waiting", startsAt: START.toISOString() });
    expect(toSimulationView(simulateReality(input({ points: [] })))).toEqual({ state: "no-data" });
  });
});

describe("comparison over time", () => {
  const fee = GWEI / BigInt(100);
  const start = point(minutes(-2), 3000, DEEP, fee);

  it("measures the entry: value right after the entry swaps, less pool fee, price impact and network fees", () => {
    const r = running();
    const c = r.comparison;
    expect(c.entryValue).toBeLessThan(r.startingValue);
    expect(c.costs.swaps).toBe(1);
    expect(c.costs.poolFee).toBe(BigInt(25_000)); // 0.025 USDG
    expect(c.costs.priceImpact).toBeGreaterThanOrEqual(BigInt(0));
    // Network fee: (swap + approval) gas at 0.01 gwei, valued at 3,000 USDG per ETH.
    const network = Number((SWAP_GAS_UNITS + APPROVAL_GAS_UNITS) * fee) / 1e18 * 3000;
    expect(Number(c.costs.network) / 1e6).toBeCloseTo(network, 5);
    expect(c.costs.total).toBe(c.costs.poolFee + c.costs.priceImpact + c.costs.network);
    // The entry loss is the cost of entering (to within rounding of the mid price).
    expect(Number(r.startingValue - c.entryValue)).toBeCloseTo(Number(c.costs.total), -1);
    expect(c.costs.bps).toBe(Math.ceil((Number(c.costs.total) * 10_000) / 100_000_000));
  });

  it("has no costs and no drawdown when the capital stays in its capital asset", () => {
    const r = running({ definition: definition({ allocation: undefined }) });
    expect(r.comparison.costs).toMatchObject({ total: BigInt(0), bps: 0, swaps: 0 });
    expect(r.comparison.drawdownBps).toBe(0);
    expect(r.comparison.entryValue).toBe(r.startingValue);
  });

  it("measures the drawdown below the starting value at the lowest point, not from a peak", () => {
    const r = running({
      now: minutes(300),
      points: [start, point(minutes(30), 3600), point(minutes(90), 2700), point(minutes(150), 3300)],
    });
    const c = r.comparison;
    expect(c.lowest.at).toEqual(minutes(90));
    // Half the capital in ETH: ETH −10% ⇒ about −5%, plus the entry costs.
    expect(c.drawdownBps).toBeGreaterThan(500);
    expect(c.drawdownBps).toBeLessThan(520);
    // A rise first does not count: with no dip below the starting value, the drawdown is only the entry costs.
    const up = running({ now: minutes(300), points: [start, point(minutes(30), 3600), point(minutes(90), 3300)] });
    expect(up.comparison.drawdownBps).toBe(Math.ceil(Number((up.startingValue - up.comparison.entryValue) * BigInt(10_000)) / 1e8));
    expect(up.comparison.lowest.at).toEqual(START);
  });

  it("keeps one timeline value per hour (the newest), from the entry to now", () => {
    const r = running({
      now: minutes(200),
      points: [start, point(minutes(10), 3100), point(minutes(50), 3200), point(minutes(70), 2900), point(minutes(130), 3000)],
    });
    const t = r.comparison.timeline;
    expect(t.map((p) => p.at)).toEqual([START, minutes(50), minutes(70), minutes(130), minutes(200)]);
    expect(t[t.length - 1].value).toBe(r.value);
    expect(r.comparison.exit).toEqual({ kind: "now", at: minutes(200), value: r.value });
  });

  it("says the end value once the evaluation period is over", () => {
    const r = running({ now: new Date(END.getTime() + 60_000), points: [start, point(minutes(10), 3100)] });
    expect(r.comparison.exit.kind).toBe("end");
    expect(r.comparison.exit.at).toEqual(END);
  });

  it("measures the exit at the exit rule's swap, and counts its cost", () => {
    const thresholds = exitThresholds("ETH", BigInt(3_000_000_000), 1_000, 500);
    const rule: ExitRule = { sell: "ETH", buy: "USDG", percentBps: 10_000, takeProfitBps: 1_000, stopLossBps: 500, referenceEthPriceUsdg: "3000000000", ...thresholds };
    const r = running({
      definition: definition({ exitRule: rule } as Partial<ConfigurationDefinition>),
      now: minutes(300),
      points: [start, point(minutes(20), 3310), point(minutes(100), 2000)],
    });
    const c = r.comparison;
    expect(c.exit.kind).toBe("exit");
    expect(c.exit.at).toEqual(minutes(20));
    expect(c.exit.value).toBeGreaterThan(r.startingValue);
    expect(c.costs.swaps).toBe(2);
    // After the exit it holds only USDG, so the later fall does not reach the drawdown.
    expect(c.lowest.value).toBe(c.entryValue);
    expect(c.timeline.find((p) => p.at.getTime() === minutes(20).getTime())?.value).toBe(c.exit.value);
  });

  it("puts the comparison in the view, in USDG and basis points", () => {
    const view = toSimulationView(simulateReality(input({ points: [start, point(minutes(20), 3600)] })), "testnet");
    if (view.state !== "running") throw new Error(view.state);
    expect(view.comparison.entry.bps).toBeLessThan(0);
    expect(view.comparison.exit.bps).toBeGreaterThan(900);
    expect(view.comparison.costs.swaps).toBe(1);
    expect(view.comparison.costs.poolFee).toBe("0.025");
    expect(view.comparison.timeline[0]).toEqual({ at: START.toISOString(), value: Number(view.comparison.entry.value) });
    expect(view.comparison.drawdownBps).toBeGreaterThan(0);
  });
});
