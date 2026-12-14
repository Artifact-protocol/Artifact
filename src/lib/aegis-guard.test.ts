import { describe, expect, it, vi } from "vitest";
import { checkTransaction, guardedSend, type ProposedSwap } from "@/lib/aegis-guard";
import { DEFAULT_RISK_LIMITS, type RiskLimits } from "@/lib/risk-limits";

const E = (n: number) => BigInt(10) ** BigInt(n);
const USDG = (n: number) => BigInt(Math.round(n * 1_000_000));
const GWEI = E(9);

/**
 * Sell 400 USDG for ETH at 4000 USDG/ETH, from a configuration of 1000 USDG.
 * Value unit = USDG units. Quote 0.1 ETH, minimum 0.0996 ETH (0.4% slippage), reference 0.1 ETH.
 */
function swap(patch: Partial<ProposedSwap> = {}, valuation: Partial<ProposedSwap["valuation"]> = {}): ProposedSwap {
  return {
    sellAsset: "USDG",
    buyAsset: "ETH",
    capitalAsset: "USDG",
    sellAmount: USDG(400),
    quotedBuyAmount: E(17), // 0.1 ETH
    minBuyAmount: BigInt(996) * E(14), // 0.0996 ETH
    referenceBuyAmount: E(17),
    estimatedGasFeeWei: BigInt(100_000) * GWEI, // 0.0001 ETH
    freshBalances: { sellAsset: USDG(1000), eth: E(16) },
    valuation: { startingValue: USDG(1000), valueAfter: USDG(998), buyAssetValueAfter: USDG(398), ...valuation },
    ...patch,
  };
}

const limits: RiskLimits = DEFAULT_RISK_LIMITS;

function codes(s: ProposedSwap, l: RiskLimits = limits) {
  const result = checkTransaction(l, s);
  return result.violations.map((v) => v.code);
}

