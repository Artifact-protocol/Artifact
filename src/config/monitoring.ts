/**
 * Execution history & monitoring. The ONLY place for the monitoring numbers and texts.
 *
 * - Every transaction the Operator sends (swap and token approval) is recorded with its hash as "pending" right after
 *   the wallet sends it. The server reads the receipt from the network itself until it is "confirmed" or "failed".
 *   After PENDING_TIMEOUT_MINUTES without a receipt it becomes "not-found"; "Check again" looks once more.
 * - Atomic batches get their hash only when the wallet reports the result, so they are recorded then.
 * - Transactions that were not signed or were stopped by THE AEGIS have no hash and are not recorded.
 * - Performance: every Authorize is a run that starts from the configuration's capital (copied by the server when it
 *   records the run). Current value = that capital + what the confirmed swaps sold and received (from receipts)
 *   − the network fees paid, added up over all runs, compared with the total starting capital. Both are valued in
 *   USDG at the venue pool's current price (slot0): a pool price, not an oracle.
 *
 * Texts must never promise profit, yield or a result.
 */

export const EXECUTION_STATUSES = ["pending", "confirmed", "failed", "not-found"] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

/** "deposit" / "withdraw": THE REACTOR vault actions. */
export const EXECUTION_KINDS = ["swap", "approval", "deposit", "withdraw"] as const;
export type ExecutionKind = (typeof EXECUTION_KINDS)[number];

/** A pending transaction with no receipt after this long becomes "not-found". */
export const PENDING_TIMEOUT_MINUTES = 30;

/** While a pending transaction is shown, the page asks the server to check again this often. */
export const PENDING_POLL_INTERVAL_MS = 10_000;

/** History list: first page size, "Show more" step, and the most it ever shows. */
export const HISTORY_PAGE_SIZE = 20;
export const HISTORY_MAX = 200;

export type StatusText = { label: string; tone: "amber" | "emerald" | "rose" | "slate" };

export const STATUS_TEXT: Record<ExecutionStatus, StatusText> = {
  pending: { label: "pending", tone: "amber" },
  confirmed: { label: "confirmed", tone: "emerald" },
  failed: { label: "failed", tone: "rose" },
  "not-found": { label: "not found", tone: "slate" },
};

export const KIND_LABEL: Record<ExecutionKind, string> = {
  swap: "Swap",
  approval: "Token approval",
  deposit: "THE REACTOR deposit",
  withdraw: "THE REACTOR withdrawal",
};

export const HISTORY_HELP =
  "Every transaction you sent (swaps, token approvals and THE REACTOR deposits and withdrawals), checked on-chain by the server. Pending transactions are checked again automatically until they are confirmed or failed.";

export const PENDING_NOTE = "Waiting for the network. Checked again every few seconds while this page is open.";

export const NOT_FOUND_NOTE = `No receipt was found within ${PENDING_TIMEOUT_MINUTES} minutes. The transaction may have been dropped or replaced in your wallet; check the explorer, or check again.`;

export const PERFORMANCE_TITLE = "Performance";

/** This history and its performance are real capital only; simulations are never part of it. */
export const REAL_ONLY_NOTE =
  "Real capital only: transactions you authorized and signed. Quantum Echo simulations are never recorded here; they are shown apart, labelled Simulation.";

export const PERFORMANCE_HELP =
  "Current value vs starting capital, per Machine: each Authorize starts from the Machine's capital; the confirmed swaps and the network fees paid are applied. Valued in USDG at the pool's current price (pool price, not an oracle). This describes past transactions only and says nothing about future results.";

export const PERFORMANCE_PRICE_NOTE = "Pool price, not an oracle";

export const PERFORMANCE_NO_PRICE = "The pool price could not be read, so only the amounts are shown.";

export const PERFORMANCE_EMPTY = "No confirmed or failed transaction yet, so there is nothing to measure.";
