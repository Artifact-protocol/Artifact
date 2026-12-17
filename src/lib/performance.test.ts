import { describe, expect, it } from "vitest";
import { SUPPORTED_ASSETS } from "@/config/assets";
import { SWAP_VENUES } from "@/config/execution";
import { venueTokens } from "@/lib/execution";
import { configurationPerformance, differenceBps, performanceByConfiguration, toPerformanceView, type PerformanceRecord } from "@/lib/performance";

const venue = SWAP_VENUES.testnet!;
const tokens = venueTokens(venue, SUPPORTED_ASSETS.testnet);
const E18 = BigInt(10) ** BigInt(18);
const E6 = BigInt(10) ** BigInt(6);

/** sqrtPriceX96 for 1 ETH = 2,000 USDG (in raw units; WETH vs USDG token order decides the direction). */
function priceFor(usdgPerEth: number): bigint {
  const raw = (BigInt(usdgPerEth) * E6 * BigInt(2) ** BigInt(192)) / E18; // token1 per token0 when WETH is token0
  const wethIsToken0 = tokens.ETH.toLowerCase() < tokens.USDG.toLowerCase();
  const priceX192 = wethIsToken0 ? raw : (E18 * BigInt(2) ** BigInt(192)) / (BigInt(usdgPerEth) * E6);
  // integer square root
  let x = priceX192;
  let y = (x + BigInt(1)) / BigInt(2);
  while (y < x) {
    x = y;
    y = (x + priceX192 / x) / BigInt(2);
  }
  return x;
}

let n = 0;
function rec(p: Partial<PerformanceRecord>): PerformanceRecord {
  n += 1;
  return {
    id: `r${n}`,
    configurationId: "cfg-1",
    configurationName: "Plan A",
    runId: "run-1",
    kind: "swap",
    status: "confirmed",
    sold: null,
    received: null,
    feeWei: BigInt(0),
    capital: { asset: "USDG", units: BigInt(100) * E6 },
    currentCapital: null,
    createdAt: new Date(Date.UTC(2026, 11, 13, 10, 0, n)),
    ...p,
  };
}

describe("configuration performance", () => {
  it("applies confirmed swaps and fees to the run's capital and values them at the pool price", () => {
    const price = priceFor(2000);
    const p = configurationPerformance(
      [
        rec({ kind: "approval", feeWei: E18 / BigInt(10_000) }), // 0.0001 ETH fee = 0.2 USDG
        rec({ sold: { asset: "USDG", units: BigInt(50) * E6 }, received: { asset: "ETH", units: E18 / BigInt(50) } }), // 0.02 ETH = 40 USDG
      ],
      tokens,
      price,
    );
    expect(p.runs).toBe(1);
    expect(p.holdings.USDG).toBe(BigInt(50) * E6);
    // Fees are paid from the wallet's ETH and kept apart from what the run holds.
    expect(p.holdings.ETH).toBe(E18 / BigInt(50));
    expect(p.feesWei).toBe(E18 / BigInt(10_000));
    const value = p.value!;
    expect(Number(value.starting)).toBe(100_000_000);
    // 50 + 40 − 0.2 = 89.8 USDG (allow rounding of the integer square root)
    expect(Math.abs(Number(value.current) - 89_800_000)).toBeLessThan(10);
    expect(value.differenceBps).toBe(-1020);
  });

  it("adds runs up, ignores pending ones, and counts a failed transaction's fee", () => {
    const p = configurationPerformance(
      [
        rec({ runId: "a" }),
        rec({ runId: "b", status: "failed", feeWei: BigInt(5) }),
        rec({ runId: "c", status: "pending" }),
        rec({ runId: "d", status: "not-found" }),
      ],
      tokens,
      null,
    );
    expect(p.runs).toBe(2);
    expect(p.openTransactions).toBe(2);
    expect(p.startingCapital.USDG).toBe(BigInt(200) * E6);
    expect(p.holdings.ETH).toBe(BigInt(0));
    expect(p.feesWei).toBe(BigInt(5));
    expect(p.value).toBeNull();
  });

  it("uses the current capital for older runs and skips runs with no capital", () => {
    const p = configurationPerformance(
      [rec({ runId: "a", capital: null, currentCapital: { asset: "ETH", units: E18 } }), rec({ runId: "b", capital: null })],
      tokens,
      null,
    );
    expect(p.runs).toBe(1);
    expect(p.skippedRuns).toBe(1);
    expect(p.startingCapital.ETH).toBe(E18);
  });

  it("groups by configuration, newest activity first, and formats the view", () => {
    const list = performanceByConfiguration(
      [rec({ configurationId: "old", createdAt: new Date(0) }), rec({ configurationId: "new" })],
      tokens,
      priceFor(2000),
    );
    expect(list.map((p) => p.configurationId)).toEqual(["new", "old"]);
    const view = toPerformanceView(list[0]);
    expect(view.startingCapital).toEqual([{ asset: "USDG", amount: "100" }]);
    expect(view.value).toMatchObject({ asset: "USDG", starting: "100", differenceBps: 0 });
    expect(view.fees).toEqual({ asset: "ETH", amount: "0" });
  });

  it("computes the difference in basis points", () => {
    expect(differenceBps(BigInt(100), BigInt(110))).toBe(1000);
    expect(differenceBps(BigInt(100), BigInt(95))).toBe(-500);
    expect(differenceBps(BigInt(0), BigInt(5))).toBeNull();
  });
});