describe("checkTransaction", () => {
  it("allows a swap inside every limit", () => {
    expect(checkTransaction(limits, swap())).toEqual({ allowed: true, violations: [] });
  });

  it("refuses a swap that allows more slippage than the limit", () => {
    // minimum 0.099 ETH = 1% below the quote; limit 0.5%
    const result = checkTransaction(limits, swap({ minBuyAmount: BigInt(99) * E(15) }));
    expect(result.allowed).toBe(false);
    expect(result.violations).toEqual([
      { code: "SLIPPAGE", message: "Allowed slippage of 1% is above your slippage limit of 0.5%." },
    ]);
    // exactly at the limit is allowed
    expect(codes(swap({ minBuyAmount: BigInt(995) * E(14) }))).toEqual([]);
  });

  it("refuses a quote too far from the reference price, in either direction", () => {
    expect(codes(swap({ referenceBuyAmount: BigInt(103) * E(15) }))).toEqual(["PRICE_DEVIATION"]);
    expect(codes(swap({ referenceBuyAmount: BigInt(97) * E(15) }))).toEqual(["PRICE_DEVIATION"]);
    expect(codes(swap({ referenceBuyAmount: BigInt(1015) * E(14) }))).toEqual([]);
  });

  it("refuses a network fee above the limit", () => {
    const result = checkTransaction(limits, swap({ estimatedGasFeeWei: BigInt(2) * E(15) }));
    expect(result.violations).toEqual([
      { code: "GAS_FEE", message: "The estimated network fee of 0.002 ETH is above your limit of 0.001 ETH." },
    ]);
  });

  it("re-checks the wallet balance: refuses when it no longer covers the amount or the fee, or cannot be read", () => {
    expect(codes(swap({ freshBalances: { sellAsset: USDG(399), eth: E(16) } }))).toEqual(["BALANCE"]);
    expect(codes(swap({ freshBalances: { sellAsset: USDG(1000), eth: BigInt(1) } }))).toEqual(["BALANCE"]);
    expect(codes(swap({ freshBalances: { sellAsset: null, eth: E(16) } }))).toEqual(["BALANCE"]);
    expect(codes(swap({ freshBalances: { sellAsset: USDG(1000), eth: null } }))).toEqual(["BALANCE"]);
  });

  it("counts the fee on top of the amount when selling ETH", () => {
    const sellEth = swap({
      sellAsset: "ETH",
      buyAsset: "USDG",
      sellAmount: E(17),
      quotedBuyAmount: USDG(400),
      minBuyAmount: USDG(399),
      referenceBuyAmount: USDG(400),
      freshBalances: { sellAsset: E(17), eth: E(17) }, // exactly the amount, nothing left for the fee
    });
    expect(codes(sellEth)).toEqual(["BALANCE"]);
    expect(codes({ ...sellEth, freshBalances: { sellAsset: E(18), eth: E(18) } })).toEqual([]);
  });

  it("refuses a swap whose worst case passes the drawdown limit (risk limit)", () => {
    const result = checkTransaction(limits, swap({}, { valueAfter: USDG(880), buyAssetValueAfter: USDG(398) }));
    expect(result.violations).toEqual([
      {
        code: "DRAWDOWN",
        message:
          "In the worst case this transaction allows, the Machine would be 12% below its starting capital; your risk limit is 10%.",
      },
    ]);
    expect(codes(swap({}, { valueAfter: USDG(900), buyAssetValueAfter: USDG(398) }))).toEqual([]);
  });

  it("refuses a swap that makes one asset more than the exposure limit", () => {
    const result = checkTransaction(limits, swap({}, { valueAfter: USDG(1000), buyAssetValueAfter: USDG(700) }));
    expect(result.violations).toEqual([
      { code: "EXPOSURE", message: "ETH would be 70% of the Machine's value; your exposure limit is 60%." },
    ]);
    expect(codes(swap({}, { valueAfter: USDG(1000), buyAssetValueAfter: USDG(600) }))).toEqual([]);
  });

  it("does not apply the exposure limit to a swap back into the capital asset, but every other limit", () => {
    const back = (patch: Partial<ProposedSwap> = {}) =>
      swap(
        {
          sellAsset: "ETH",
          buyAsset: "USDG",
          sellAmount: E(17),
          quotedBuyAmount: USDG(400),
          minBuyAmount: USDG(399),
          referenceBuyAmount: USDG(400),
          freshBalances: { sellAsset: E(17), eth: E(18) },
          ...patch,
        },
        { valueAfter: USDG(998), buyAssetValueAfter: USDG(998) }, // 100% USDG after the swap
      );
    expect(checkTransaction(limits, back())).toEqual({ allowed: true, violations: [] });
    // Buying an asset that is not the capital asset is still held to the limit.
    expect(codes(back({ capitalAsset: "ETH" }))).toEqual(["EXPOSURE"]);
    // Every other limit still applies to a swap back into the capital asset.
    expect(codes(back({ minBuyAmount: USDG(390) }))).toEqual(["SLIPPAGE"]);
    expect(codes(back({ estimatedGasFeeWei: BigInt(2) * E(15) }))).toEqual(["GAS_FEE"]);
    expect(codes(swap({ sellAsset: "ETH", buyAsset: "USDG", sellAmount: E(17), quotedBuyAmount: USDG(400), minBuyAmount: USDG(399), referenceBuyAmount: USDG(400), freshBalances: { sellAsset: E(17), eth: E(18) } }, { valueAfter: USDG(800), buyAssetValueAfter: USDG(800) }))).toEqual(["DRAWDOWN"]);
  });

  it("follows the Operator's own AEGIS limits", () => {
    const strict: RiskLimits = { ...limits, maxSlippageBps: 10, maxAssetExposureBps: 3000 };
    expect(codes(swap(), strict)).toEqual(["SLIPPAGE", "EXPOSURE"]);
    const loose: RiskLimits = { ...limits, maxSlippageBps: 200 };
    expect(codes(swap({ minBuyAmount: BigInt(99) * E(15) }), loose)).toEqual([]);
  });

  it("lists every broken limit at once", () => {
    const bad = swap(
      { minBuyAmount: BigInt(9) * E(16), referenceBuyAmount: BigInt(12) * E(16), estimatedGasFeeWei: E(16) },
      { valueAfter: USDG(800), buyAssetValueAfter: USDG(700) },
    );
    expect(codes(bad)).toEqual(["SLIPPAGE", "PRICE_DEVIATION", "GAS_FEE", "DRAWDOWN", "EXPOSURE"]);
  });

  it("refuses incomplete or inconsistent proposals", () => {
    expect(codes(swap({ buyAsset: "USDG" }))).toEqual(["INVALID_PROPOSAL"]);
    expect(codes(swap({ sellAmount: BigInt(0) }))).toEqual(["INVALID_PROPOSAL"]);
    expect(codes(swap({ minBuyAmount: BigInt(0) }))).toEqual(["INVALID_PROPOSAL"]);
    expect(codes(swap({}, { startingValue: BigInt(0) }))).toEqual(["INVALID_PROPOSAL"]);
    expect(codes(swap({}, { buyAssetValueAfter: USDG(2000) }))).toEqual(["INVALID_PROPOSAL"]);
  });
});

describe("guardedSend", () => {
  it("sends a swap inside the limits", async () => {
    const send = vi.fn(async () => "0xhash");
    const result = await guardedSend(limits, swap(), send);
    expect(result).toEqual({ sent: true, result: "0xhash" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("never calls send for a swap that breaks a limit", async () => {
    const breaking: ProposedSwap[] = [
      swap({ minBuyAmount: BigInt(9) * E(16) }),
      swap({ referenceBuyAmount: BigInt(12) * E(16) }),
      swap({ estimatedGasFeeWei: E(16) }),
      swap({ freshBalances: { sellAsset: null, eth: E(16) } }),
      swap({}, { valueAfter: USDG(800), buyAssetValueAfter: USDG(398) }),
      swap({}, { valueAfter: USDG(1000), buyAssetValueAfter: USDG(900) }),
      swap({ sellAmount: BigInt(0) }),
    ];
    for (const s of breaking) {
      const send = vi.fn(async () => "0xhash");
      const result = await guardedSend(limits, s, send);
      expect(result.sent).toBe(false);
      if (!result.sent) expect(result.violations.length).toBeGreaterThan(0);
      expect(send).not.toHaveBeenCalled();
    }
  });
});
