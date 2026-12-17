import { REACTOR_HOLDING, type AssetKey, type HoldingKey } from "@/config/assets";
import { VAULT_PREVIEW_TOLERANCE_BPS } from "@/config/reactor";
import { formatBps, formatGasFee, type RiskLimits } from "@/lib/risk-limits";

/**
 * THE AEGIS transaction guard.
 *
 * Execution (a later task) builds a ProposedSwap from a DEX quote, a reference price and freshly read
 * balances, then sends ONLY through `guardedSend`. A proposal that breaks any limit is never sent and
 * every reason is returned. Pure: no network, no wallet, no clock.
 */

/**
 * A spot swap, or THE REACTOR vault deposit / withdraw, prepared for the Operator to sign. Amounts are in each
 * asset's smallest units; REACTOR = vault shares.
 */
export type ProposedSwap = {
  /** "vault": THE REACTOR deposit or withdraw. Left out = "swap". */
  kind?: "swap" | "vault";
  /** Vault only: why the vault cannot be used right now (wrong asset, access gate, unreadable), or null. */
  vaultProblem?: string | null;
  sellAsset: HoldingKey;
  buyAsset: HoldingKey;
  /** The configuration's capital asset. A swap buying it is not held to the exposure limit. */
  capitalAsset: AssetKey;
  sellAmount: bigint;
  /** What the DEX quote says the swap returns. */
  quotedBuyAmount: bigint;
  /** The minimum written into the transaction; the swap reverts on-chain below it. */
  minBuyAmount: bigint;
  /** What `sellAmount` buys at the reference price (e.g. an oracle), used by the price guard. */
  referenceBuyAmount: bigint;
  /** Estimated network fee in wei (ETH). */
  estimatedGasFeeWei: bigint;
  /** Wallet balances read right before sending (null = could not be read). */
  freshBalances: { sellAsset: bigint | null; eth: bigint | null };
  /**
   * The configuration's value, in one value unit the caller chooses (e.g. USDG units) and the same
   * price for every figure. "After" figures assume the worst case the transaction allows
   * (`minBuyAmount` received, network fee paid).
   */
  valuation: {
    /** Capital value when the configuration started (the drawdown is measured from here). */
    startingValue: bigint;
    valueAfter: bigint;
    /** Part of `valueAfter` held in `buyAsset`. */
    buyAssetValueAfter: bigint;
  };
};

export type ViolationCode =
  | "INVALID_PROPOSAL"
  | "SLIPPAGE"
  | "PRICE_DEVIATION"
  | "GAS_FEE"
  | "BALANCE"
  | "DRAWDOWN"
  | "EXPOSURE"
  | "VAULT";

export type Violation = { code: ViolationCode; message: string };

export type GuardResult = { allowed: true; violations: [] } | { allowed: false; violations: Violation[] };

const ZERO = BigInt(0);
const BPS = BigInt(10_000);

/** a / b in basis points, rounded up so a limit is never passed by rounding. */
function ratioBps(a: bigint, b: bigint): bigint {
  return (a * BPS + b - BigInt(1)) / b;
}

function pct(bps: bigint | number): string {
  return `${formatBps(Number(bps))}%`;
}

/** "USDG", or "THE REACTOR position" for vault shares. */
function holdingName(key: HoldingKey): string {
  return key === REACTOR_HOLDING ? "THE REACTOR position" : key;
}

