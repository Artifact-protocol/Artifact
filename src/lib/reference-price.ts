import { parseAbi } from "viem";
import type { VenueTokens } from "@/lib/execution";

/**
 * THE AEGIS reference price from Chainlink. Pure: no network, no wallet, no clock.
 *
 * The browser reads both feeds' latest round and the chain time right before a swap, checks them here, and turns
 * them into the pool-style sqrtPriceX96 that `buildProposedSwap` already uses, so the price guard, drawdown and
 * exposure checks of real execution use the oracle price instead of the pool's own price.
 */

export const chainlinkFeedAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function decimals() view returns (uint8)",
]);

const ZERO = BigInt(0);
const TEN = BigInt(10);
const Q192 = BigInt(2) ** BigInt(192);

/** One feed's latest answer as read on-chain. */
export type FeedRound = {
  answer: bigint;
  /** Seconds since 1970 (chain time) when the answer was written. */
  updatedAt: bigint;
  decimals: number;
};

/**
 * Why a feed answer must not be used, or null when it is fine. Stale = older than `maxAgeSeconds` against the chain
 * time. An answer dated in the future is accepted (chain time read a moment earlier).
 */
export function feedProblem(label: string, round: FeedRound, nowSeconds: bigint, maxAgeSeconds: number): string | null {
  if (round.answer <= ZERO) return `The ${label} price feed has no valid answer.`;
  if (round.updatedAt <= ZERO) return `The ${label} price feed has not been updated yet.`;
  const age = nowSeconds - round.updatedAt;
  if (age > BigInt(maxAgeSeconds)) {
    const hours = Number(age) / 3600;
    return `The ${label} price feed is ${hours.toFixed(1)} hours old; at most ${(maxAgeSeconds / 3600).toFixed(0)} hours is allowed.`;
  }
  return null;
}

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

export type OracleInput = {
  ethUsd: FeedRound;
  usdgUsd: FeedRound;
  tokens: VenueTokens;
  ethDecimals: number;
  usdgDecimals: number;
};

/**
 * The sqrtPriceX96 of the ETH (WETH) / USDG pool that matches ETH / USD ÷ USDG / USD. sqrtPriceX96² / 2¹⁹² is the price
 * of token0 in token1 smallest units, so the pool's token order decides which way the price points.
 */
export function oracleSqrtPriceX96(p: OracleInput): bigint {
  if (p.ethUsd.answer <= ZERO || p.usdgUsd.answer <= ZERO) return ZERO;
  // USDG smallest units per 1 WETH smallest unit = (ethUsd / 10^dE) / (usdgUsd / 10^dU) × 10^usdgDecimals / 10^ethDecimals
  const usdgPerWethNum = p.ethUsd.answer * TEN ** BigInt(p.usdgUsd.decimals) * TEN ** BigInt(p.usdgDecimals);
  const usdgPerWethDen = p.usdgUsd.answer * TEN ** BigInt(p.ethUsd.decimals) * TEN ** BigInt(p.ethDecimals);
  const wethIsToken0 = p.tokens.ETH.toLowerCase() < p.tokens.USDG.toLowerCase();
  const [num, den] = wethIsToken0 ? [usdgPerWethNum, usdgPerWethDen] : [usdgPerWethDen, usdgPerWethNum];
  return isqrt((num * Q192) / den);
}

export type ReferenceResult = { ok: true; sqrtPriceX96: bigint } | { ok: false; message: string };

/** Both feeds checked, then turned into the reference sqrtPriceX96. Any problem = no reference price = no swap. */
export function chainlinkReference(p: OracleInput, nowSeconds: bigint, maxAgeSeconds: number): ReferenceResult {
  const problem =
    feedProblem("Chainlink ETH / USD", p.ethUsd, nowSeconds, maxAgeSeconds) ??
    feedProblem("Chainlink USDG / USD", p.usdgUsd, nowSeconds, maxAgeSeconds);
  if (problem) return { ok: false, message: problem };
  const sqrtPriceX96 = oracleSqrtPriceX96(p);
  if (sqrtPriceX96 <= ZERO) return { ok: false, message: "The Chainlink reference price could not be computed." };
  return { ok: true, sqrtPriceX96 };
}
