import { encodeFunctionData, erc20Abi, type Address, type Hex } from "viem";
import { getAsset, REACTOR_HOLDING, type AssetKey } from "@/config/assets";
import { ATOMIC_STATUSES, MAX_BATCH_CALLS } from "@/config/batching";
import type { SwapVenue } from "@/config/execution";
import { APPROVAL_GAS_UNITS, SWAP_GAS_UNITS } from "@/config/review";
import type { ProposedSwap } from "@/lib/aegis-guard";
import { encodeSwap, swapResultsFromLogs, type SwapCall, type SwapResult, type VenueTokens } from "@/lib/execution";
import type { ReviewPlan } from "@/lib/review";

/**
 * Transaction batching. Pure: no network, no wallet, no clock.
 *
 * - A batch is atomic (EIP-5792 `wallet_sendCalls` with atomic required): every call goes through or none does.
 * - The first group holds the plan's opening steps whose sold amount is exact (THE PRISM split swaps and steps that
 *   sell an asset no earlier step bought), each with its exact-amount token approval. Every later step ("share" of
 *   what earlier steps received) is its own group, because its amount is only known from earlier receipts; when it
 *   sells a token, its approval and swap still go together.
 * - THE AEGIS checks every swap of a batch before it is sent (`guardedSendBatch`).
 * - THE REACTOR's deposit and withdraw steps are never batched: each is its own group, sent on its own, and the
 *   opening group stops before the first of them.
 */

export type AtomicSupport = "supported" | "ready" | "unsupported";

/** Reads a wallet's EIP-5792 capabilities for one chain into the atomic batching support. */
export function atomicSupport(capabilities: unknown): AtomicSupport {
  if (!capabilities || typeof capabilities !== "object") return "unsupported";
  const atomic = (capabilities as { atomic?: unknown }).atomic;
  if (!atomic || typeof atomic !== "object") return "unsupported";
  const status = (atomic as { status?: unknown }).status;
  return (ATOMIC_STATUSES as readonly unknown[]).includes(status) ? (status as AtomicSupport) : "unsupported";
}

export type BatchGroup = {
  /** Plan step numbers in this group, in order. */
  steps: number[];
  /** Wallet calls the group needs: a swap per step, plus an approval when it sells a token. */
  calls: number;
  /** THE REACTOR deposit or withdraw: always sent on its own, never as a batch. */
  vault?: boolean;
};

/** Splits a reviewed plan into the groups that are sent together when batching is on. */
export function planBatchGroups(plan: Pick<ReviewPlan, "steps">): BatchGroup[] {
  const groups: BatchGroup[] = [];
  let i = 0;
  const opening: BatchGroup = { steps: [], calls: 0 };
  while (i < plan.steps.length && plan.steps[i].sellAmount.kind === "exact" && plan.steps[i].action === "SWAP") {
    const step = plan.steps[i];
    if (opening.calls + step.transactions.length > MAX_BATCH_CALLS) break;
    opening.steps.push(step.number);
    opening.calls += step.transactions.length;
    i++;
  }
  if (opening.steps.length > 0) groups.push(opening);
  for (; i < plan.steps.length; i++) {
    const step = plan.steps[i];
    groups.push({ steps: [step.number], calls: step.transactions.length, ...(step.action === "SWAP" ? {} : { vault: true }) });
  }
  return groups;
}

/** true when batching would combine at least two actions somewhere in the plan. */
export function combinesActions(groups: readonly BatchGroup[]): boolean {
  return groups.some((g) => !g.vault && g.calls >= 2);
}

type PairSell = { sell: AssetKey; buy: AssetKey; sellAmount: bigint };

const pairKey = (s: PairSell) => `${s.sell}>${s.buy}`;

/**
 * Swaps of one batch run one after another in the same pool, so each one's quote must include the earlier swaps'
 * price impact. The browser quotes the running total sold per direction; this gives those totals.
 */
