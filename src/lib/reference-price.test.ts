import type { Address } from "viem";
import { describe, expect, it } from "vitest";
import { SUPPORTED_ASSETS } from "@/config/assets";
import { SWAP_VENUES } from "@/config/execution";
import { checkTransaction } from "@/lib/aegis-guard";
import { buildProposedSwap, midAmountOut, venueTokens, type VenueTokens } from "@/lib/execution";
import { chainlinkReference, feedProblem, oracleSqrtPriceX96, type FeedRound } from "@/lib/reference-price";
import { DEFAULT_RISK_LIMITS } from "@/lib/risk-limits";

const mainnet = SWAP_VENUES.mainnet!;
const tokens = venueTokens(mainnet, SUPPORTED_ASSETS.mainnet);
const MAX_AGE = 90_000;
const NOW = BigInt(1_797_000_000);
const ONE_ETH = BigInt(10) ** BigInt(18);

/** Answers read on-chain 2026-12-14: ETH / USD 1,469.42775803 and USDG / USD 0.99994287 (8 decimals each). */
const ETH_USD: FeedRound = { answer: BigInt(146_942_775_803), updatedAt: NOW - BigInt(1_427), decimals: 8 };
const USDG_USD: FeedRound = { answer: BigInt(99_994_287), updatedAt: NOW - BigInt(34_468), decimals: 8 };
const input = { ethUsd: ETH_USD, usdgUsd: USDG_USD, tokens, ethDecimals: 18, usdgDecimals: 6 };

/** USDG smallest units for 1 ETH = 1,469.42775803 / 0.99994287 USDG, rounded down. */
const EXPECTED_USDG_PER_ETH = (ETH_USD.answer * BigInt(1_000_000)) / USDG_USD.answer;

function near(actual: bigint, expected: bigint, tolerance: bigint) {
  const diff = actual > expected ? actual - expected : expected - actual;
  expect(diff <= tolerance).toBe(true);
}

describe("oracleSqrtPriceX96", () => {
  it("turns ETH / USD ÷ USDG / USD into the pool's price form (WETH is token0 on mainnet)", () => {
    expect(tokens.ETH.toLowerCase() < tokens.USDG.toLowerCase()).toBe(true);
    const sqrt = oracleSqrtPriceX96(input);
    expect(EXPECTED_USDG_PER_ETH).toBe(BigInt(1_469_511_711));
    near(midAmountOut(tokens.ETH, tokens.USDG, ONE_ETH, sqrt), EXPECTED_USDG_PER_ETH, BigInt(1));
    // And back: 1,000 USDG buys about 0.6805 ETH.
    const ethFor1000 = midAmountOut(tokens.USDG, tokens.ETH, BigInt(1_000_000_000), sqrt);
    near(ethFor1000, (BigInt(1_000_000_000) * ONE_ETH) / EXPECTED_USDG_PER_ETH, BigInt(10) ** BigInt(9));
  });

  it("points the right way when USDG is token0", () => {
    const flipped: VenueTokens = {
      ETH: "0xffffffffffffffffffffffffffffffffffffff01" as Address,
      USDG: "0x0000000000000000000000000000000000000a01" as Address,
    };
    const sqrt = oracleSqrtPriceX96({ ...input, tokens: flipped });
    near(midAmountOut(flipped.ETH, flipped.USDG, ONE_ETH, sqrt), EXPECTED_USDG_PER_ETH, BigInt(1));
  });

  it("uses each feed's own decimals", () => {
    const sqrt = oracleSqrtPriceX96({
      ...input,
      ethUsd: { ...ETH_USD, answer: ETH_USD.answer * BigInt(10) ** BigInt(10), decimals: 18 },
    });
    near(midAmountOut(tokens.ETH, tokens.USDG, ONE_ETH, sqrt), EXPECTED_USDG_PER_ETH, BigInt(1));
  });

  it("is 0 for an empty answer", () => {
    expect(oracleSqrtPriceX96({ ...input, ethUsd: { ...ETH_USD, answer: BigInt(0) } })).toBe(BigInt(0));
  });
});

