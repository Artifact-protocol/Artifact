import { decodeEventLog, erc20Abi, type Address, type Hex } from "viem";
import type { AssetKey } from "@/config/assets";
import type { SwapVenue } from "@/config/execution";
import {
  EXECUTION_KINDS,
  EXECUTION_STATUSES,
  HISTORY_MAX,
  HISTORY_PAGE_SIZE,
  PENDING_TIMEOUT_MINUTES,
  type ExecutionKind,
  type ExecutionStatus,
} from "@/config/monitoring";
import type { YieldIntegration } from "@/config/reactor";
import type { VenueTokens } from "@/lib/execution";
import { checkVaultTransaction } from "@/lib/reactor-vault";

/**
 * Execution monitoring. Pure: no network, no database, no clock.
 */

const ZERO = BigInt(0);

export function isExecutionStatus(value: unknown): value is ExecutionStatus {
  return typeof value === "string" && (EXECUTION_STATUSES as readonly string[]).includes(value);
}

export function isExecutionKind(value: unknown): value is ExecutionKind {
  return typeof value === "string" && (EXECUTION_KINDS as readonly string[]).includes(value);
}

/** Still waiting for a receipt: pending, or not found (which "Check again" may still turn into a result). */
export function isOpenStatus(status: string): boolean {
  return status === "pending" || status === "not-found";
}

/** A pending transaction with no receipt for PENDING_TIMEOUT_MINUTES becomes "not-found". */
export function pendingExpired(pendingSince: Date, now: Date): boolean {
  return now.getTime() - pendingSince.getTime() >= PENDING_TIMEOUT_MINUTES * 60_000;
}

/** The network fee a transaction paid, in wei; 0 when the receipt does not say. */
export function receiptFeeWei(receipt: { gasUsed?: bigint; effectiveGasPrice?: bigint }): bigint {
  if (receipt.gasUsed === undefined || receipt.effectiveGasPrice === undefined) return ZERO;
  return receipt.gasUsed * receipt.effectiveGasPrice;
}

/** The ERC-20 asset whose contract is `address`, among the venue's tokens (native ETH trades as WETH: excluded). */
export function tokenAssetAt(address: string, tokens: VenueTokens, venue: SwapVenue): AssetKey | null {
  const lower = address.toLowerCase();
  for (const [asset, token] of Object.entries(tokens) as [AssetKey, Address][]) {
    if (token.toLowerCase() === lower && token.toLowerCase() !== venue.weth.toLowerCase()) return asset;
  }
  return null;
}

/**
 * Checks a sent transaction before its receipt exists (from the wallet's hash): it must come from the Operator's
 * wallet and go to the venue router (swap), to a supported token contract (approval) or to THE REACTOR's vault
 * (deposit / withdraw; refused without an integration on the network).
 */
export function checkSentTransaction(
  tx: { from: Address; to: Address | null },
  operatorAddress: string,
  kind: ExecutionKind,
  venue: SwapVenue,
  tokens: VenueTokens,
  reactor: YieldIntegration | null = null,
): { ok: true } | { ok: false; error: string } {
  if (tx.from.toLowerCase() !== operatorAddress.toLowerCase()) {
    return { ok: false, error: "This transaction was not sent from your wallet." };
  }
  if (kind === "deposit" || kind === "withdraw") {
    if (!reactor) return { ok: false, error: "THE REACTOR is not available on this network." };
    return checkVaultTransaction(tx, operatorAddress, reactor);
  }
  const to = tx.to?.toLowerCase() ?? null;
  if (kind === "swap") {
    if (to === venue.router.toLowerCase() || to === operatorAddress.toLowerCase()) return { ok: true };
    return { ok: false, error: "This transaction is not a swap through the supported venue." };
  }
  if (to && tokenAssetAt(to, tokens, venue)) return { ok: true };
  return { ok: false, error: "This transaction is not a token approval for the supported venue." };
}

type ReceiptLog = { address: Address; data: Hex; topics: readonly Hex[] };

export type ApprovalCheck =
  | { ok: true; status: "confirmed"; approved: { asset: AssetKey; units: bigint } }
  | { ok: true; status: "failed" }
  | { ok: false; error: string };

/**
 * Server-side check of a token approval receipt: sent from the Operator's wallet to a supported token contract;
 * a confirmed one must hold that token's Approval event (owner = Operator, spender = the venue router, or THE REACTOR's
 * vault for a deposit).
 */
export function checkApprovalReceipt(
  receipt: { from: Address; to: Address | null; status: "success" | "reverted"; logs: readonly ReceiptLog[] },
  operatorAddress: string,
  venue: SwapVenue,
  tokens: VenueTokens,
  reactor: YieldIntegration | null = null,
): ApprovalCheck {
  const spenders = [venue.router, ...(reactor ? [reactor.vault] : [])].map((a) => a.toLowerCase());
  const sent = checkSentTransaction(receipt, operatorAddress, "approval", venue, tokens);
  if (!sent.ok) return sent;
  const token = receipt.to as Address;
  const asset = tokenAssetAt(token, tokens, venue) as AssetKey;
  if (receipt.status === "reverted") return { ok: true, status: "failed" };
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== token.toLowerCase()) continue;
    try {
      const event = decodeEventLog({ abi: erc20Abi, eventName: "Approval", data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      if (
        event.args.owner.toLowerCase() === operatorAddress.toLowerCase() &&
        spenders.includes(event.args.spender.toLowerCase())
      ) {
        return { ok: true, status: "confirmed", approved: { asset, units: event.args.value } };
      }
    } catch {
      // Not an Approval event; ignore.
    }
  }
  return { ok: false, error: "No approval for the supported venue was found in this transaction." };
}

export type HistoryQuery = { configurationId: string | null; status: ExecutionStatus | null; limit: number };

/** Filters and size of the history list from the URL; anything unknown falls back to "all" and the first page. */
export function parseHistoryQuery(params: URLSearchParams): HistoryQuery {
  const configurationId = params.get("configurationId");
  const status = params.get("status");
  const limitRaw = Number(params.get("limit"));
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, HISTORY_MAX) : HISTORY_PAGE_SIZE;
  return {
    configurationId: configurationId && configurationId.length <= 64 ? configurationId : null,
    status: isExecutionStatus(status) ? status : null,
    limit,
  };
}