/** Every limit the proposed swap breaks; an empty list means it may be sent. */
export function checkTransaction(limits: RiskLimits, swap: ProposedSwap): GuardResult {
  const invalid: string[] = [];
  if (swap.sellAsset === swap.buyAsset) invalid.push("it sells and buys the same asset");
  if (swap.sellAmount <= ZERO) invalid.push("the amount to sell is not above 0");
  if (swap.quotedBuyAmount <= ZERO || swap.minBuyAmount <= ZERO || swap.referenceBuyAmount <= ZERO) {
    invalid.push("the quote, minimum or reference amount is not above 0");
  }
  if (swap.estimatedGasFeeWei < ZERO) invalid.push("the network fee estimate is negative");
  const v = swap.valuation;
  if (v.startingValue <= ZERO || v.valueAfter < ZERO || v.buyAssetValueAfter < ZERO || v.buyAssetValueAfter > v.valueAfter) {
    invalid.push("the Machine's values do not add up");
  }
  if (invalid.length > 0) {
    return {
      allowed: false,
      violations: [{ code: "INVALID_PROPOSAL", message: `Not sent: the transaction is incomplete (${invalid.join("; ")}).` }],
    };
  }

  const violations: Violation[] = [];
  const vault = swap.kind === "vault";

  // THE REACTOR: the vault must be usable, and what it previews may be at most VAULT_PREVIEW_TOLERANCE_BPS below
  // what its own share price gives. ERC-4626 calls take no minimum, so this replaces the slippage and price checks.
  if (vault) {
    if (swap.vaultProblem) violations.push({ code: "VAULT", message: swap.vaultProblem });
    if (swap.quotedBuyAmount < swap.referenceBuyAmount) {
      const below = ratioBps(swap.referenceBuyAmount - swap.quotedBuyAmount, swap.referenceBuyAmount);
      if (below > BigInt(VAULT_PREVIEW_TOLERANCE_BPS)) {
        violations.push({
          code: "VAULT",
          message: `The vault's preview is ${pct(below)} below its share price; at most ${pct(VAULT_PREVIEW_TOLERANCE_BPS)} is allowed.`,
        });
      }
    }
  }

  // Slippage: how far below the quote the transaction lets the result fall.
  if (!vault && swap.minBuyAmount < swap.quotedBuyAmount) {
    const slippage = ratioBps(swap.quotedBuyAmount - swap.minBuyAmount, swap.quotedBuyAmount);
    if (slippage > BigInt(limits.maxSlippageBps)) {
      violations.push({
        code: "SLIPPAGE",
        message: `Allowed slippage of ${pct(slippage)} is above your slippage limit of ${pct(limits.maxSlippageBps)}.`,
      });
    }
  }

  // Price guard: the quote must be close to the reference price, in either direction.
  const gap =
    swap.quotedBuyAmount > swap.referenceBuyAmount
      ? swap.quotedBuyAmount - swap.referenceBuyAmount
      : swap.referenceBuyAmount - swap.quotedBuyAmount;
  const deviation = ratioBps(gap, swap.referenceBuyAmount);
  if (!vault && gap > ZERO && deviation > BigInt(limits.maxPriceDeviationBps)) {
    violations.push({
      code: "PRICE_DEVIATION",
      message: `The quoted price is ${pct(deviation)} away from the reference price; your price guard allows at most ${pct(limits.maxPriceDeviationBps)}.`,
    });
  }

  // Network fee.
  if (swap.estimatedGasFeeWei > limits.maxGasFeeWei) {
    violations.push({
      code: "GAS_FEE",
      message: `The estimated network fee of ${formatGasFee(swap.estimatedGasFeeWei)} ETH is above your limit of ${formatGasFee(limits.maxGasFeeWei)} ETH.`,
    });
  }

  // Balance re-check (always on): the fresh balances must cover the amount and the fee.
  const { sellAsset: sellBalance, eth } = swap.freshBalances;
  if (sellBalance === null || eth === null) {
    violations.push({ code: "BALANCE", message: "Your wallet balance could not be read again, so nothing is sent." });
  } else {
    const ethNeeded = swap.estimatedGasFeeWei + (swap.sellAsset === "ETH" ? swap.sellAmount : ZERO);
    if (swap.sellAsset !== "ETH" && swap.sellAmount > sellBalance) {
      violations.push({
        code: "BALANCE",
        message:
          swap.sellAsset === REACTOR_HOLDING
            ? "Your wallet's vault shares no longer cover this withdrawal."
            : `Your ${swap.sellAsset} balance no longer covers this transaction.`,
      });
    }
    if (ethNeeded > eth) {
      violations.push({
        code: "BALANCE",
        message:
          swap.sellAsset === "ETH"
            ? "Your ETH balance no longer covers this amount plus the network fee."
            : "Your ETH balance does not cover the network fee.",
      });
    }
  }

  // Risk limit: maximum drawdown from the starting capital, in the worst case the transaction allows.
  if (v.valueAfter < v.startingValue) {
    const drawdown = ratioBps(v.startingValue - v.valueAfter, v.startingValue);
    if (drawdown > BigInt(limits.maxDrawdownBps)) {
      violations.push({
        code: "DRAWDOWN",
        message: `In the worst case this transaction allows, the Machine would be ${pct(drawdown)} below its starting capital; your risk limit is ${pct(limits.maxDrawdownBps)}.`,
      });
    }
  }

  // Exposure: the asset bought may not exceed its share of the configuration's value. A swap back into the
  // configuration's capital asset lowers risk, so the limit is not applied to it .
  const exposure = v.valueAfter === ZERO ? BPS : ratioBps(v.buyAssetValueAfter, v.valueAfter);
  if (swap.buyAsset !== swap.capitalAsset && exposure > BigInt(limits.maxAssetExposureBps)) {
    violations.push({
      code: "EXPOSURE",
      message: `${holdingName(swap.buyAsset)} would be ${pct(exposure)} of the Machine's value; your exposure limit is ${pct(limits.maxAssetExposureBps)}.`,
    });
  }

  return violations.length > 0 ? { allowed: false, violations } : { allowed: true, violations: [] };
}

export type GuardedSendResult<T> = { sent: true; result: T } | { sent: false; violations: Violation[] };

/**
 * The only way execution may send a swap: `send` (which asks the Operator's wallet to sign and send)
 * is called only when the swap breaks no limit. Otherwise it is never called.
 */
export async function guardedSend<T>(
  limits: RiskLimits,
  swap: ProposedSwap,
  send: (swap: ProposedSwap) => Promise<T>,
): Promise<GuardedSendResult<T>> {
  const check = checkTransaction(limits, swap);
  if (!check.allowed) return { sent: false, violations: check.violations };
  return { sent: true, result: await send(swap) };
}

export type GuardedBatchResult<T> =
  | { sent: true; result: T }
  | { sent: false; blocked: { index: number; violations: Violation[] }[] };

/**
 * The only way execution may send a batch of swaps: every swap is checked first, and `send` is
 * called only when none of them breaks a limit. If even one does, nothing in the batch is sent, and every blocked
 * swap (0-based index) is returned with its reasons. An empty batch is never sent.
 */
export async function guardedSendBatch<T>(
  limits: RiskLimits,
  swaps: readonly ProposedSwap[],
  send: (swaps: readonly ProposedSwap[]) => Promise<T>,
): Promise<GuardedBatchResult<T>> {
  if (swaps.length === 0) {
    return {
      sent: false,
      blocked: [{ index: 0, violations: [{ code: "INVALID_PROPOSAL", message: "Not sent: the batch has no swaps." }] }],
    };
  }
  const blocked: { index: number; violations: Violation[] }[] = [];
  swaps.forEach((swap, index) => {
    const check = checkTransaction(limits, swap);
    if (!check.allowed) blocked.push({ index, violations: check.violations });
  });
  if (blocked.length > 0) return { sent: false, blocked };
  return { sent: true, result: await send(swaps) };
}