export function cumulativeSells(swaps: readonly PairSell[]): bigint[] {
  const totals = new Map<string, bigint>();
  return swaps.map((s) => {
    const total = (totals.get(pairKey(s)) ?? BigInt(0)) + s.sellAmount;
    totals.set(pairKey(s), total);
    return total;
  });
}

/** Each swap's own quote: the quote for the running total less the quote for the total before it. */
export function quoteIncrements(swaps: readonly PairSell[], cumulativeQuotes: readonly bigint[]): bigint[] {
  const previous = new Map<string, bigint>();
  return swaps.map((s, i) => {
    const before = previous.get(pairKey(s)) ?? BigInt(0);
    previous.set(pairKey(s), cumulativeQuotes[i]);
    const own = cumulativeQuotes[i] - before;
    return own > BigInt(0) ? own : BigInt(0);
  });
}

/** Gas assumed for one swap of a batch (a batch cannot be estimated before it exists): swap, plus approval for a token. */
export function batchSwapGasUnits(sell: AssetKey): bigint {
  return getAsset(sell).kind === "erc20" ? APPROVAL_GAS_UNITS + SWAP_GAS_UNITS : SWAP_GAS_UNITS;
}

/**
 * The wallet balances THE AEGIS sees for swap `index` of a batch: the balances read right before sending, less
 * what the earlier swaps of the same batch sell and their network fees.
 */
export function batchFreshBalances(
  wallet: Partial<Record<AssetKey, bigint | null>>,
  earlier: readonly Pick<ProposedSwap, "sellAsset" | "sellAmount" | "estimatedGasFeeWei">[],
  sell: AssetKey,
): ProposedSwap["freshBalances"] {
  const left = (asset: AssetKey): bigint | null => {
    const start = wallet[asset];
    if (start === null || start === undefined) return null;
    let spent = BigInt(0);
    for (const e of earlier) {
      if (e.sellAsset === asset) spent += e.sellAmount;
      if (asset === "ETH") spent += e.estimatedGasFeeWei;
    }
    return start > spent ? start - spent : BigInt(0);
  };
  return { sellAsset: left(sell), eth: left("ETH") };
}

/** The calls of one batch, in order: for each swap, an approval of exactly its amount when it sells a token, then the swap. */
export function buildBatchCalls(
  venue: SwapVenue,
  tokens: VenueTokens,
  swaps: readonly Pick<ProposedSwap, "sellAsset" | "buyAsset" | "sellAmount" | "minBuyAmount">[],
  recipient: Address,
  deadline: bigint,
): SwapCall[] {
  const calls: SwapCall[] = [];
  for (const swap of swaps) {
    if (swap.sellAsset === REACTOR_HOLDING || swap.buyAsset === REACTOR_HOLDING) throw new Error("THE REACTOR's vault actions are never batched.");
    if (getAsset(swap.sellAsset).kind === "erc20") {
      calls.push({
        to: tokens[swap.sellAsset],
        data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [venue.router, swap.sellAmount] }),
        value: BigInt(0),
      });
    }
    calls.push(encodeSwap(venue, tokens, swap, recipient, deadline));
  }
  return calls;
}

type BatchReceipt = { transactionHash: Hex; logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[] };

export type BatchSwapOutcome = { txHash: Hex; swapIndex: number; result: SwapResult };

/**
 * Matches the router's swaps in a confirmed batch's receipts to its swaps, in order. `swapIndex` is the swap's
 * position among the router's swaps in its own transaction (what the server checks). Null when the count differs.
 */
export function batchSwapOutcomes(
  receipts: readonly BatchReceipt[],
  venue: SwapVenue,
  tokens: VenueTokens,
  expected: number,
): BatchSwapOutcome[] | null {
  const outcomes: BatchSwapOutcome[] = [];
  for (const receipt of receipts) {
    swapResultsFromLogs(receipt.logs, venue, tokens).forEach((result, swapIndex) => {
      outcomes.push({ txHash: receipt.transactionHash, swapIndex, result });
    });
  }
  return outcomes.length === expected ? outcomes : null;
}
