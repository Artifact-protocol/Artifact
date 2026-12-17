import { decodeEventLog, decodeFunctionData, erc20Abi, formatUnits, parseUnits, type Address, type Hex } from "viem";
import { ARTF_TOKEN, type AccessLevel, type ArtfToken } from "@/config/access";
import { CREDIT_PACKAGES, CREDIT_PRICES_ENV, CREDIT_TREASURY, DEFAULT_CREDIT_PRICES } from "@/config/credits";
import type { NetworkKey } from "@/config/networks";
import { formatArtf } from "./access";

/**
 * Compute Credits, pure logic: prices, the network's purchase setup, the checks of a purchase transfer read from
 * the chain, and what an extra compute job costs above the free quotas of the access level.
 */

export type CreditPrices = {
  /** The $ARTF price of one credit, in token units. */
  artfPerCreditUnits: bigint;
  /** Credits for one on-demand Quantum Echo run above the hourly limit. */
  onDemandRun: number;
  /** Credits for recording one Quantum Echo above the Echo capacity. */
  echoEvaluation: number;
};

/** Reads ARTIFACT_CREDIT_PRICES ("1,1,10"); empty = DEFAULT_CREDIT_PRICES. Anything malformed throws (never guessed). */
export function parseCreditPrices(raw: string | undefined, decimals: number): CreditPrices {
  const text = raw?.trim();
  const parts = text
    ? text.split(",").map((p) => p.trim())
    : [DEFAULT_CREDIT_PRICES.artfPerCredit, String(DEFAULT_CREDIT_PRICES.onDemandRun), String(DEFAULT_CREDIT_PRICES.echoEvaluation)];
  if (parts.length !== 3) {
    throw new Error(`${CREDIT_PRICES_ENV} needs 3 values (ARTF per credit, credits per extra on-demand run, credits per extra Echo evaluation), got "${raw}"`);
  }
  if (!new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(parts[0])) {
    throw new Error(`${CREDIT_PRICES_ENV}: "${parts[0]}" is not an $ARTF amount (at most ${decimals} decimals)`);
  }
  const artfPerCreditUnits = parseUnits(parts[0], decimals);
  if (artfPerCreditUnits <= BigInt(0)) throw new Error(`${CREDIT_PRICES_ENV}: the price of one credit must be above 0`);
  const [onDemandRun, echoEvaluation] = parts.slice(1).map((part) => {
    if (!/^\d{1,6}$/.test(part) || Number(part) < 1) throw new Error(`${CREDIT_PRICES_ENV}: "${part}" must be a whole number of credits from 1`);
    return Number(part);
  });
  return { artfPerCreditUnits, onDemandRun, echoEvaluation };
}

/** Where credits are bought on a network: the $ARTF token and the treasury wallet. */
export type CreditSetup = { token: ArtfToken; treasury: Address };

/** The network's purchase setup; null when it has no $ARTF token or no treasury ("Not available yet"). */
export function creditSetup(
  network: NetworkKey,
  tokens: Record<NetworkKey, ArtfToken | null> = ARTF_TOKEN,
  treasuries: Record<NetworkKey, Address | null> = CREDIT_TREASURY,
): CreditSetup | null {
  const token = tokens[network];
  const treasury = treasuries[network];
  return token && treasury ? { token, treasury } : null;
}

export function isCreditPackage(credits: unknown): credits is (typeof CREDIT_PACKAGES)[number] {
  return (CREDIT_PACKAGES as readonly unknown[]).includes(credits);
}

/** The $ARTF price of a package, in token units. */
export function packagePriceUnits(credits: number, prices: CreditPrices): bigint {
  return BigInt(credits) * prices.artfPerCreditUnits;
}

/** A token amount in whole $ARTF for display, e.g. "1,000". */
export function artfText(units: bigint, decimals: number): string {
  return formatArtf(formatUnits(units, decimals));
}

export const isTxHash = (value: unknown): value is Hex => typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);

type Check = { ok: true } | { ok: false; error: string };

