import { describe, expect, it } from "vitest";
import { ARTIFACT_KEYS } from "@/artifacts/module";
import { SUPPORTED_ASSETS } from "@/config/assets";
import { SWAP_VENUES } from "@/config/execution";
import { SCENARIO_STEP_MS } from "@/config/echo-on-demand";
import type { ConfigurationDefinition } from "./configuration";
import { parseDefinition } from "./configuration";
import { generateRealities } from "./echo";
import {
  blocksPerInterval,
  isqrt,
  parseOnDemandRequest,
  runOnDemand,
  sampleBlocks,
  scaledSqrtPrice,
  scenarioPoints,
  toOnDemandRealities,
} from "./echo-on-demand";
import { ethPriceAt, simulateReality, type PoolModel, type PricePoint } from "./echo-simulation";
import { venueTokens } from "./execution";

const venue = SWAP_VENUES.testnet!;
const tokens = venueTokens(venue, SUPPORTED_ASSETS.testnet);
const pool: PoolModel = { tokens, feePips: venue.fee };
const ONE_ETH = BigInt(10) ** BigInt(18);
const Q192 = BigInt(2) ** BigInt(192);
const GWEI = BigInt(1_000_000_000);
const DEEP = BigInt(10) ** BigInt(17);
const sqrtFor = (usdgPerEth: number) => isqrt((BigInt(Math.round(usdgPerEth * 1_000_000)) * Q192) / ONE_ETH);
const START = new Date("2026-12-14T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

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

/** ETH price in whole USDG at a pool price (6-decimal USDG). */
const usdg = (sqrt: bigint) => Number(ethPriceAt(tokens, sqrt)) / 1e6;

describe("isqrt and scaled prices", () => {
  it("takes the integer square root", () => {
    expect(isqrt(BigInt(0))).toBe(BigInt(0));
    expect(isqrt(BigInt(15))).toBe(BigInt(3));
    expect(isqrt(BigInt(16))).toBe(BigInt(4));
    expect(isqrt(BigInt(10) ** BigInt(40))).toBe(BigInt(10) ** BigInt(20));
  });

  it("scales the ETH price by the factor whichever token is token0", () => {
    const base = sqrtFor(3000);
    expect(usdg(scaledSqrtPrice(tokens, base, BigInt(8_000)))).toBeCloseTo(2400, 0);
    expect(usdg(scaledSqrtPrice(tokens, base, BigInt(20_000)))).toBeCloseTo(6000, 0);
    // Swapped token order (WETH as token1): the pool price is ETH per USDG, so the ETH price must still move the same way.
    const swapped = { ETH: tokens.USDG, USDG: tokens.ETH };
    const inverse = scaledSqrtPrice(swapped, base, BigInt(5_000));
    expect(Number((inverse * BigInt(1_000_000)) / base) / 1e6).toBeCloseTo(Math.SQRT2, 4);
  });
});

describe("scenario points", () => {
  it("goes in a straight line from the pool price now to the chosen change, one point per step and one at the end", () => {
    const start = { at: START, sqrtPriceX96: sqrtFor(3000), liquidity: DEEP };
    const points = scenarioPoints(start, tokens, -2_000, DAY, SCENARIO_STEP_MS);
    expect(points).toHaveLength(DAY / SCENARIO_STEP_MS + 1);
    expect(points[0].at).toEqual(START);
    expect(points.at(-1)!.at).toEqual(new Date(START.getTime() + DAY));
    expect(usdg(points[0].sqrtPriceX96)).toBeCloseTo(3000, 0);
    expect(usdg(points[48].sqrtPriceX96)).toBeCloseTo(2700, 0);
    expect(usdg(points.at(-1)!.sqrtPriceX96)).toBeCloseTo(2400, 0);
    expect(points.every((p) => p.liquidity === DEEP && p.feePerGasWei === null)).toBe(true);
  });

  it("ends exactly at the end when the length is not a whole number of steps", () => {
    const points = scenarioPoints({ at: START, sqrtPriceX96: sqrtFor(3000), liquidity: DEEP }, tokens, 1_000, SCENARIO_STEP_MS * 2.5, SCENARIO_STEP_MS);
    expect(points.map((p) => p.at.getTime() - START.getTime())).toEqual([0, SCENARIO_STEP_MS, 2 * SCENARIO_STEP_MS, 2.5 * SCENARIO_STEP_MS]);
    expect(usdg(points.at(-1)!.sqrtPriceX96)).toBeCloseTo(3300, 0);
  });
});

describe("history sample spacing", () => {
  // A chain with one block every 250 ms starting at block 1 = START.
  const head = { blockNumber: BigInt(5_000_000), at: new Date(START.getTime() + 4_999_999 * 250) };

  it("spaces samples by the blocks of one interval", () => {
    const step = blocksPerInterval({ blockNumber: BigInt(1), at: START }, head, 15 * 60_000);
    expect(step).toBe(BigInt(3_600));
    expect(sampleBlocks(BigInt(10), BigInt(20), BigInt(5), true)).toEqual([BigInt(10), BigInt(15), BigInt(20)]);
    expect(sampleBlocks(BigInt(10), BigInt(20), BigInt(5), false)).toEqual([BigInt(15), BigInt(20)]);
    expect(blocksPerInterval(head, head, 1000)).toBe(BigInt(1));
  });
});

describe("on-demand request", () => {
  it("accepts only the listed periods, lengths and whole percentages", () => {
    expect(parseOnDemandRequest({ mode: "backtest", configurationId: "c1", rangeDays: 3 })).toEqual({
      ok: true,
      request: { mode: "backtest", configurationId: "c1", rangeDays: 3 },
    });
    expect(parseOnDemandRequest({ mode: "backtest", configurationId: "c1", rangeDays: 30 }).ok).toBe(false);
    expect(parseOnDemandRequest({ mode: "scenario", configurationId: "c1", changePercent: -50, durationDays: 7 }).ok).toBe(true);
    expect(parseOnDemandRequest({ mode: "scenario", configurationId: "c1", changePercent: -51, durationDays: 7 }).ok).toBe(false);
    expect(parseOnDemandRequest({ mode: "scenario", configurationId: "c1", changePercent: 101, durationDays: 7 }).ok).toBe(false);
    expect(parseOnDemandRequest({ mode: "scenario", configurationId: "c1", changePercent: 1.5, durationDays: 7 }).ok).toBe(false);
    expect(parseOnDemandRequest({ mode: "scenario", configurationId: "c1", changePercent: 10, durationDays: 2 }).ok).toBe(false);
    expect(parseOnDemandRequest({ mode: "other", configurationId: "c1" }).ok).toBe(false);
    expect(parseOnDemandRequest({ mode: "backtest", rangeDays: 1 }).ok).toBe(false);
    expect(parseOnDemandRequest(null).ok).toBe(false);
  });
});

describe("runOnDemand (echo.backtest / echo.scenario)", () => {
  const points: PricePoint[] = scenarioPoints({ at: START, sqrtPriceX96: sqrtFor(3000), liquidity: DEEP }, tokens, -1_500, DAY, SCENARIO_STEP_MS);
  const market = { feePerGasWei: GWEI / BigInt(100), ethPriceUsdg: ethPriceAt(tokens, points[0].sqrtPriceX96) };
  const window = { startsAt: START, endsAt: new Date(START.getTime() + DAY) };
  const echo = { definition: definition(), owned: [...ARTIFACT_KEYS], market, network: "testnet" as const };

  it("gives exactly what a 7-day Echo would: the same realities, each simulated with the same model to the end", () => {
    const out = runOnDemand({ echo, window, points, feePerGasWei: market.feePerGasWei, pool, network: "testnet" });
    if (!out.ok) throw new Error(out.error);
    const generated = generateRealities(echo);
    if (!generated.ok) throw new Error(generated.error);
    expect(out.realities.map((r) => r.reality)).toEqual(generated.realities);
    for (const { reality, outcome } of out.realities) {
      if (!reality.definition) {
        expect(outcome).toBeNull();
        continue;
      }
      const direct = simulateReality({
        definition: parseDefinition(JSON.stringify(reality.definition)),
        window,
        points,
        recordedFeePerGasWei: market.feePerGasWei,
        pool,
        now: window.endsAt,
        network: "testnet",
      });
      expect(outcome).toEqual(direct);
      expect(outcome!.state).toBe("ended");
    }
  });

  it("turns the result into views with the reality names and simulations", () => {
    const out = runOnDemand({ echo, window, points, feePerGasWei: market.feePerGasWei, pool, network: "testnet" });
    if (!out.ok) throw new Error(out.error);
    const views = toOnDemandRealities(out, "testnet");
    expect(views.map((v) => v.number)).toEqual(["01", "02", "03", "04", "05"]);
    expect(views[0].simulated).toBe(false);
    expect(views.filter((v) => v.simulation.state === "ended").length).toBeGreaterThan(0);
  });

  it("returns the reality error for a Machine that cannot be simulated", () => {
    const out = runOnDemand({ echo: { ...echo, definition: { version: 1 } }, window, points, feePerGasWei: null, pool, network: "testnet" });
    expect(out.ok).toBe(false);
  });
});
