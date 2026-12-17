import { decodeEventLog, encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import { REACTOR_HOLDING, type AssetKey, type HoldingKey, type SupportedAsset } from "@/config/assets";
import { ROUTER_ADDRESS_THIS, type SwapVenue } from "@/config/execution";
import { STEP_PERCENT_MAX_BPS } from "@/config/gauntlet";
import type { ProposedSwap } from "@/lib/aegis-guard";
import type { PlannedStep } from "@/lib/review";

/**
 * Authorized on-chain spot execution. Pure: no network, no wallet, no clock.
 *
 * The browser reads the pool price, the quote and fresh balances, builds a ProposedSwap here and sends it ONLY through
 * `guardedSend` (THE AEGIS); the Operator signs every transaction in their own wallet. Amounts are in each asset's
 * smallest units; configuration values are in USDG units (the value asset).
 */

export const VALUE_ASSET: AssetKey = "USDG";

export const routerAbi = parseAbi([
  "struct ExactInputSingleParams { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }",
  "function exactInputSingle(ExactInputSingleParams params) payable returns (uint256 amountOut)",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
]);

export const quoterAbi = parseAbi([
  "struct QuoteExactInputSingleParams { address tokenIn; address tokenOut; uint256 amountIn; uint24 fee; uint160 sqrtPriceLimitX96; }",
  "function quoteExactInputSingle(QuoteExactInputSingleParams params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

export const poolAbi = parseAbi([
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
]);

const ZERO = BigInt(0);
const BPS = BigInt(10_000);
const Q192 = BigInt(2) ** BigInt(192);

/** The token contract the pool uses for each asset: native ETH trades as WETH. */
export type VenueTokens = Record<AssetKey, Address>;

export function venueTokens(venue: SwapVenue, assets: readonly SupportedAsset[]): VenueTokens {
  const tokens = {} as VenueTokens;
  for (const asset of assets) {
    if (asset.kind === "native") tokens[asset.key] = venue.weth;
    else if (asset.address) tokens[asset.key] = asset.address;
    else throw new Error(`${asset.key} has no token address`);
  }
  return tokens;
}

function isToken0(token: Address, other: Address): boolean {
  return token.toLowerCase() < other.toLowerCase();
}

/**
 * What `amountIn` of `sellToken` is worth in `buyToken` at the pool's mid price (no fee, no price impact).
 * sqrtPriceX96² / 2¹⁹² is the price of token0 in token1 units.
 */
export function midAmountOut(sellToken: Address, buyToken: Address, amountIn: bigint, sqrtPriceX96: bigint): bigint {
  if (amountIn <= ZERO || sqrtPriceX96 <= ZERO) return ZERO;
  const priceX192 = sqrtPriceX96 * sqrtPriceX96;
  return isToken0(sellToken, buyToken) ? (amountIn * priceX192) / Q192 : (amountIn * Q192) / priceX192;
}

/**
 * The minimum written into the swap: the quote less THE AEGIS slippage limit, rounded so the allowed slippage is
 * never above the limit.
 */
export function minBuyAmount(quoted: bigint, maxSlippageBps: number): bigint {
  if (quoted <= ZERO) return ZERO;
  return quoted - (quoted * BigInt(maxSlippageBps)) / BPS;
}

/**
 * What the configuration holds of each asset while it executes, from the capital and actual swap results; REACTOR =
 * shares of THE REACTOR's vault, from the Machine's earlier deposits and this run's.
 */
export type Holdings = Record<HoldingKey, bigint>;

/** `keys` that are not filled start at 0; REACTOR shares start at `reactorShares` (the Machine's position). */
export function startingHoldingsFor(
  capital: { asset: AssetKey; units: bigint },
  keys: readonly HoldingKey[],
  reactorShares: bigint = ZERO,
): Holdings {
  const holdings = Object.fromEntries([...keys, REACTOR_HOLDING].map((a) => [a, ZERO])) as Holdings;
  holdings[capital.asset] = capital.units;
  holdings[REACTOR_HOLDING] = reactorShares;
  return holdings;
}

/**
 * THE REACTOR vault's share price: `shares` shares are worth `assets` units of `asset` (convertToAssets, read
 * from the vault). Quantum Echo uses a fixed price (vault earnings are not simulated).
 */
export type VaultRate = { asset: AssetKey; assets: bigint; shares: bigint };

/** Shares in asset units at the vault's share price, rounded down; 0 without a rate. */
export function sharesToAssets(shares: bigint, vault: VaultRate | null | undefined): bigint {
  if (!vault || shares <= ZERO || vault.shares <= ZERO) return ZERO;
  return (shares * vault.assets) / vault.shares;
}

/**
 * How much a planned step sells now. THE PRISM split swaps sell their exact share of the capital; THE GAUNTLET steps
 * sell their percentage of what the configuration holds of the asset at this point, which includes the amounts
 * actually received by earlier steps (read from their receipts). 100% sells all of it.
 */
export function sellUnitsFor(step: PlannedStep, holdings: Holdings): bigint {
  const held = holdings[step.sell];
  if (step.source === "prism" && step.sellAmount.kind === "exact") {
    return step.sellAmount.units < held ? step.sellAmount.units : held;
  }
  if (step.percentBps >= STEP_PERCENT_MAX_BPS) return held;
  return (held * BigInt(step.percentBps)) / BPS;
}

export function applySwap(holdings: Holdings, sell: HoldingKey, buy: HoldingKey, sold: bigint, received: bigint): Holdings {
  const next = { ...holdings };
  next[sell] = next[sell] > sold ? next[sell] - sold : ZERO;
  next[buy] += received;
  return next;
}

/**
 * One holding in value-asset (USDG) units at the pool's mid price. REACTOR shares are first turned into the
 * vault's asset at `vault`'s share price; without it they count as 0 (never more than is known).
 */
export function valueOf(asset: HoldingKey, units: bigint, tokens: VenueTokens, sqrtPriceX96: bigint, vault?: VaultRate | null): bigint {
  if (asset === REACTOR_HOLDING) {
    if (!vault) return ZERO;
    return valueOf(vault.asset, sharesToAssets(units, vault), tokens, sqrtPriceX96);
  }
  if (asset === VALUE_ASSET) return units;
  return midAmountOut(tokens[asset], tokens[VALUE_ASSET], units, sqrtPriceX96);
}

export function holdingsValue(holdings: Holdings, tokens: VenueTokens, sqrtPriceX96: bigint, vault?: VaultRate | null): bigint {
  return (Object.keys(holdings) as HoldingKey[]).reduce((sum, a) => sum + valueOf(a, holdings[a], tokens, sqrtPriceX96, vault), ZERO);
}

export type ProposalInput = {
  sell: HoldingKey;
  buy: HoldingKey;
  /** The configuration's capital asset (THE AEGIS does not apply the exposure limit to a swap buying it). */
  capitalAsset: AssetKey;
  sellAmount: bigint;
  quotedBuyAmount: bigint;
  maxSlippageBps: number;
  /**
   * The reference price as a pool-style sqrtPriceX96, read right before the swap: the pool's own price (slot0) on the
   * testnet, Chainlink on mainnet . Used for the price guard and all valuations.
   */
  sqrtPriceX96: bigint;
  estimatedGasFeeWei: bigint;
  freshBalances: ProposedSwap["freshBalances"];
  holdings: Holdings;
  /** The capital's value when the execution started, in USDG units. */
  startingValue: bigint;
  tokens: VenueTokens;
  /** THE REACTOR's share price, needed to value REACTOR shares. */
  vault?: VaultRate | null;
  /**
   * THE REACTOR vault action: the vault's own share price gives the reference amount, the minimum is the preview
   * itself (ERC-4626 deposit/redeem take no minimum), and `vaultProblem` says why the vault cannot be used, if so.
   */
  vaultAction?: { referenceBuyAmount: bigint; problem: string | null } | null;
};

/**
 * The ProposedSwap THE AEGIS checks. Its "after" values assume the worst case the transaction allows: only the
 * minimum is received and the network fee (valued at the reference price) is paid.
 */
export function buildProposedSwap(p: ProposalInput): ProposedSwap {
  const vaultAction = p.vaultAction ?? null;
  const minBuy = vaultAction ? p.quotedBuyAmount : minBuyAmount(p.quotedBuyAmount, p.maxSlippageBps);
  const after = applySwap(p.holdings, p.sell, p.buy, p.sellAmount, minBuy);
  const fee = valueOf("ETH", p.estimatedGasFeeWei, p.tokens, p.sqrtPriceX96);
  const gross = holdingsValue(after, p.tokens, p.sqrtPriceX96, p.vault);
  const valueAfter = gross > fee ? gross - fee : ZERO;
  const buyValue = valueOf(p.buy, after[p.buy], p.tokens, p.sqrtPriceX96, p.vault);
  return {
    kind: vaultAction ? "vault" : "swap",
    vaultProblem: vaultAction?.problem ?? null,
    sellAsset: p.sell,
    buyAsset: p.buy,
    capitalAsset: p.capitalAsset,
    sellAmount: p.sellAmount,
    quotedBuyAmount: p.quotedBuyAmount,
    minBuyAmount: minBuy,
    referenceBuyAmount: vaultAction
      ? vaultAction.referenceBuyAmount
      : midAmountOut(p.tokens[p.sell as AssetKey], p.tokens[p.buy as AssetKey], p.sellAmount, p.sqrtPriceX96),
    estimatedGasFeeWei: p.estimatedGasFeeWei,
    freshBalances: p.freshBalances,
    valuation: {
      startingValue: p.startingValue,
      valueAfter,
      buyAssetValueAfter: buyValue < valueAfter ? buyValue : valueAfter,
    },
  };
}

export type SwapCall = { to: Address; data: Hex; value: bigint };

/**
 * The router call for one swap, inside a multicall that reverts after `deadline` (unix seconds).
 * - Selling ETH: the ETH is sent with the call and the router wraps it.
 * - Buying ETH: the router keeps the WETH, then unwraps at least the minimum and sends the ETH to the Operator.
 */
export function encodeSwap(
  venue: SwapVenue,
  tokens: VenueTokens,
  swap: Pick<ProposedSwap, "sellAsset" | "buyAsset" | "sellAmount" | "minBuyAmount">,
  recipient: Address,
  deadline: bigint,
): SwapCall {
  if (swap.sellAsset === REACTOR_HOLDING || swap.buyAsset === REACTOR_HOLDING) {
    throw new Error("THE REACTOR's vault actions are not swaps.");
  }
  const sellAsset = swap.sellAsset;
  const buyAsset = swap.buyAsset;
  const buyEth = buyAsset === "ETH";
  const calls: Hex[] = [
    encodeFunctionData({
      abi: routerAbi,
      functionName: "exactInputSingle",
      args: [
        {
          tokenIn: tokens[sellAsset],
          tokenOut: tokens[buyAsset],
          fee: venue.fee,
          recipient: buyEth ? ROUTER_ADDRESS_THIS : recipient,
          amountIn: swap.sellAmount,
          amountOutMinimum: swap.minBuyAmount,
          sqrtPriceLimitX96: ZERO,
        },
      ],
    }),
  ];
  if (buyEth) {
    calls.push(encodeFunctionData({ abi: routerAbi, functionName: "unwrapWETH9", args: [swap.minBuyAmount, recipient] }));
  }
  return {
    to: venue.router,
    data: encodeFunctionData({ abi: routerAbi, functionName: "multicall", args: [deadline, calls] }),
    value: swap.sellAsset === "ETH" ? swap.sellAmount : ZERO,
  };
}

export type SwapResult = { sold: { asset: AssetKey; units: bigint }; received: { asset: AssetKey; units: bigint } };

type ReceiptLog = { address: Address; data: Hex; topics: readonly Hex[] };

/**
 * What a swap actually sold and received, from the pool's Swap events in the receipt (positive = paid into the pool,
 * negative = paid out). Null when the receipt has no swap in the venue's pool.
 */
export function swapResultFromLogs(logs: readonly ReceiptLog[], venue: SwapVenue, tokens: VenueTokens): SwapResult | null {
  let amount0 = ZERO;
  let amount1 = ZERO;
  let found = false;
  for (const log of logs) {
    if (log.address.toLowerCase() !== venue.pool.toLowerCase()) continue;
    try {
      const event = decodeEventLog({ abi: poolAbi, eventName: "Swap", data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      amount0 += event.args.amount0;
      amount1 += event.args.amount1;
      found = true;
    } catch {
      // Not a Swap event (e.g. Mint); ignore.
    }
  }
  if (!found) return null;
  const assets = Object.keys(tokens) as AssetKey[];
  const [a, b] = assets.filter((k) => k === "ETH" || k === VALUE_ASSET);
  const token0 = isToken0(tokens[a], tokens[b]) ? a : b;
  const token1 = token0 === a ? b : a;
  if (amount0 > ZERO && amount1 < ZERO) return { sold: { asset: token0, units: amount0 }, received: { asset: token1, units: -amount1 } };
  if (amount1 > ZERO && amount0 < ZERO) return { sold: { asset: token1, units: amount1 }, received: { asset: token0, units: -amount0 } };
  return null;
}

/**
 * Each swap in a transaction, in order: one per Swap event of the venue's pool that the venue's router sent. A batch
 * holds several swaps in one transaction; this tells them apart.
 */
export function swapResultsFromLogs(logs: readonly ReceiptLog[], venue: SwapVenue, tokens: VenueTokens): SwapResult[] {
  const results: SwapResult[] = [];
  for (const log of logs) {
    if (log.address.toLowerCase() !== venue.pool.toLowerCase()) continue;
    let sender: Address;
    try {
      sender = decodeEventLog({ abi: poolAbi, eventName: "Swap", data: log.data, topics: log.topics as [Hex, ...Hex[]] }).args.sender;
    } catch {
      continue;
    }
    if (sender.toLowerCase() !== venue.router.toLowerCase()) continue;
    const result = swapResultFromLogs([log], venue, tokens);
    if (result) results.push(result);
  }
  return results;
}

export type ReceiptCheck =
  | { ok: true; status: "confirmed"; result: SwapResult }
  | { ok: true; status: "failed" }
  | { ok: false; error: string };

/**
 * Server-side check of a receipt the Operator reports. It must be sent from the Operator's wallet, either:
 * - to the venue's router (one swap), or
 * - to the Operator's own address: an atomic batch from an EIP-7702 account. Then `swapIndex`
 *   (0-based) says which of the router's swaps in the transaction this record is for.
 * A reverted transaction is recorded as "failed"; a successful one must contain that swap in the venue's pool.
 */
export function checkSwapReceipt(
  receipt: { from: Address; to: Address | null; status: "success" | "reverted"; logs: readonly ReceiptLog[] },
  operatorAddress: string,
  venue: SwapVenue,
  tokens: VenueTokens,
  swapIndex = 0,
): ReceiptCheck {
  const operator = operatorAddress.toLowerCase();
  if (receipt.from.toLowerCase() !== operator) {
    return { ok: false, error: "This transaction was not sent from your wallet." };
  }
  const to = receipt.to?.toLowerCase() ?? null;
  const viaRouter = to === venue.router.toLowerCase();
  const batch = to === operator;
  if (!viaRouter && !batch) {
    return { ok: false, error: "This transaction is not a swap through the supported venue." };
  }
  if (viaRouter && swapIndex !== 0) return { ok: false, error: "This transaction holds only one swap." };
  if (receipt.status === "reverted") return { ok: true, status: "failed" };
  if (viaRouter) {
    const result = swapResultFromLogs(receipt.logs, venue, tokens);
    if (!result) return { ok: false, error: "No swap was found in this transaction." };
    return { ok: true, status: "confirmed", result };
  }
  const result = swapResultsFromLogs(receipt.logs, venue, tokens)[swapIndex];
  if (!result) return { ok: false, error: "This swap was not found in the batch transaction." };
  return { ok: true, status: "confirmed", result };
}