const same = (a: string | null | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase();

/**
 * Checks a purchase transaction before its receipt exists (from the wallet's hash): sent from the Operator's wallet to
 * the $ARTF token, and, when its input is known, a `transfer` of exactly `expectedUnits` to the treasury.
 */
export function checkPurchaseTransaction(
  tx: { from: Address; to: Address | null; input?: Hex },
  operatorAddress: string,
  setup: CreditSetup,
  expectedUnits: bigint,
): Check {
  if (!same(tx.from, operatorAddress)) return { ok: false, error: "This transaction was not sent from your wallet." };
  if (!same(tx.to, setup.token.address)) return { ok: false, error: "This transaction is not a $ARTF transfer." };
  if (tx.input === undefined) return { ok: true };
  let call;
  try {
    call = decodeFunctionData({ abi: erc20Abi, data: tx.input });
  } catch {
    return { ok: false, error: "This transaction is not a $ARTF transfer." };
  }
  if (call.functionName !== "transfer") return { ok: false, error: "This transaction is not a $ARTF transfer." };
  const [to, value] = call.args as readonly [Address, bigint];
  if (!same(to, setup.treasury)) return { ok: false, error: "This transfer does not pay the ARTIFACT treasury wallet." };
  if (value !== expectedUnits) return { ok: false, error: "The amount sent is not the price of this credit package." };
  return { ok: true };
}

export type PurchaseReceiptCheck = { ok: true; status: "confirmed" | "failed" } | { ok: false; error: string };

/**
 * Reads a purchase from its receipt: "failed" when the transaction reverted; "confirmed" only when the $ARTF token
 * emitted a Transfer of exactly `expectedUnits` from the Operator's wallet to the treasury. Anything else is refused.
 */
export function checkPurchaseReceipt(
  receipt: { from: Address; to: Address | null; status: "success" | "reverted"; logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[] },
  operatorAddress: string,
  setup: CreditSetup,
  expectedUnits: bigint,
): PurchaseReceiptCheck {
  const sent = checkPurchaseTransaction(receipt, operatorAddress, setup, expectedUnits);
  if (!sent.ok) return sent;
  if (receipt.status === "reverted") return { ok: true, status: "failed" };
  let otherAmount = false;
  for (const log of receipt.logs) {
    if (!same(log.address, setup.token.address)) continue;
    try {
      const event = decodeEventLog({ abi: erc20Abi, eventName: "Transfer", data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      if (!same(event.args.from, operatorAddress) || !same(event.args.to, setup.treasury)) continue;
      if (event.args.value === expectedUnits) return { ok: true, status: "confirmed" };
      otherAmount = true;
    } catch {
      // Not a Transfer event; ignore.
    }
  }
  if (otherAmount) return { ok: false, error: "The amount sent is not the price of this credit package." };
  return { ok: false, error: "No $ARTF transfer from your wallet to the ARTIFACT treasury wallet was found in this transaction." };
}

/** Credits one more on-demand Echo run costs: 0 within the level's hourly limit, else the price of an extra run. */
export function onDemandRunCost(usedThisHour: number, level: AccessLevel, prices: CreditPrices): number {
  return usedThisHour < level.maxOnDemandRunsPerHour ? 0 : prices.onDemandRun;
}

/** Credits recording one more Quantum Echo costs: 0 within the level's Echo capacity, else the price of one. */
export function echoEvaluationCost(running: number, level: AccessLevel, prices: CreditPrices): number {
  return running < level.maxRunningEchoes ? 0 : prices.echoEvaluation;
}

const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

/** "This run costs 1 credit · balance 7". */
export function costLine(what: string, cost: number, balance: number): string {
  return `${what} costs ${credits(cost)} · balance ${balance}`;
}

/**
 * Why a paid job cannot start, else null: the balance is too low, or the user has not accepted the cost (the cost
 * they confirmed, `accepted`, is below the cost now). Nothing is spent either way.
 */
export function creditCostBlocker(what: string, cost: number, balance: number, accepted: number): string | null {
  if (cost <= 0) return null;
  if (balance < cost) return `${costLine(what, cost, balance)}. Your credit balance is too low: buy Compute Credits with $ARTF first.`;
  if (accepted < cost) return `${costLine(what, cost, balance)}. Confirm to spend the credits.`;
  return null;
}

/** The cost the user accepted, from a request body field; anything else = 0 (nothing accepted). */
export function acceptedCredits(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1_000_000 ? value : 0;
}
