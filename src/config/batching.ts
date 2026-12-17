/**
 * Transaction batching. The ONLY place for the batching settings and texts.
 *
 * - Batching uses EIP-5792 (`wallet_getCapabilities` / `wallet_sendCalls`), atomic only: every call in a batch goes
 *   through, or none does. Support is read from the Operator's wallet at run time for the active chain; no wallet
 *   list is kept here.
 * - Checked 2026-12-13: Robinhood Chain Testnet (46630, ArbOS 61) accepts EIP-7702 transactions, but MetaMask's docs
 *   list only other networks for batching and Phantom documents no EIP-5792 support, so many wallets will report
 *   "not available" here. ARTIFACT then sends each transaction one at a time, as without batching.
 * - Batching is opt-in and off by default.
 */

/** Atomic capability states a wallet may report (EIP-5792). "ready" = the wallet first asks to upgrade the account. */
export const ATOMIC_STATUSES = ["supported", "ready"] as const;

/** How long the browser waits for a sent batch to be confirmed. */
export const BATCH_CONFIRM_TIMEOUT_MS = 300_000;

/** The most calls one batch may hold (5 GAUNTLET steps + a 2-asset PRISM split, each with an approval). */
export const MAX_BATCH_CALLS = 12;

/** Texts. They must never promise profit or returns. */
export const BATCH_OPTION_LABEL = "Send as one batch";

export const BATCH_OPTION_HELP =
  "Your wallet can send several actions as one batch: you sign once, and either every action in it goes through or none does. THE AEGIS checks every swap in the batch before it is sent; if one breaks a limit, nothing in the batch is sent.";

export const BATCH_READY_NOTE =
  "Your wallet will first ask to upgrade your account (EIP-7702) before it can send a batch. Only accept if you understand what your wallet shows you.";

export const BATCH_UNAVAILABLE_NOTE =
  "Batching is not available in your wallet on this network. Each transaction is signed and sent one at a time.";

export const BATCH_UNAVAILABLE_CONFIRM = "I understand that each transaction is signed and sent one at a time.";

export const BATCH_NOTHING_TO_COMBINE_NOTE =
  "Batching does not apply here: every step of this workflow is a single transaction, so each one is signed and sent on its own.";

export const BATCH_CHECKING_NOTE = "Checking whether your wallet supports batching on this network…";

export const BATCH_OFF_NOTE = "Batching is off: each transaction is signed and sent one at a time.";