describe("feedProblem", () => {
  it("accepts an answer up to the maximum age, and one dated a moment in the future", () => {
    expect(feedProblem("ETH / USD", { ...ETH_USD, updatedAt: NOW - BigInt(MAX_AGE) }, NOW, MAX_AGE)).toBeNull();
    expect(feedProblem("ETH / USD", { ...ETH_USD, updatedAt: NOW + BigInt(5) }, NOW, MAX_AGE)).toBeNull();
  });

  it("refuses a stale, empty, negative or never updated answer", () => {
    expect(feedProblem("ETH / USD", { ...ETH_USD, updatedAt: NOW - BigInt(MAX_AGE + 1) }, NOW, MAX_AGE)).toMatch(
      /ETH \/ USD price feed is 25\.0 hours old; at most 25 hours/,
    );
    expect(feedProblem("ETH / USD", { ...ETH_USD, answer: BigInt(0) }, NOW, MAX_AGE)).toMatch(/no valid answer/);
    expect(feedProblem("ETH / USD", { ...ETH_USD, answer: BigInt(-1) }, NOW, MAX_AGE)).toMatch(/no valid answer/);
    expect(feedProblem("ETH / USD", { ...ETH_USD, updatedAt: BigInt(0) }, NOW, MAX_AGE)).toMatch(/not been updated/);
  });
});

describe("chainlinkReference", () => {
  it("gives the reference price when both feeds are fresh", () => {
    const result = chainlinkReference(input, NOW, MAX_AGE);
    expect(result).toEqual({ ok: true, sqrtPriceX96: oracleSqrtPriceX96(input) });
  });

  it("gives no reference price, so no swap, when either feed is stale", () => {
    const staleUsdg = chainlinkReference({ ...input, usdgUsd: { ...USDG_USD, updatedAt: NOW - BigInt(100_000) } }, NOW, MAX_AGE);
    expect(staleUsdg).toEqual({ ok: false, message: expect.stringMatching(/Chainlink USDG \/ USD price feed is 27\.8 hours old/) });
    const staleEth = chainlinkReference({ ...input, ethUsd: { ...ETH_USD, updatedAt: NOW - BigInt(100_000) } }, NOW, MAX_AGE);
    expect(staleEth.ok).toBe(false);
  });
});

describe("THE AEGIS with the Chainlink reference", () => {
  const reference = oracleSqrtPriceX96(input);
  const proposal = (quotedBuyAmount: bigint) =>
    buildProposedSwap({
      sell: "ETH",
      buy: "USDG",
      capitalAsset: "ETH",
      sellAmount: ONE_ETH / BigInt(10),
      quotedBuyAmount,
      maxSlippageBps: 50,
      sqrtPriceX96: reference,
      estimatedGasFeeWei: BigInt(0),
      freshBalances: { sellAsset: ONE_ETH, eth: ONE_ETH },
      holdings: { ETH: ONE_ETH, USDG: BigInt(0), REACTOR: BigInt(0) },
      startingValue: EXPECTED_USDG_PER_ETH,
      tokens,
    });

  it("lets a quote close to the oracle price through", () => {
    // 0.1 ETH quoted at the pool's own price that day (about 1,468.17 USDG / ETH).
    expect(checkTransaction(DEFAULT_RISK_LIMITS, proposal(BigInt(146_817_304))).allowed).toBe(true);
  });

  it("stops a quote from a pool that was pushed 5% away, because the reference no longer moves with the pool", () => {
    const pushed = (EXPECTED_USDG_PER_ETH * BigInt(95)) / BigInt(1_000);
    const result = checkTransaction(DEFAULT_RISK_LIMITS, proposal(pushed));
    expect(result.violations.map((v) => v.code)).toContain("PRICE_DEVIATION");
  });
});
